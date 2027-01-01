from flask import Flask, request, jsonify, send_from_directory, send_file
from pathlib import Path
from urllib.parse import urlparse
import tempfile, subprocess, uuid, math, threading, time, re, unicodedata, zipfile, os, functools, shutil as _shutil
import cv2
import numpy as np
import night

SERVICE_VERSION = '0.28.0'
EDITOR_VERSION = '0.33.0'
QUIZ_VERSION = '0.32.0'
# Longer sources are refused from YouTube and cut when opened as a file (MAX_SECONDS in browser/media.js).
MAX_SOURCE_SECONDS = 900
RESOLUTIONS = (2160, 1440, 1080, 720, 480, 360, 240, 144)

app=Flask(__name__, static_folder=None)
app.config['MAX_CONTENT_LENGTH']=250*1024*1024
workspace=tempfile.TemporaryDirectory()
root=Path(workspace.name)
lock=threading.Lock()
filmstrip_lock=threading.Lock()
render_cache={}
CPU_OPTS=['-preset','veryfast','-crf','23','-threads',str(max(1,min(8,(os.cpu_count() or 2)//2)))]
caption_cache={}
outputs=set()
THREADS=max(1,min(8,(os.cpu_count() or 2)//2))
cv2.setNumThreads(THREADS)


progress_lock=threading.Lock()
jobs={}

def report(job, phase, percent=None):
    if not job: return
    with progress_lock:
        now=time.monotonic()
        for k in list(jobs):
            if now-jobs[k]['updated']>1800: jobs.pop(k,None)
        if len(jobs)>=256 and job not in jobs: jobs.pop(min(jobs,key=lambda k: jobs[k]['updated']),None)
        jobs[job]={'phase':phase,'percent':percent,'updated':now}

def job_id(value):
    return str(uuid.UUID(value)) if value else None

@app.get('/progress/<key>')
def progress(key):
    with progress_lock:
        data=jobs.get(job_id(key))
        return jsonify(phase=data['phase'],percent=data['percent']) if data else jsonify(phase='Waiting for server',percent=None)

NO_FFMPEG='FFmpeg is not installed. Open MP4 or MOV files in Chrome, Edge or Safari, which edit and render them in the browser without FFmpeg.'

def has_ffmpeg(): return _shutil.which('ffmpeg') is not None

def run(args,timeout=300):
    if args and args[0]=='ffmpeg' and not has_ffmpeg(): raise ValueError(NO_FFMPEG)
    try:
        return subprocess.run(args,check=True,capture_output=True,text=True,errors='replace',timeout=timeout)
    except subprocess.CalledProcessError as e:
        raise ValueError((e.stderr or e.stdout or 'The video could not be processed. Import it again, or convert it to MP4 first.').strip()[-450:]) from e
    except subprocess.TimeoutExpired as e:
        raise ValueError(f'Video processing took longer than {timeout//60} minutes. Try a shorter clip.') from e

def check_youtube_url(url):
    u=urlparse(url)
    if u.scheme!='https' or u.hostname not in ('youtube.com','www.youtube.com','m.youtube.com','youtu.be') or u.username or u.password:
        raise ValueError('Use a valid HTTPS YouTube URL')

def mp4_format(megabytes,h264_only):
    """The best MP4 that fits the size limit, H.264 first: every browser and phone decodes it."""
    sizes=(f'[filesize<{megabytes}M]',f'[filesize_approx<{megabytes}M]')
    h264='[ext=mp4][vcodec^=avc1]'
    choices=['bv*'+h264+size for size in sizes]+['b'+h264]
    if not h264_only: choices+=['bv*[ext=mp4]'+size for size in sizes]+['b[ext=mp4]']
    return '/'.join(choices)

def clock(seconds): return f'{int(seconds)//60}:{int(seconds)%60:02d}'

def download_video(url,dest,job,raw=False,phone=None):
    """phone is a progress callback for a link sent from the online studio; it also limits the file size."""
    from yt_dlp import YoutubeDL
    notify=phone or functools.partial(report,job)
    def hook(d):
        if d['status']=='downloading':
            total=d.get('total_bytes') or d.get('total_bytes_estimate')
            percent=round(100*d.get('downloaded_bytes',0)/total,1) if total else None
            notify('Downloading YouTube video',percent)
        elif d['status']=='finished': notify('Preparing downloaded video')
    # The phone's copy goes through the cloud, which takes uploads up to 95 MB.
    megabytes=90 if phone else 200
    refused=[]
    def check(info,*,incomplete=False):
        duration=info.get('duration') or 0
        if info.get('is_live') or info.get('live_status') in ('is_live','is_upcoming'): reason='Live streams cannot be imported. Try again when the recording is up.'
        elif duration>MAX_SOURCE_SECONDS: reason=f'This video is {clock(duration)} long. Clip Studio imports videos up to {clock(MAX_SOURCE_SECONDS)}.'
        else: return None
        refused.append(reason)
        return reason
    options={'noplaylist':True,'match_filter':check,'max_filesize':megabytes*1024*1024,
        # Without FFmpeg the browser decodes the file itself, so prefer one H.264 MP4 stream.
        'format':mp4_format(megabytes,h264_only=bool(phone)),'outtmpl':str(dest),'progress_hooks':[hook],'socket_timeout':30,'retries':2,'fragment_retries':2,'quiet':True,'no_warnings':True}
    try:
        with YoutubeDL(options) as ydl: info=ydl.extract_info(url,download=True)
        if not dest.is_file(): raise ValueError(refused[-1] if refused else f'No version of this video fits the {megabytes} MB limit.')
        return info.get('title') or 'clip'
    except Exception as e:
        dest.unlink(missing_ok=True)
        raise ValueError(str(e)[-450:]) from e

def source(key):
    key=str(uuid.UUID(key))
    p=root/(key+'.mp4')
    if not p.is_file(): raise ValueError('This video is no longer open. Import it again, then retry.')
    return p

def neutralize(frame):
    hsv=cv2.cvtColor(frame,cv2.COLOR_BGR2HSV)
    h,s,v=cv2.split(hsv)
    # Approximate colored kit candidates; preserve grass and tonal detail.
    mask=((s>65)&(v>45)&((h<35)|(h>85))).astype(np.uint8)*255
    mask=cv2.morphologyEx(mask,cv2.MORPH_OPEN,np.ones((3,3),np.uint8))
    mask=cv2.GaussianBlur(mask,(5,5),0).astype(np.float32)/255
    gray=cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY)
    neutral=cv2.cvtColor(gray,cv2.COLOR_GRAY2BGR)
    return (frame*(1-mask[:,:,None])+neutral*mask[:,:,None]).astype(np.uint8)

@app.errorhandler(Exception)
def error(e):
    from werkzeug.exceptions import HTTPException
    if isinstance(e,HTTPException): return jsonify(error=e.description),e.code
    return jsonify(error=str(e)[:500]),400

@app.get('/')
def index(): return send_from_directory(Path(__file__).parent,'index.html')

@app.get('/editor-version.json')
def editor_version():
    response = jsonify(ui=EDITOR_VERSION)
    response.cache_control.no_store = True
    return response

@app.get('/editor.webmanifest')
@app.get('/editor.css')
@app.get('/editor.js')
@app.get('/timeline.js')
@app.get('/answer.js')
@app.get('/editor-worker.js')
@app.get('/editor-192.png')
@app.get('/editor-512.png')
def editor_asset():
    return send_from_directory(Path(__file__).parent, request.path[1:])

BROWSER_MODULES={'media.js','mp4.js','decode.js','gl.js','night.js','captions.js','mux.js','zip.js','preview.js'}

@app.get('/browser/<name>')
def browser_module(name):
    """The in-browser media engine (ES modules)."""
    if name not in BROWSER_MODULES: return jsonify(error='Not found'),404
    return send_from_directory(Path(__file__).parent/'browser', name, mimetype='text/javascript')

QUIZ_DIR=Path(__file__).resolve().parent.parent/'quiz-arena'
QUIZ_ASSETS={'quiz.css','quiz.webmanifest','quiz-worker.js','quiz-192.png','quiz-512.png','app/main.js','app/pack.js','app/scoring.js','app/version.js','app/protocol.js','app/room.js','app/shell.js','app/party.js','app/authoring.js','app/distractors.js','app/studio/panel.js','app/studio/history.js'}
PACK_ID=re.compile(r'^[a-z0-9][a-z0-9-]{0,63}$')

def pack_dirs():
    """Pack folders by id: bundled samples first, then local packs, which win on a clash."""
    local=Path(os.environ.get('QUIZ_PACKS_DIR') or QUIZ_DIR.parent/'quiz-packs')
    found={}
    for origin,base in (('sample',QUIZ_DIR/'packs'),('local',local)):
        if not base.is_dir(): continue
        for d in sorted(base.iterdir()):
            if d.is_dir() and PACK_ID.match(d.name) and (d/'pack.json').is_file(): found[d.name]=(origin,d)
    return found

def no_store(response):
    response.cache_control.no_store=True
    return response

@app.get('/quiz/')
def quiz(): return no_store(send_from_directory(QUIZ_DIR,'index.html'))

@app.get('/quiz/party')
def quiz_party(): return no_store(send_from_directory(QUIZ_DIR,'party.html'))

@app.get('/quiz/version.json')
def quiz_version(): return no_store(jsonify(ui=QUIZ_VERSION))

@app.get('/quiz/<path:name>')
def quiz_asset(name):
    if name not in QUIZ_ASSETS: return jsonify(error='Not found'),404
    response=send_from_directory(QUIZ_DIR,name)
    return no_store(response) if name=='quiz-worker.js' else response

@app.get('/quiz/packs.json')
def quiz_packs():
    import json
    packs=[]
    for pack_id,(origin,d) in pack_dirs().items():
        try: data=json.loads((d/'pack.json').read_text(encoding='utf-8'))
        except (OSError,ValueError): continue
        episodes=data.get('episodes') if isinstance(data.get('episodes'),list) else []
        packs.append({'id':pack_id,'title':str(data.get('title') or pack_id),'description':str(data.get('description') or ''),
            'episodes':len(episodes),'questions':sum(len(e.get('questions') or []) for e in episodes if isinstance(e,dict)),
            'origin':origin,'base':f'/quiz/packs/{pack_id}/'})
    packs.sort(key=lambda p:(p['origin']!='local',p['title'].lower()))
    return no_store(jsonify(packs=packs))

@app.get('/quiz/packs/<pack_id>/<path:name>')
def quiz_pack_file(pack_id,name):
    entry=pack_dirs().get(pack_id)
    if not entry: return jsonify(error='Pack not found'),404
    if name!='pack.json' and not re.fullmatch(r'[A-Za-z0-9._/-]+\.(mp4|webm|jpg|jpeg|png|webp)',name): return jsonify(error='Not found'),404
    response=send_from_directory(entry[1],name)
    return no_store(response) if name=='pack.json' else response

@app.get('/health')
def health(): return jsonify(status='ok',service=SERVICE_VERSION,editor=EDITOR_VERSION,quiz=QUIZ_VERSION,ffmpeg=has_ffmpeg(),pid=os.getpid())

SHUTDOWN_HEADER='X-Clip-Studio'

def stop_process():
    workspace.cleanup()
    os._exit(0)

@app.post('/shutdown')
def shutdown():
    """Stop the service from scripts/clip.ps1 or clip.sh. The custom header makes a browser send a CORS
    preflight first, which this service never answers, so a web page cannot stop it."""
    if request.headers.get(SHUTDOWN_HEADER)!='shutdown': return jsonify(error='Send the X-Clip-Studio: shutdown header'),403
    if request.headers.get('Origin'): return jsonify(error='Not allowed from a web page'),403
    if lock.locked() and request.args.get('force')!='1': return jsonify(error='A render or import is running; add ?force=1 to stop anyway'),409
    threading.Timer(0.3,stop_process).start()
    return jsonify(status='stopping',pid=os.getpid())

@app.get('/media/<key>')
def media(key): return send_from_directory(root,source(key).name)

def build_filmstrip(path):
    tiles, tile_w, tile_h = 16, 128, 72
    sheet = np.zeros((tile_h, tiles * tile_w, 3), dtype=np.uint8)
    cap = cv2.VideoCapture(str(path))
    try:
        count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if count < 1:
            raise ValueError('Unable to read source frames')
        for i in range(tiles):
            frame_index = (2 * i + 1) * count // (2 * tiles)
            if not cap.set(cv2.CAP_PROP_POS_FRAMES, frame_index):
                raise ValueError('Cannot seek to thumbnail frame')
            ok, frame = cap.read()
            if not ok:
                raise ValueError('Unable to read thumbnail frame')
            h, w = frame.shape[:2]
            scale = min(tile_w / w, tile_h / h)
            tw, th = max(1, round(w * scale)), max(1, round(h * scale))
            x, y = i * tile_w + (tile_w - tw) // 2, (tile_h - th) // 2
            sheet[y:y+th, x:x+tw] = cv2.resize(frame, (tw, th), interpolation=cv2.INTER_AREA)
    finally:
        cap.release()
    ok, encoded = cv2.imencode('.jpg', sheet, [cv2.IMWRITE_JPEG_QUALITY, 80])
    if not ok:
        raise ValueError('Unable to encode thumbnails')
    return encoded.tobytes()

@app.get('/filmstrip/<uuid:key>')
def filmstrip(key):
    path = source(str(key))
    cached = path.with_suffix('.jpg')
    with filmstrip_lock:
        if not cached.is_file():
            temp = cached.with_suffix('.jpg.tmp')
            try:
                temp.write_bytes(build_filmstrip(path))
                temp.replace(cached)
            finally:
                temp.unlink(missing_ok=True)
    response = send_file(cached, mimetype='image/jpeg', max_age=31536000)
    response.cache_control.public = False
    response.cache_control.private = True
    response.cache_control.immutable = True
    return response

@app.post('/import')
def ingest():
    job=job_id(request.args.get('job'))
    report(job,'Waiting for import')
    key=str(uuid.uuid4())
    dest=root/(key+'.mp4')
    title='clip'
    with lock:
        if 'file' in request.files:
            title=Path(request.files['file'].filename.replace('\\','/')).stem
            tmp=root/(key+'.upload')
            request.files['file'].save(tmp)
            report(job,'Preparing local video')
            try: run(['ffmpeg','-y','-i',str(tmp),'-t',str(MAX_SOURCE_SECONDS),'-map','0:v:0','-an','-fps_mode','cfr','-c:v','libx264','-preset','veryfast','-threads',str(THREADS),'-pix_fmt','yuv420p','-movflags','+faststart',str(dest)],timeout=900)
            finally: tmp.unlink(missing_ok=True)
        else:
            data=request.get_json()
            check_youtube_url(data['url'])
            if data.get('authorized') is not True: raise ValueError('Confirm permission to download and edit')
            # No playlists, cookies or arbitrary downloader arguments.
            report(job,'Checking and downloading YouTube video')
            raw=request.args.get('raw')=='1'
            title=download_video(data['url'],dest,job,raw)
            if raw:
                # The browser engine reads and normalizes the download itself; no FFmpeg needed.
                report(job,'Video downloaded',100)
                return jsonify(id=key,title=title,prefix=slug(title),raw=True)
            # Normalize the editable timeline to constant frame rate.
            tmp=root/(key+'.cfr.mp4')
            try:
                run(['ffmpeg','-y','-i',str(dest),'-t',str(MAX_SOURCE_SECONDS),'-map','0:v:0','-an','-fps_mode','cfr','-c:v','libx264','-preset','veryfast','-threads',str(THREADS),'-pix_fmt','yuv420p','-movflags','+faststart',str(tmp)],timeout=900)
                tmp.replace(dest)
            finally: tmp.unlink(missing_ok=True)
        report(job,'Checking video preview')
        cap=cv2.VideoCapture(str(dest))
        fps=cap.get(cv2.CAP_PROP_FPS); count=cap.get(cv2.CAP_PROP_FRAME_COUNT)
        width=int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); height=int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        cap.release()
        if not math.isfinite(fps) or fps<=0 or count<=0 or min(width,height)<=0: raise ValueError('Unable to read video')
        report(job,'Video ready',100)
        return jsonify(id=key,duration=count/fps,fps=fps,frames=int(count),width=width,height=height,title=title,prefix=slug(title))

def slug(value):
    value=unicodedata.normalize('NFKC',str(value or '')).lower()
    return re.sub(r'[\W_]+','-',value,flags=re.UNICODE).strip('-')[:64].strip('-') or 'clip'

def filename(prefix,index,ext='mp4',part=None):
    """part names an answer video of the clip file with this index: 'answer', or 'answer 2' for its second clip."""
    if type(index) is not int or not 1<=index<=99999: raise ValueError('Invalid file index')
    if part is not None and not (isinstance(part,str) and re.fullmatch(r'answer( [1-9][0-9]?)?',part)): raise ValueError('Invalid file part')
    return f'{slug(prefix)} -- {index:02d}{" "+part if part else ""}.{ext}'

def output_path(key):
    key=str(uuid.UUID(key))
    if key not in outputs: raise ValueError('Export not found')
    return source(key)

@app.get('/download/<key>')
def download(key):
    name=filename(request.args.get('prefix'),int(request.args.get('index','1')),part=request.args.get('part'))
    return send_file(output_path(key),as_attachment=True,download_name=name)

@app.post('/archive')
def archive():
    d=request.get_json(); items=d['items']
    if not isinstance(items,list) or not 1<=len(items)<=200: raise ValueError('Choose 1–200 completed files')
    names=set(); entries=[]
    for item in items:
        name=filename(item['prefix'],item['index'],part=item.get('part'))
        if name in names: raise ValueError('Duplicate archive filename')
        names.add(name); entries.append((output_path(item['id']),name))
    path=root/(str(uuid.uuid4())+'.zip')
    try:
        with zipfile.ZipFile(path,'w',compression=zipfile.ZIP_STORED) as z:
            for p,name in entries: z.write(p,name)
        response=send_file(path,as_attachment=True,download_name=filename(d['prefix'],d.get('index',1),'zip'))
        response.direct_passthrough = False
        response.call_on_close(lambda: path.unlink(missing_ok=True))
        return response
    except Exception:
        path.unlink(missing_ok=True); raise

@functools.lru_cache(maxsize=1)
def encoder():
    # A listed encoder is not proof that the driver/device is usable.
    if not has_ffmpeg(): raise ValueError(NO_FFMPEG)
    for codec,opts in [('h264_nvenc',['-preset','p4','-rc','vbr','-cq','23','-b:v','0']),('libx264',CPU_OPTS)]:
        try:
            run(['ffmpeg','-v','error','-f','lavfi','-i','color=size=320x240:rate=25','-frames:v','2','-c:v',codec,*opts,'-f','null','-'])
            return codec,opts
        except ValueError: pass
    raise ValueError('FFmpeg has no usable H.264 encoder. Install a full FFmpeg build, or open MP4 or MOV files in Chrome, Edge or Safari, which render without FFmpeg.')

def edit_plan(d, fps, count):
    segments=d.get('segments')
    if segments is None: segments=[{'start':d['start'],'end':d['end']}]
    if not isinstance(segments,list) or not 1<=len(segments)<=20: raise ValueError('One file can hold 1 to 20 clips. Select fewer clips in Export, or export them as separate files.')
    ranges=[]; joins=[]
    for i,seg in enumerate(segments):
        start,end=map(float,(seg['start'],seg['end']))
        if not all(math.isfinite(v) for v in (start,end)) or not 0<=start<end<=count/fps+.001: raise ValueError('The clip starts or ends outside the video. Set its start and end again in Cut clips.')
        lo,hi=round(start*fps),min(count,round(end*fps))
        if hi<=lo: raise ValueError('The clip is shorter than one frame. Move its start and end further apart in Cut clips.')
        if ranges and lo<ranges[-1][1]: raise ValueError('Two clips overlap. Trim one of them in Cut clips so that it ends before the next one starts.')
        ranges.append((lo,hi))
        if i:
            t=seg.get('transition',{}); kind=t.get('kind','cut')
            sec=float(t.get('duration',0))
            if kind not in ('cut','dissolve','dip-black','wipe-left') or not math.isfinite(sec) or not 0<=sec<=2: raise ValueError('A transition must be between 0 and 2 seconds. Change its length in Export.')
            n=0 if kind=='cut' else round(sec*fps)
            if kind!='cut' and n<2: raise ValueError('A transition is too short. Make it longer in Export, or choose a plain cut.')
            joins.append((kind,n))
    for i,(lo,hi) in enumerate(ranges):
        if (joins[i-1][1] if i else 0)+(joins[i][1] if i<len(joins) else 0)>=hi-lo: raise ValueError('The transitions are longer than the clip between them. Shorten them in Export, or make the clip longer in Cut clips.')
    if sum(hi-lo for lo,hi in ranges)>60*fps: raise ValueError('One file can be up to 60 seconds long. Trim the clip in Cut clips, or export the clips as separate files.')
    return ranges,joins

def blend(a,b,kind,t):
    if kind=='dissolve': return cv2.addWeighted(a,1-t,b,t,0)
    if kind=='dip-black': return cv2.convertScaleAbs(a if t<.5 else b,alpha=abs(1-2*t))
    if kind=='wipe-left':
        result=a.copy(); x=round(a.shape[1]*t); result[:,:x]=b[:,:x]; return result
    raise ValueError('Unknown transition')

class EncoderError(ValueError): pass

def output_dimensions(width, height, resolution):
    if resolution == 'original':
        return width, height
    if type(resolution) is not int or resolution not in RESOLUTIONS:
        raise ValueError('Invalid export resolution')
    short_edge = min(width, height)
    if resolution > short_edge:
        raise ValueError('The export resolution is larger than the cropped picture. Choose a lower export resolution, or crop less.')
    # Round each proportional dimension to the nearest even pixel, with ties rounding up.
    return tuple(2 * ((size * resolution + short_edge) // (2 * short_edge)) for size in (width, height))

def mask_plan(masks, fps, count):
    """Converts masks in percent of the source frame and source seconds to cropped pixel boxes and frame ranges."""
    if masks is None: return ()
    if not isinstance(masks,list) or len(masks)>200: raise ValueError('A clip can have up to 200 masks. Remove some under Masks.')
    plan=[]
    for m in masks:
        try: values=[float(m[k]) for k in ('x','y','w','h','start','end')]
        except (KeyError,TypeError,ValueError): raise ValueError('A mask has times or a size that cannot be used. Under Masks, set To later than From, or remove the mask and draw it again.') from None
        mx,my,mw,mh,start,end=values
        if not all(math.isfinite(v) for v in values) or not (0<=mx<=100 and 0<=my<=100 and 0<mw<=100 and 0<mh<=100 and 0<=start<end): raise ValueError('A mask has times or a size that cannot be used. Under Masks, set To later than From, or remove the mask and draw it again.')
        # Source pixels, then clipped to the crop.
        plan.append((mx,my,mw,mh,max(0,round(start*fps)),min(count,round(end*fps))))
    return tuple(plan)

def mask_boxes(plan, geometry, w, h):
    x,y,cw,ch=geometry
    boxes=[]
    for mx,my,mw,mh,lo,hi in plan:
        x0=max(0,round(w*mx/100)-x); y0=max(0,round(h*my/100)-y)
        x1=min(cw,round(w*(mx+mw)/100)-x); y1=min(ch,round(h*(my+mh)/100)-y)
        if x1>x0 and y1>y0 and hi>lo: boxes.append((x0,y0,x1,y1,lo,hi))
    return tuple(boxes)

def apply_masks(frame, boxes, index):
    """Fills each active box with its own mean colour so text under it cannot be read."""
    for x0,y0,x1,y1,lo,hi in boxes:
        if lo<=index<hi:
            region=frame[y0:y1,x0:x1]
            region[:]=np.array(cv2.mean(region)[:3],dtype=np.uint8)
    return frame

def encode_frames(p,out,ranges,joins,geometry,dimensions,filt,hide,codec,opts,job,fps,w,h,masks=()):
    x,y,cw,ch=geometry
    output_w,output_h=dimensions
    hider=None
    if hide:
        stamp=(p.name,p.stat().st_mtime_ns,p.stat().st_size)
        if stamp not in caption_cache:
            report(job,'Scanning source for captions')
            caption_cache[stamp]=night.caption_hider(p)
        hider=caption_cache[stamp]
    cap=cv2.VideoCapture(str(p))
    other=None
    proc=None
    try:
        if any(n for _,n in joins): other=cv2.VideoCapture(str(p))
        looks={c:night.NightPitch(w,h,hider) for c in (cap,other) if c is not None} if filt=='night' else {}
        def seek(c,frame):
            if not c.set(cv2.CAP_PROP_POS_FRAMES,frame): raise ValueError('Cannot seek to source frame')
            if filt=='night': looks[c].seek()
        def read(c):
            index=int(c.get(cv2.CAP_PROP_POS_FRAMES))
            ok,frame=c.read()
            if not ok: raise ValueError('The video ends earlier than it says. Move the end of the clip a little earlier in Cut clips, or import the video again.')
            if filt=='night': frame=looks[c].prepare(frame,index)
            frame=frame[y:y+ch,x:x+cw]
            if filt=='night': frame=looks[c].render(frame)
            elif filt=='neutral': frame=neutralize(frame)
            elif filt=='gray': frame=cv2.cvtColor(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY),cv2.COLOR_GRAY2BGR)
            return apply_masks(frame,masks,index) if masks else frame
        total=sum(hi-lo for lo,hi in ranges)-sum(n for _,n in joins)
        written=0
        report(job,'Rendering frames',0)
        with tempfile.TemporaryFile() as stderr:
            proc=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pixel_format','bgr24','-video_size',f'{output_w}x{output_h}','-framerate',str(fps),'-i','pipe:0','-an','-c:v',codec,*opts,'-pix_fmt','yuv420p','-movflags','+faststart',str(out)],stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=stderr)
            # The OS pipe overlaps filtering and encoding with bounded buffering.
            def write(frame):
                nonlocal written
                if dimensions != (cw,ch):
                    frame=cv2.resize(frame,dimensions,interpolation=cv2.INTER_AREA)
                proc.stdin.write(np.ascontiguousarray(frame).tobytes())
                written+=1
                if written%5==0 or written==total: report(job,'Rendering frames',round(100*written/total))
            try:
                for i,(lo,hi) in enumerate(ranges):
                    incoming=joins[i-1][1] if i else 0
                    kind,n=joins[i] if i<len(joins) else ('cut',0)
                    seek(cap,lo+incoming)
                    for _ in range(hi-lo-incoming-n): write(read(cap))
                    if n:
                        seek(other,ranges[i+1][0])
                        for j in range(n): write(blend(read(cap),read(other),kind,j/(n-1)))
                report(job,'Finalizing MP4')
                proc.stdin.close()
                if proc.wait(timeout=300)!=0:
                    stderr.seek(0)
                    raise EncoderError(stderr.read().decode(errors='replace')[-450:] or 'The video could not be encoded. Try again, or choose a lower export resolution.')
            except (BrokenPipeError,subprocess.TimeoutExpired) as e:
                raise EncoderError('The video encoder stopped. Try again, or choose a lower export resolution.') from e
    finally:
        cap.release()
        if other is not None: other.release()
        if proc is not None:
            if proc.poll() is None: proc.kill()
            try: proc.stdin.close()
            except OSError: pass
            proc.wait()

def render(d, job, masks=None):
    """Renders one edit plan; returns (key, dimensions, cached, codec). Callers hold no lock."""
    p=source(d['id'])
    crop=list(map(float,d['crop']))
    if len(crop)!=4 or not all(math.isfinite(x) and 0<=x<=45 for x in crop): raise ValueError('Invalid crop')
    filt=d.get('filter','night')
    if filt not in ('night','neutral','gray','none'): raise ValueError('Unknown filter')
    hide=filt=='night' and d.get('hideCaptions',True) is not False
    left,top,right,bottom=crop
    key=str(uuid.uuid4()); out=root/(key+'.mp4')
    # Serialize expensive renders to avoid CPU/GPU oversubscription and coalesce identical requests.
    with lock:
        cap=cv2.VideoCapture(str(p))
        try:
            fps=cap.get(cv2.CAP_PROP_FPS); count=int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
            if not math.isfinite(fps) or not 0<fps<=120: raise ValueError('Unsupported frame rate')
            ranges,joins=edit_plan(d,fps,count)
            w=int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); h=int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        finally: cap.release()
        x=int(w*left/100); y=int(h*top/100)
        cw=(int(w*(100-left-right)/100)//2)*2; ch=(int(h*(100-top-bottom)/100)//2)*2
        if cw<16 or ch<16: raise ValueError('The crop leaves almost no picture. Lower the crop percentages in the filter settings.')
        geometry=(x,y,cw,ch)
        dimensions=output_dimensions(cw,ch,d.get('resolution','original'))
        boxes=mask_boxes(mask_plan(masks,fps,count),geometry,w,h)
        codec,opts=encoder()
        cache_key=(p.name,p.stat().st_size,p.stat().st_mtime_ns,tuple(ranges),tuple(joins),geometry,dimensions,filt,hide,boxes,codec,SERVICE_VERSION)
        cached=render_cache.get(cache_key)
        if cached and (root/(cached+'.mp4')).is_file():
            report(job,'Reused completed render',100)
            return cached,dimensions,True,codec
        try:
            try:
                encode_frames(p,out,ranges,joins,geometry,dimensions,filt,hide,codec,opts,job,fps,w,h,boxes)
            except EncoderError:
                if codec=='libx264': raise
                out.unlink(missing_ok=True)
                report(job,'GPU encoder failed; retrying on CPU')
                codec='libx264'
                encode_frames(p,out,ranges,joins,geometry,dimensions,filt,hide,codec,CPU_OPTS,job,fps,w,h,boxes)
            if not out.is_file() or not out.stat().st_size: raise ValueError('The rendered clip came out empty. Try again; if it stays empty, import the video again.')
        except Exception:
            out.unlink(missing_ok=True)
            raise
        outputs.add(key)
        render_cache[cache_key]=key
    return key,dimensions,False,codec

@app.post('/export')
def export():
    d=request.get_json()
    job=job_id(request.args.get('job'))
    report(job,'Waiting for renderer')
    if d.get('wholeFile'): d={**d,**answer_file_settings(d['id'],d.get('resolution'))}
    key,dimensions,cached,codec=render(d,job,d.get('masks'))
    if cached: return jsonify(id=key,url='/media/'+key,cached=True,width=dimensions[0],height=dimensions[1])
    report(job,'Export ready',100)
    return jsonify(id=key,url='/media/'+key,cached=False,encoder=codec,width=dimensions[0],height=dimensions[1])

# ---------- Quiz authoring: save an episode into a local pack ----------

import json, shutil
from jsonschema import Draft202012Validator

PACK_SCHEMA=Draft202012Validator(json.loads((QUIZ_DIR/'schema'/'pack-v1.schema.json').read_text(encoding='utf-8')))
pack_lock=threading.Lock()

def local_packs_dir():
    return Path(os.environ.get('QUIZ_PACKS_DIR') or QUIZ_DIR.parent/'quiz-packs')

def pack_problems(pack):
    """Schema errors plus the checks JSON Schema cannot express (mirrors validatePack in quiz-arena)."""
    problems=[f"{'/'.join(map(str,e.absolute_path)) or 'pack'}: {e.message}" for e in PACK_SCHEMA.iter_errors(pack)]
    if problems: return problems[:10]
    seen=set()
    for ep in pack['episodes']:
        if ep['id'] in seen: problems.append(f"episode {ep['id']}: duplicate id")
        seen.add(ep['id'])
        facts={f['id'] for f in ep['facts']}
        qids=set()
        for q in ep['questions']:
            if q['id'] in qids: problems.append(f"{ep['id']}/{q['id']}: duplicate question id")
            qids.add(q['id'])
            if 'factId' in q and q['factId'] not in facts: problems.append(f"{ep['id']}/{q['id']}: factId does not match a fact")
            labels=[o['label'].strip().lower() for o in q['options']]
            if len(set(labels))!=len(labels): problems.append(f"{ep['id']}/{q['id']}: two options share a label")
            if len({o['id'] for o in q['options']})!=len(q['options']): problems.append(f"{ep['id']}/{q['id']}: duplicate option id")
        if all(q.get('optional') for q in ep['questions']): problems.append(f"{ep['id']}: needs a required question")
    return problems

def told_problems(pack, problems):
    """For the designer: names each clip instead of its place in the pack, and says where to fix it."""
    def name(m):
        try: return f'clip "{pack["episodes"][int(m[1])]["id"]}"'
        except (KeyError,IndexError,TypeError): return m[0]
    return '; '.join(re.sub(r'^episodes/(\d+)',name,p) for p in problems[:5])+'. Open the clip in Quiz questions, correct it there, then save or upload again.'

def read_json(path, default):
    try: return json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError: return default

def write_json(path, data):
    tmp=path.with_suffix(path.suffix+'.tmp')
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    tmp.replace(path)

@app.get('/quiz/studio/packs')
def studio_packs():
    base=local_packs_dir(); packs=[]
    if base.is_dir():
        for d in sorted(base.iterdir()):
            if d.is_dir() and PACK_ID.match(d.name) and (d/'pack.json').is_file():
                data=read_json(d/'pack.json',{})
                packs.append({'id':d.name,'title':str(data.get('title') or d.name),'episodes':len(data.get('episodes') or [])})
    return no_store(jsonify(packs=packs,folder=str(base)))

@app.get('/quiz/studio/packs/<pack_id>')
def studio_pack(pack_id):
    if not PACK_ID.match(pack_id): return jsonify(error='Pack not found'),404
    d=local_packs_dir()/pack_id
    if not (d/'pack.json').is_file(): return jsonify(error='Pack not found'),404
    return no_store(jsonify(pack=read_json(d/'pack.json',{}),studio=read_json(d/'studio.json',{'episodes':{}})))

GLIMPSE_SECONDS=1.0

def cut_glimpse(original,event_end,out):
    """The extra-second hint: the last second of the event, cut from the unredacted original clip.
    event_end is in the original clip's own time. Returns False when FFmpeg is missing or fails;
    the episode is then saved without the hint."""
    if not has_ffmpeg(): return False
    try:
        run(['ffmpeg','-y','-v','error','-ss',f'{max(0.0,event_end-GLIMPSE_SECONDS):.3f}','-i',str(original),'-t',f'{GLIMPSE_SECONDS:.3f}',
             '-an','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-movflags','+faststart',str(out)])
        return out.is_file() and out.stat().st_size>0
    except ValueError:
        out.unlink(missing_ok=True)
        return False

def answer_file_settings(key,resolution):
    """Render settings of an answer video that is another file: shown whole, and in its own size
    when the chosen resolution is larger."""
    cap=cv2.VideoCapture(str(source(str(key)))); short=min(cap.get(cv2.CAP_PROP_FRAME_WIDTH),cap.get(cv2.CAP_PROP_FRAME_HEIGHT)); cap.release()
    fits=isinstance(resolution,int) and resolution<=short
    return {'id':str(key),'crop':[0,0,0,0],'resolution':resolution if fits else 'original'}

def saved_at():
    """With milliseconds, as online: a cached render saves twice within one second, and the editor
    tells a new save from the uploaded one by this time."""
    now=time.time()
    return time.strftime('%Y-%m-%dT%H:%M:%S',time.gmtime(now))+f'.{int(now*1000)%1000:03d}Z'

@app.post('/quiz/studio/episodes')
def studio_save():
    """Renders the redacted and original clips of one episode and saves it into a local pack."""
    job=job_id(request.args.get('job'))
    uploads=None
    if request.files:
        # Clips rendered in the browser: save them as they are.
        d=json.loads(request.form.get('data') or '{}')
        uploads={k:request.files.get(k) for k in ('redacted','original')}
        if not all(uploads.values()): raise ValueError('Send both the redacted and the original clip')
        # The browser also renders the extra-second hint, so it exists without FFmpeg.
        if request.files.get('glimpse'): uploads['glimpse']=request.files['glimpse']
    else: d=request.get_json()
    meta=d.get('pack') or {}; episode=d.get('episode'); r=d.get('render') or {}
    pack_id=str(meta.get('id') or '')
    if not PACK_ID.match(pack_id): raise ValueError('The pack title needs at least one letter or digit from A to Z. Change it beside Pack.')
    if not isinstance(episode,dict) or not PACK_ID.match(str(episode.get('id') or '')): raise ValueError('The clip id can only have lowercase letters, digits and hyphens. Change it under Clip details and facts.')
    ep_id=episode['id']
    folder=local_packs_dir()/pack_id
    with pack_lock:
        pack=read_json(folder/'pack.json',None) or {'format':'football-quiz/pack','formatVersion':1,'id':pack_id,'title':'','episodes':[]}
    pack['title']=str(meta.get('title') or pack.get('title') or pack_id).strip()
    if meta.get('description'): pack['description']=str(meta['description'])
    episode={**episode,'media':{'redacted':f'media/{ep_id}-redacted.mp4','original':f'media/{ep_id}-original.mp4'}}
    episodes=[e for e in pack['episodes'] if e.get('id')!=ep_id]
    index=next((i for i,e in enumerate(pack['episodes']) if e.get('id')==ep_id),len(episodes))
    candidate={**pack,'episodes':episodes[:index]+[episode]+episodes[index:]}
    problems=pack_problems(candidate)
    if problems: return jsonify(error='The clip is not valid yet: '+told_problems(candidate,problems),problems=problems),400
    start,end=float(r['start']),float(r['end'])
    if not (math.isfinite(start) and math.isfinite(end) and 0<=start<end): raise ValueError('The clip ends before it starts. Set its start and end again in Cut clips.')
    pad=float(d.get('originalPadding',2))
    if not math.isfinite(pad) or not 0<=pad<=10: raise ValueError('Invalid padding')
    # The answer video: a chosen range of the source or of another imported video, else the clip
    # with the padding around it.
    answer=d.get('answer')
    if answer is not None:
        try:
            answer_file,answer_source=str(answer.get('file') or '')[:200],answer.get('source')
            answer={'start':float(answer['start']),'end':float(answer['end'])}
        except (AttributeError,KeyError,TypeError,ValueError): raise ValueError('The answer video ends before it starts. Set its start and end again in the Answer video box.') from None
        if not all(math.isfinite(v) for v in answer.values()) or not 0<=answer['start']<answer['end']: raise ValueError('The answer video ends before it starts. Set its start and end again in the Answer video box.')
        if answer['end']-answer['start']>60.001: raise ValueError('The answer video can be up to 60 seconds long. Bring its start and end closer together in the Answer video box.')
    else: answer_file=''
    first,last=(answer['start'],answer['end']) if answer else (max(0.0,start-pad),end+pad)
    if d.get('check') is True and uploads is None: return jsonify(ok=True)
    settings={k:r[k] for k in ('id','crop','filter','hideCaptions','resolution') if k in r}
    if uploads is None:
        report(job,'Rendering question clip')
        redacted,_,_,_=render({**settings,'start':start,'end':end},job,d.get('masks') or [])
        cap=cv2.VideoCapture(str(source(r['id']))); total=cap.get(cv2.CAP_PROP_FRAME_COUNT)/cap.get(cv2.CAP_PROP_FPS); cap.release()
        report(job,'Rendering answer video')
        look={**settings,**answer_file_settings(answer_source,settings.get('resolution'))} if answer_file else settings
        original,_,_,_=render({**look,'filter':'none','start':first,'end':last if answer else min(total,last)},job)
        clips=((root/(redacted+'.mp4'),episode['media']['redacted']),(root/(original+'.mp4'),episode['media']['original']))
    else:
        clips=[]
        try:
            for kind in uploads:
                path=root/(str(uuid.uuid4())+'.mp4')
                if kind=='glimpse': episode['media']['glimpse']=f'media/{ep_id}-glimpse.mp4'
                clips.append((path,episode['media'][kind]))
                uploads[kind].save(path)
                with open(path,'rb') as f: head=f.read(12)
                if path.stat().st_size<16 or head[4:8]!=b'ftyp': raise ValueError('The '+kind+' clip is not an MP4 file')
        except Exception:
            for path,_ in clips: path.unlink(missing_ok=True)
            raise
    # The extra second is the event's last second. It is cut from the answer video where that shows
    # it, else rendered from the source; without the source (clips from a browser) it is left out.
    report(job,'Cutting the extra second')
    glimpse=root/(str(uuid.uuid4())+'.mp4')
    if 'glimpse' in episode['media']: made=False
    elif not answer_file and first<=max(start,end-GLIMPSE_SECONDS) and last>=end: made=cut_glimpse(clips[1][0],end-first,glimpse)
    elif uploads is None:
        name,_,_,_=render({**settings,'filter':'none','start':max(start,end-GLIMPSE_SECONDS),'end':end},job)
        shutil.copyfile(root/(name+'.mp4'),glimpse); made=True
    else: made=False
    if made:
        episode['media']['glimpse']=f'media/{ep_id}-glimpse.mp4'
        clips=[*clips,(glimpse,episode['media']['glimpse'])]
    report(job,'Saving to pack')
    with pack_lock:
        (folder/'media').mkdir(parents=True,exist_ok=True)
        for path,name in clips:
            tmp=folder/(name+'.tmp'); shutil.copyfile(path,tmp); tmp.replace(folder/name)
            if uploads is not None or name.endswith('-glimpse.mp4'): path.unlink(missing_ok=True)
        current=read_json(folder/'pack.json',None) or candidate
        rest=[e for e in current.get('episodes',[]) if e.get('id')!=ep_id]
        at=next((i for i,e in enumerate(current.get('episodes',[])) if e.get('id')==ep_id),len(rest))
        saved={**candidate,'episodes':rest[:at]+[episode]+rest[at:]}
        write_json(folder/'pack.json',saved)
        studio=read_json(folder/'studio.json',{'episodes':{}})
        studio.setdefault('episodes',{})[ep_id]={'sourceTitle':str(d.get('sourceTitle') or ''),'start':start,'end':end,'originalPadding':pad,**({'answer':{**answer,**({'file':answer_file} if answer_file else {})}} if answer else {}),
            'crop':settings.get('crop'),'filter':settings.get('filter'),'hideCaptions':settings.get('hideCaptions'),'resolution':settings.get('resolution'),
            'masks':d.get('masks') or [],'savedAt':saved_at()}
        write_json(folder/'studio.json',studio)
    report(job,'Episode saved',100)
    return jsonify(pack=pack_id,episode=ep_id,episodes=len(saved['episodes']),redacted=f'/quiz/packs/{pack_id}/{episode["media"]["redacted"]}',original=f'/quiz/packs/{pack_id}/{episode["media"]["original"]}')

# ---------- Wrong-option catalog and the AI helper ----------

import catalog, ai_helper

@app.get('/quiz/studio/catalog')
def studio_catalog():
    rules,origin=catalog.rules()
    return no_store(jsonify(entities=catalog.entities(),rules=rules,rulesOrigin=origin,cache=str(catalog.cache_path())))

@app.post('/quiz/studio/catalog/lookup')
def studio_lookup():
    """Finds one player or team on Wikidata, caches it, and with expand=true caches teammates too."""
    d=request.get_json() or {}
    name=str(d.get('name') or '').strip()[:120]; kind=d.get('type')
    if not name or kind not in ('player','team',None): raise ValueError('Give a player or team name')
    wiki=catalog.Wikidata()
    try:
        entity=catalog.find(name,kind)
        fetched=False
        if entity is None or (d.get('expand') and not entity.get('wikidata')):
            entity=wiki.lookup(name,kind); fetched=True
        found=[entity] if fetched else []
        if d.get('expand') and entity['type']=='player': found+=wiki.teammates(entity)
        added=catalog.remember(found) if found else 0
    except catalog.LookupError_ as e: return jsonify(error=str(e)),404
    except catalog.Unreachable as e: return jsonify(error=str(e)),502
    return no_store(jsonify(entity=entity,added=added))

def browser_frames(frames):
    """JPEG frames the editor took from a source that lives only in the browser: [{t, data (base64)}]."""
    import base64, binascii
    if not isinstance(frames,list) or not 1<=len(frames)<=8: raise ValueError('Send 1–8 frames')
    shots=[]
    for f in frames:
        try:
            t=round(float(f['t']),2); data=str(f['data'])
            raw=base64.b64decode(data,validate=True)
        except (KeyError,TypeError,ValueError,binascii.Error): raise ValueError('Invalid frame') from None
        if not math.isfinite(t) or len(raw)>2*1024*1024 or raw[:3]!=b'\xff\xd8\xff': raise ValueError('Frames must be JPEG images under 2 MB')
        shots.append((t,data))
    return shots

@app.get('/quiz/studio/ai')
def studio_ai_status(): return no_store(jsonify(ai_helper.status()))

@app.post('/quiz/studio/ai/suggest')
def studio_ai_suggest():
    """Frames from the episode plus the title go to Claude; suggestions come back for review."""
    d=request.get_json() or {}
    start,end=float(d['start']),float(d['end'])
    if not (math.isfinite(start) and math.isfinite(end) and 0<=start<end): raise ValueError('The clip ends before it starts. Set its start and end again in Cut clips.')
    shots=browser_frames(d['frames']) if d.get('frames') is not None else ai_helper.frames(source(d['id']),start,end)
    if not shots: raise ValueError('Could not read frames from this episode')
    try: result,model=ai_helper.suggest({**d,'start':start,'end':end},shots)
    except ai_helper.Unavailable as e: return jsonify(error=str(e),retry=False),503
    except ai_helper.Failed as e: return jsonify(error=str(e),retry=True),502
    return no_store(jsonify(**result,model=model,frames=[t for t,_ in shots]))

@app.post('/quiz/studio/ai/options')
def studio_ai_options():
    """Wrong options for one question from the facts and the other questions. Text only, so it is quick."""
    d=request.get_json() or {}
    try: result,model=ai_helper.suggest_options(d)
    except ai_helper.Unavailable as e: return jsonify(error=str(e),retry=False),503
    except ai_helper.Failed as e: return jsonify(error=str(e),retry=True),502
    return no_store(jsonify(**result,model=model))

# ---------- Publishing a pack to the cloud ----------

import publish as cloud_publish

@app.get('/quiz/studio/cloud')
def studio_cloud(): return no_store(jsonify(cloud_publish.status(local_packs_dir())))

@app.post('/quiz/studio/packs/<pack_id>/publish')
def studio_publish(pack_id):
    """Uploads the pack's clips that the cloud does not have yet, then the pack itself."""
    if not PACK_ID.match(pack_id): return jsonify(error='Pack not found'),404
    folder=local_packs_dir()/pack_id
    if not (folder/'pack.json').is_file(): return jsonify(error='Pack not found'),404
    job=job_id(request.args.get('job'))
    with pack_lock: pack=read_json(folder/'pack.json',{})
    problems=pack_problems(pack)
    if problems: return jsonify(error='The pack is not valid yet: '+told_problems(pack,problems),problems=problems),400
    # Each clip's save as it is sent, so the editor can tell a later save from the one online.
    saved={i:e['savedAt'] for i,e in read_json(folder/'studio.json',{}).get('episodes',{}).items() if e.get('savedAt')}
    try: result=cloud_publish.publish(folder,lambda phase,percent=None: report(job,phase,percent),local_packs_dir())
    except cloud_publish.NotConfigured as e: return jsonify(error=str(e),configured=False),503
    except cloud_publish.Failed as e: return jsonify(error=str(e)),502
    with pack_lock:
        studio=read_json(folder/'studio.json',{'episodes':{}})
        studio['published']={'url':result['url'],'at':result.get('publishedAt'),'episodes':{e['id']:e['version'] for e in result.get('episodes',[])},'saved':saved}
        write_json(folder/'studio.json',studio)
    return no_store(jsonify(result))

@app.get('/quiz/studio/packs/<pack_id>/stats')
def studio_stats(pack_id):
    """Answer counts from online play; an unpublished pack has none yet."""
    if not PACK_ID.match(pack_id): return jsonify(error='Pack not found'),404
    try: return no_store(jsonify(cloud_publish.stats(local_packs_dir(),pack_id)))
    except cloud_publish.NotConfigured as e: return jsonify(error=str(e),configured=False),503
    except cloud_publish.Failed as e: return jsonify(error=str(e)),502

# ---------- YouTube links sent from the online studio ----------

import links

def download_link(url,dest,progress):
    """The link comes from the cloud, so it is checked again here before yt-dlp sees it."""
    check_youtube_url(url)
    return download_video(url,dest,None,raw=True,phone=progress)

if __name__=='__main__':
    links.start(download_link,root,local_packs_dir())
    app.run(host='127.0.0.1',port=8765,debug=False)
