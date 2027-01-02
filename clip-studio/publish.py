"""Publishes a local quiz pack to the Football Quiz cloud (the Worker in cloud/).

Clips are content-addressed: each file is stored once as clips/<sha256>.<ext>, so a
republish uploads only clips that changed. The pack is sent last, after every clip it
names is in the bucket, so players never see an episode whose video is missing.
"""
import hashlib, json, os, urllib.request, urllib.error
from pathlib import Path
from urllib.parse import urlparse

MEDIA_TYPES={'.mp4':'video/mp4','.webm':'video/webm','.jpg':'image/jpeg','.png':'image/png','.webp':'image/webp'}
MAX_CLIP=80*1024*1024
# Cloudflare's edge answers 403 (error 1010) to Python's default User-Agent, so name the tool.
USER_AGENT='ClipStudio/0.13 (local football quiz authoring tool)'

class NotConfigured(Exception): pass
class Failed(Exception): pass

def config(packs_dir):
    """The cloud address and token come from the environment or from cloud.local.json in the packs folder."""
    url=os.environ.get('QUIZ_CLOUD_URL'); token=os.environ.get('QUIZ_CLOUD_TOKEN'); origin='environment'
    if not (url and token):
        try:
            saved=json.loads((Path(packs_dir)/'cloud.local.json').read_text(encoding='utf-8'))
            url=url or saved.get('url'); token=token or saved.get('token'); origin=str(Path(packs_dir)/'cloud.local.json')
        except (FileNotFoundError,ValueError): pass
    if not url or not token:
        raise NotConfigured('Publishing needs the cloud address and studio token. Set QUIZ_CLOUD_URL and QUIZ_CLOUD_TOKEN, '
                            f'or save {{"url": ..., "token": ...}} in {Path(packs_dir)/"cloud.local.json"}, then restart the service.')
    parsed=urlparse(url)
    if parsed.scheme!='https' and parsed.hostname not in ('127.0.0.1','localhost'):
        raise NotConfigured('The cloud address must start with https://. Correct QUIZ_CLOUD_URL or the url in cloud.local.json, then restart the service.')
    return {'url':url.rstrip('/'),'token':token,'origin':origin}

def status(packs_dir):
    try: c=config(packs_dir); return {'configured':True,'url':c['url'],'origin':c['origin']}
    except NotConfigured as e: return {'configured':False,'error':str(e)}

def request(c, method, path, body=None, content_type=None):
    req=urllib.request.Request(c['url']+path,data=body,method=method,headers={'Authorization':'Bearer '+c['token'],'User-Agent':USER_AGENT})
    if content_type: req.add_header('Content-Type',content_type)
    try:
        with urllib.request.urlopen(req,timeout=300) as r: return r.status, r.read()
    except urllib.error.HTTPError as e:
        data=e.read()
        if method=='HEAD' and e.code==404: return 404,data
        try: message=json.loads(data).get('error')
        except ValueError: message=None
        if e.code==401: raise Failed('The cloud refused the studio token. Put the current token in QUIZ_CLOUD_TOKEN or quiz-packs/cloud.local.json, then restart the service.')
        if e.code==403 and not message:
            text=data[:120].decode('utf-8','replace').strip()
            raise Failed(f'Cloudflare blocked {method} {path} before it reached the quiz server (403{": " + text if text else ""}). Wait a few minutes and upload again; if it stays blocked, switch off any VPN.')
        raise Failed(message or f'The cloud answered {e.code} for {method} {path}. Upload again in a minute.')
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise Failed(f'Could not reach {c["url"]}: {getattr(e,"reason",e)}. Check the internet connection, then upload again.')

def clip_key(path):
    ext=path.suffix.lower()
    if ext not in MEDIA_TYPES: raise Failed(f'{path.name}: unsupported media type')
    if path.stat().st_size>MAX_CLIP: raise Failed(f'{path.name} is over 80 MB. Choose a lower export resolution in Export or trim the clip, then upload again.')
    h=hashlib.sha256()
    with open(path,'rb') as f:
        for chunk in iter(lambda: f.read(1<<20), b''): h.update(chunk)
    return f'clips/{h.hexdigest()}{ext}'

def stats(packs_dir, pack_id):
    """How often players got each question of the published pack right, for difficulty calibration."""
    c=config(packs_dir)
    _,body=request(c,'GET',f'/api/studio/packs/{pack_id}/stats')
    return json.loads(body)

def publish(folder, report=lambda phase, percent=None: None, packs_dir=None):
    """Uploads missing clips, then the pack. Returns the cloud's per-episode result."""
    folder=Path(folder)
    c=config(packs_dir or folder.parent)
    try: pack=json.loads((folder/'pack.json').read_text(encoding='utf-8'))
    except FileNotFoundError: raise Failed('This pack is not saved on this computer. Save a clip into it first.')
    files=[]
    for ep in pack.get('episodes',[]):
        for which in ('redacted','original','poster','glimpse'):
            rel=(ep.get('media') or {}).get(which)
            if not rel: continue
            path=(folder/rel).resolve()
            if folder.resolve() not in path.parents or not path.is_file(): raise Failed(f'{ep.get("id")}: {which} clip {rel} is missing from the pack folder. Open this clip in Clip Studio and save it again.')
            files.append((ep,which,path))
    uploaded=skipped=0
    for i,(ep,which,path) in enumerate(files):
        report(f'Checking clip {i+1} of {len(files)}', round(80*i/max(1,len(files))))
        key=clip_key(path)
        if request(c,'HEAD','/api/studio/'+key)[0]==404:
            report(f'Uploading clip {i+1} of {len(files)}', round(80*i/max(1,len(files))))
            request(c,'PUT','/api/studio/'+key,path.read_bytes(),MEDIA_TYPES[path.suffix.lower()]); uploaded+=1
        else: skipped+=1
        ep['media'][which]=key
    report('Publishing pack',90)
    _,body=request(c,'PUT',f'/api/studio/packs/{pack["id"]}',json.dumps(pack).encode('utf-8'),'application/json')
    result=json.loads(body)
    report('Published',100)
    return {**result,'url':c['url']+'/quiz/','uploaded':uploaded,'reused':skipped}
