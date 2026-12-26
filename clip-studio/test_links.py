import json, os, tempfile, unittest
from pathlib import Path
from unittest import mock
import app as studio
import links, publish

C={'url':'http://cloud.test','token':'t'}
TASK={'id':'a'*24,'url':'https://www.youtube.com/watch?v=Fk1YTBFFftM'}

class LinksTest(unittest.TestCase):
    def setUp(self):
        self.dir=Path(tempfile.mkdtemp()); self.sent=[]; self.task=TASK; self.cancelled=False
        patch=mock.patch.object(links.cloud,'request',self.request); patch.start(); self.addCleanup(patch.stop)

    def request(self,c,method,path,body=None,content_type=None):
        self.sent.append((method,path,body if method=='PUT' else json.loads(body)))
        if path.endswith('/claim'): return 200,json.dumps({'import':self.task}).encode()
        if self.cancelled: raise publish.Failed('This link was cancelled.')
        return 200,b'{"ok":true}'

    def test_nothing_waiting(self):
        self.task=None
        self.assertFalse(links.run_once(C,self.fail,self.dir))

    def test_download_is_sent_to_the_phone_and_removed_here(self):
        def download(url,dest,progress):
            self.assertEqual(url,TASK['url']); progress('Downloading YouTube video',40); dest.write_bytes(b'video'); return 'Top 5 & more'
        self.assertTrue(links.run_once(C,download,self.dir))
        self.assertEqual(self.sent[1],('POST','/api/studio/imports/'+TASK['id'],{'phase':'Downloading YouTube video','percent':40}))
        self.assertEqual(self.sent[-1],('PUT','/api/studio/imports/'+TASK['id']+'/video?title=Top%205%20%26%20more',b'video'))
        self.assertEqual(list(self.dir.iterdir()),[])

    def test_a_failed_download_tells_the_phone_why(self):
        def download(url,dest,progress): raise ValueError('Video exceeds five minutes')
        self.assertTrue(links.run_once(C,download,self.dir))
        self.assertEqual(self.sent[-1][2],{'error':'Video exceeds five minutes'})

    def test_a_cancelled_link_stops_the_download(self):
        self.cancelled=True
        def download(url,dest,progress): progress('Downloading YouTube video',1); self.fail('went on after the cancel')
        self.assertTrue(links.run_once(C,download,self.dir))
        self.assertFalse(any(m=='PUT' for m,_,_ in self.sent))

    def test_links_from_the_cloud_are_checked_again(self):
        with self.assertRaisesRegex(ValueError,'YouTube'): studio.download_link('https://example.com/x',self.dir/'x.mp4',lambda *a: None)

    def test_phone_downloads_ask_for_a_small_h264_file(self):
        seen={}
        class FakeYDL:
            def __init__(self,options): seen.update(options)
            def __enter__(self): return self
            def __exit__(self,*a): pass
            def extract_info(self,url,download):
                seen['progress_hooks'][0]({'status':'downloading','total_bytes':200,'downloaded_bytes':50})
                Path(seen['outtmpl']).write_bytes(b'x'); return {'title':'Goals'}
        calls=[]
        with mock.patch('yt_dlp.YoutubeDL',FakeYDL):
            self.assertEqual(studio.download_link(TASK['url'],self.dir/'x.mp4',lambda *a: calls.append(a)),'Goals')
        self.assertEqual(calls,[('Downloading YouTube video',25.0)])
        self.assertEqual(seen['max_filesize'],90*1024*1024)
        import yt_dlp; yt_dlp.YoutubeDL({'quiet':True}).build_format_selector(seen['format'])

    def test_can_be_switched_off(self):
        with mock.patch.dict(os.environ,{'QUIZ_PHONE_LINKS':'off'}): self.assertIsNone(links.start(None,self.dir,self.dir))

if __name__=='__main__': unittest.main()
