from flask import Flask, request, jsonify, send_from_directory
from pathlib import Path
from urllib.parse import urlparse
import tempfile, subprocess, uuid, math, threading
import cv2
import numpy as np

app=Flask(__name__, static_folder=None)
app.config['MAX_CONTENT_LENGTH']=250*1024*1024
workspace=tempfile.TemporaryDirectory()
root=Path(workspace.name)
lock=threading.Lock()

def run(args):
    return subprocess.run(args,check=True,capture_output=True,text=True,timeout=300)

def source(key):
    key=str(uuid.UUID(key))
    p=root/(key+'.mp4')
    if not p.is_file(): raise ValueError('Source not found')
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

@app.get('/media/<key>')
def media(key): return send_from_directory(root,source(key).name)

@app.post('/import')
def ingest():
    key=str(uuid.uuid4())
    dest=root/(key+'.mp4')
    with lock:
        if 'file' in request.files:
            tmp=root/(key+'.upload')
            request.files['file'].save(tmp)
            try: run(['ffmpeg','-y','-i',str(tmp),'-t','300','-map','0:v:0','-an','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',str(dest)])
            finally: tmp.unlink(missing_ok=True)
        else:
            data=request.get_json()
            u=urlparse(data['url'])
            if u.scheme!='https' or u.hostname not in ('youtube.com','www.youtube.com','m.youtube.com','youtu.be') or u.username or u.password:
                raise ValueError('Use a valid HTTPS YouTube URL')
            if data.get('authorized') is not True: raise ValueError('Confirm permission to download and edit')
            # No playlists, cookies or arbitrary downloader arguments.
            run(['yt-dlp','--ignore-config','--no-playlist','--match-filter','duration <= 300','--max-filesize','200M','-f','bv*[ext=mp4]/b[ext=mp4]','-o',str(dest),'--',data['url']])
        cap=cv2.VideoCapture(str(dest))
        fps=cap.get(cv2.CAP_PROP_FPS); count=cap.get(cv2.CAP_PROP_FRAME_COUNT)
        cap.release()
        if not math.isfinite(fps) or fps<=0 or count<=0: raise ValueError('Unable to read video')
        return jsonify(id=key,duration=count/fps)

@app.post('/export')
def export():
    d=request.get_json(); p=source(d['id'])
    start,end=map(float,[d['start'],d['end']])
    crop=list(map(float,d['crop']))
    if len(crop)!=4 or not all(math.isfinite(x) and 0<=x<=45 for x in crop): raise ValueError('Invalid crop')
    if not all(math.isfinite(x) for x in (start,end)) or not 0<=start<end or end-start>60: raise ValueError('Select up to 60 seconds')
    if d['filter'] not in ('neutral','gray','none'): raise ValueError('Unknown filter')
    left,top,right,bottom=crop
    key=str(uuid.uuid4()); raw=root/(key+'.avi'); out=root/(key+'.mp4')
    with lock:
        cap=cv2.VideoCapture(str(p)); fps=cap.get(cv2.CAP_PROP_FPS)
        w=int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); h=int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        writer=None
        try:
            if fps<=0 or end>cap.get(cv2.CAP_PROP_FRAME_COUNT)/fps+.05: raise ValueError('Invalid source range')
            x=int(w*left/100); y=int(h*top/100)
            cw=(int(w*(100-left-right)/100)//2)*2; ch=(int(h*(100-top-bottom)/100)//2)*2
            if cw<16 or ch<16: raise ValueError('Crop too small')
            cap.set(cv2.CAP_PROP_POS_FRAMES,round(start*fps))
            writer=cv2.VideoWriter(str(raw),cv2.VideoWriter_fourcc(*'MJPG'),fps,(cw,ch))
            if not writer.isOpened(): raise ValueError('Cannot initialize encoder')
            frames=0
            for _ in range(round((end-start)*fps)):
                ok,frame=cap.read()
                if not ok: break
                frame=frame[y:y+ch,x:x+cw]
                if d['filter']=='neutral': frame=neutralize(frame)
                elif d['filter']=='gray': frame=cv2.cvtColor(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY),cv2.COLOR_GRAY2BGR)
                writer.write(frame); frames+=1
            if not frames: raise ValueError('No frames exported')
        finally:
            cap.release()
            if writer is not None: writer.release()
        try: run(['ffmpeg','-y','-i',str(raw),'-an','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-movflags','+faststart',str(out)])
        finally: raw.unlink(missing_ok=True)
    return jsonify(id=key,url='/media/'+key)

if __name__=='__main__': app.run(host='127.0.0.1',port=8765,debug=False)
