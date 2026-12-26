import hashlib, json, os, shutil, tempfile, threading, unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
import app as studio
import publish

SAMPLE=studio.QUIZ_DIR/'packs'/'sample-classics'
TOKEN='test-token'

class FakeCloud(BaseHTTPRequestHandler):
    clips={}; packs={}; log=[]
    def log_message(self,*a): pass
    def reply(self,code,data=None):
        body=json.dumps(data).encode() if data is not None else b''
        self.send_response(code); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(body))); self.end_headers()
        if self.command!='HEAD': self.wfile.write(body)
    def handle_any(self):
        FakeCloud.log.append((self.command,self.path))
        if self.headers.get('User-Agent','').startswith('Python-urllib'):
            # Like Cloudflare's browser integrity check: plain text, not the Worker's JSON.
            body=b'error code: 1010'; self.send_response(403); self.send_header('Content-Length',str(len(body))); self.end_headers()
            if self.command!='HEAD': self.wfile.write(body)
            return
        if self.headers.get('Authorization')!='Bearer '+TOKEN: return self.reply(401,{'error':'Unauthorized'})
        body=self.rfile.read(int(self.headers.get('Content-Length') or 0))
        if self.path.startswith('/api/studio/clips/'):
            key=self.path[len('/api/studio/'):]
            if self.command=='HEAD': return self.reply(200 if key in FakeCloud.clips else 404)
            if hashlib.sha256(body).hexdigest()!=key.split('/')[1].split('.')[0]: return self.reply(400,{'error':'sha mismatch'})
            FakeCloud.clips[key]=body; return self.reply(200,{'key':key})
        if self.path.endswith('/stats') and self.command=='GET':
            pid=self.path.split('/')[4]
            if pid not in FakeCloud.packs: return self.reply(404,{'error':'This pack is not published.'})
            return self.reply(200,{'episodes':{e['id']:{'version':1,'questions':{'scorer':{'answered':10,'correct':2}}} for e in FakeCloud.packs[pid]['episodes']}})
        if self.path.startswith('/api/studio/packs/'):
            pack=json.loads(body)
            for ep in pack['episodes']:
                for k in ('redacted','original'):
                    if ep['media'][k] not in FakeCloud.clips: return self.reply(400,{'error':f'{ep["id"]}: {ep["media"][k]} has not been uploaded'})
            FakeCloud.packs[pack['id']]=pack
            return self.reply(200,{'pack':pack['id'],'episodes':[{'id':e['id'],'version':1,'changed':True} for e in pack['episodes']],'publishedAt':'2026-12-20T00:00:00Z'})
        self.reply(404,{'error':'Not found'})
    do_HEAD=do_PUT=do_GET=handle_any

class PublishTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server=ThreadingHTTPServer(('127.0.0.1',0),FakeCloud)
        threading.Thread(target=cls.server.serve_forever,daemon=True).start()
        cls.url=f'http://127.0.0.1:{cls.server.server_port}'
    @classmethod
    def tearDownClass(cls): cls.server.shutdown()

    def setUp(self):
        FakeCloud.clips={}; FakeCloud.packs={}; FakeCloud.log=[]
        self.dir=Path(tempfile.mkdtemp())
        shutil.copytree(SAMPLE,self.dir/'sample-classics')
        self.env=mock.patch.dict(os.environ,{'QUIZ_PACKS_DIR':str(self.dir),'QUIZ_CLOUD_URL':self.url,'QUIZ_CLOUD_TOKEN':TOKEN})
        self.env.start(); self.client=studio.app.test_client()
    def tearDown(self): self.env.stop(); shutil.rmtree(self.dir)

    def test_publish_uploads_clips_then_pack_and_reuses_them(self):
        status=self.client.get('/quiz/studio/cloud').get_json()
        self.assertTrue(status['configured']); self.assertNotIn('token',json.dumps(status))
        r=self.client.post('/quiz/studio/packs/sample-classics/publish')
        self.assertEqual(r.status_code,200,r.get_data(as_text=True))
        data=r.get_json()
        local=json.loads((self.dir/'sample-classics'/'pack.json').read_text())
        clips=sum(1 for ep in local['episodes'] for k in ('redacted','original','poster','glimpse') if ep['media'].get(k))
        self.assertEqual(data['uploaded']+data['reused'],clips)
        self.assertEqual(data['url'],self.url+'/quiz/')
        # The pack goes last, with clip keys in place of local paths; the local pack is unchanged.
        self.assertEqual(FakeCloud.log[-1][0],'PUT'); self.assertTrue(FakeCloud.log[-1][1].endswith('/packs/sample-classics'))
        sent=FakeCloud.packs['sample-classics']
        self.assertTrue(all(ep['media']['redacted'].startswith('clips/') for ep in sent['episodes']))
        self.assertTrue(local['episodes'][0]['media']['redacted'].startswith('media/'))
        studio_json=json.loads((self.dir/'sample-classics'/'studio.json').read_text())
        self.assertEqual(studio_json['published']['url'],self.url+'/quiz/')
        self.assertEqual(studio_json['published']['saved'],{})
        # The save of each clip that went up is recorded, so a later save shows as not uploaded.
        first=local['episodes'][0]['id']; studio_json['episodes']={first:{'savedAt':'2026-12-26T10:00:00Z'}}
        (self.dir/'sample-classics'/'studio.json').write_text(json.dumps(studio_json))
        again=self.client.post('/quiz/studio/packs/sample-classics/publish').get_json()
        self.assertEqual(again['uploaded'],0)
        saved=json.loads((self.dir/'sample-classics'/'studio.json').read_text())['published']['saved']
        self.assertEqual(saved,{first:'2026-12-26T10:00:00Z'})
        self.assertFalse([1 for m,p in FakeCloud.log[len(FakeCloud.log)-clips-1:] if m=='PUT' and '/clips/' in p])

    def test_missing_config_and_bad_token_give_plain_errors(self):
        with mock.patch.dict(os.environ,{'QUIZ_CLOUD_URL':'','QUIZ_CLOUD_TOKEN':''}):
            r=self.client.post('/quiz/studio/packs/sample-classics/publish')
            self.assertEqual(r.status_code,503); self.assertIn('QUIZ_CLOUD_URL',r.get_json()['error'])
            (self.dir/'cloud.local.json').write_text(json.dumps({'url':self.url,'token':TOKEN}))
            self.assertTrue(self.client.get('/quiz/studio/cloud').get_json()['configured'])
        with mock.patch.dict(os.environ,{'QUIZ_CLOUD_TOKEN':'wrong'}):
            r=self.client.post('/quiz/studio/packs/sample-classics/publish')
            self.assertEqual(r.status_code,502); self.assertIn('token',r.get_json()['error'])
        with mock.patch.dict(os.environ,{'QUIZ_CLOUD_URL':'http://example.com'}):
            self.assertIn('https',self.client.post('/quiz/studio/packs/sample-classics/publish').get_json()['error'])

    def test_names_itself_so_cloudflare_lets_it_through(self):
        # With Python's default User-Agent the fake edge answers 403 'error code: 1010', as Cloudflare does.
        with mock.patch.object(publish,'USER_AGENT','Python-urllib/3.12'):
            r=self.client.post('/quiz/studio/packs/sample-classics/publish')
        self.assertEqual(r.status_code,502)
        self.assertIn('Cloudflare blocked',r.get_json()['error'])
        self.assertEqual(self.client.post('/quiz/studio/packs/sample-classics/publish').status_code,200)

    def test_stats_come_from_the_cloud(self):
        r=self.client.get('/quiz/studio/packs/sample-classics/stats')
        self.assertEqual(r.status_code,502); self.assertIn('not published',r.get_json()['error'])
        self.client.post('/quiz/studio/packs/sample-classics/publish')
        d=self.client.get('/quiz/studio/packs/sample-classics/stats').get_json()
        self.assertEqual(d['episodes']['bergkamp-1998']['questions']['scorer'],{'answered':10,'correct':2})

    def test_unknown_pack(self):
        self.assertEqual(self.client.post('/quiz/studio/packs/nope/publish').status_code,404)
        self.assertIn(self.client.post('/quiz/studio/packs/..%2Fx/publish').status_code,(404,405))

if __name__=='__main__': unittest.main()
