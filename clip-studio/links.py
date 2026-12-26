"""Downloads YouTube links that were sent from the online Clip Studio (a phone).

A phone's browser cannot download from YouTube, and neither can the cloud Worker. This
service can, so while it runs it asks the Worker every few seconds whether a link is
waiting, downloads it with the same yt-dlp import the local editor uses, and uploads the
video for the signed-in phone to open. Only outgoing requests: the service stays on loopback.
Set QUIZ_PHONE_LINKS=off to switch it off.
"""
import json, os, threading, time, uuid
from pathlib import Path
from urllib.parse import quote
import publish as cloud

POLL_SECONDS=10
RETRY_SECONDS=60
MAX_UPLOAD=95*1024*1024

class Cancelled(Exception): pass

def send(c, path, data):
    return json.loads(cloud.request(c,'POST',path,json.dumps(data).encode('utf-8'),'application/json')[1])

def run_once(c, download, folder):
    """Handles one waiting link. download(url, dest, progress) saves the video and returns its title.
    Returns False when nothing was waiting."""
    task=send(c,'/api/studio/imports/claim',{}).get('import')
    if not task: return False
    path=f'/api/studio/imports/{task["id"]}'
    dest=Path(folder)/f'link-{uuid.uuid4()}.mp4'
    last=[0.0]
    def progress(phase, percent=None):
        if time.monotonic()-last[0]<2: return
        last[0]=time.monotonic()
        try: send(c,path,{'phase':phase,'percent':percent})
        except cloud.Failed as e:
            # A cancelled link stops the download; a dropped progress update does not matter.
            if 'cancelled' in str(e): raise Cancelled(str(e)) from e
    try:
        title=download(task['url'],dest,progress)
        if dest.stat().st_size>MAX_UPLOAD: raise ValueError('The video is over 95 MB, too large to send to the phone.')
        last[0]=0.0
        progress('Sending the video to your phone')
        cloud.request(c,'PUT',f'{path}/video?title={quote(title[:200])}',dest.read_bytes(),'video/mp4')
    except Exception as e:
        try: send(c,path,{'error':str(e)[-450:] or 'The download failed.'})
        except cloud.Failed: pass  # cancelled, or the cloud is unreachable: the link is handed out again later
    finally: dest.unlink(missing_ok=True)
    return True

def loop(download, folder, packs_dir, stop=None):
    stop=stop or threading.Event()
    said=None
    while not stop.is_set():
        wait=POLL_SECONDS
        try:
            if run_once(cloud.config(packs_dir),download,folder): wait=0
            said=None
        except cloud.NotConfigured: wait=RETRY_SECONDS
        except Exception as e:
            wait=RETRY_SECONDS
            if str(e)!=said: print(f'YouTube links from the phone: {e}',flush=True); said=str(e)
        stop.wait(wait)

def start(download, folder, packs_dir):
    if os.environ.get('QUIZ_PHONE_LINKS','').lower() in ('off','0','no','false'): return None
    t=threading.Thread(target=loop,args=(download,folder,packs_dir),name='phone-links',daemon=True)
    t.start()
    return t
