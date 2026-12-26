import json, os, tempfile, unittest
from pathlib import Path
import unittest.mock
from app import app, QUIZ_DIR, QUIZ_VERSION

class QuizRoutesTest(unittest.TestCase):
    def setUp(self):
        self.client=app.test_client()

    def test_shell_and_version_are_never_cached(self):
        for path in ('/quiz/','/quiz/version.json','/quiz/quiz-worker.js'):
            with self.client.get(path) as r:
                self.assertEqual(r.status_code,200)
                self.assertTrue(r.cache_control.no_store,path)
        self.assertEqual(self.client.get('/quiz/version.json').get_json(),{'ui':QUIZ_VERSION})
        self.assertEqual(self.client.get('/health').get_json()['quiz'],QUIZ_VERSION)

    def test_versions_agree(self):
        package=json.loads((QUIZ_DIR/'package.json').read_text())
        self.assertEqual(package['version'],QUIZ_VERSION)
        lock=json.loads((QUIZ_DIR/'package-lock.json').read_text())
        self.assertEqual(lock['version'],QUIZ_VERSION)
        self.assertEqual(lock['packages']['']['version'],QUIZ_VERSION)
        for name,line in (('src/version.ts',f"export const QUIZ_VERSION = '{QUIZ_VERSION}';"),('app/version.js',f"export const QUIZ_VERSION = '{QUIZ_VERSION}';"),('quiz-worker.js',f"const VERSION = '{QUIZ_VERSION}';")):
            self.assertIn(line,(QUIZ_DIR/name).read_text(),name)

    def test_assets_are_allowlisted(self):
        for path in ('/quiz/app/main.js','/quiz/app/version.js','/quiz/quiz.css','/quiz/quiz.webmanifest','/quiz/quiz-worker.js'):
            with self.client.get(path) as r: self.assertEqual(r.status_code,200,path)
        for path in ('/quiz/src/main.ts','/quiz/package.json','/quiz/../clip-studio/app.py','/quiz/node_modules/ajv/package.json'):
            with self.client.get(path) as r: self.assertEqual(r.status_code,404,path)

    def test_lists_and_serves_the_sample_pack(self):
        with unittest.mock.patch.dict(os.environ,{'QUIZ_PACKS_DIR':'/nonexistent'}):
            packs=self.client.get('/quiz/packs.json').get_json()['packs']
            sample=next(p for p in packs if p['id']=='sample-classics')
            self.assertEqual((sample['episodes'],sample['origin'],sample['base']),(5,'sample','/quiz/packs/sample-classics/'))
            with self.client.get('/quiz/packs/sample-classics/pack.json') as r:
                self.assertEqual(r.get_json()['id'],'sample-classics')
                self.assertTrue(r.cache_control.no_store)
            with self.client.get('/quiz/packs/sample-classics/media/ep1-redacted.mp4',headers={'Range':'bytes=0-99'}) as r:
                self.assertEqual(r.status_code,206)
                self.assertEqual(len(r.data),100)
            for path in ('/quiz/packs/missing/pack.json','/quiz/packs/sample-classics/../../app.py','/quiz/packs/sample-classics/notes.txt'):
                with self.client.get(path) as r: self.assertEqual(r.status_code,404,path)

    def test_local_packs_override_and_list_first(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)/'my-pack'; d.mkdir()
            (d/'pack.json').write_text(json.dumps({'title':'Mine','episodes':[{'questions':[1,2]}]}))
            (Path(tmp)/'Not A Pack').mkdir()
            with unittest.mock.patch.dict(os.environ,{'QUIZ_PACKS_DIR':tmp}):
                packs=self.client.get('/quiz/packs.json').get_json()['packs']
                self.assertEqual(packs[0],{'id':'my-pack','title':'Mine','description':'','episodes':1,'questions':2,'origin':'local','base':'/quiz/packs/my-pack/'})
                self.assertEqual(len([p for p in packs if p['origin']=='local']),1)

if __name__=='__main__': unittest.main()

import io, shutil, subprocess, uuid
import cv2, numpy as np

def sample_episode(ep_id='goal-one'):
    sample=json.loads((QUIZ_DIR/'packs'/'sample-classics'/'pack.json').read_text())
    ep=dict(sample['episodes'][0]); ep['id']=ep_id
    return ep

@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'FFmpeg required')
class StudioSaveTest(unittest.TestCase):
    def test_save_renders_both_clips_masks_and_updates_the_pack(self):
        client=app.test_client()
        with tempfile.TemporaryDirectory() as tmp:
            video=Path(tmp)/'fixture.mp4'
            # White frame with a black 'caption' in the masked quarter; the mask fills its area with the mean grey.
            subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i','color=c=white:size=320x240:rate=25','-vf','drawbox=x=160:y=120:w=40:h=30:color=black:t=fill','-t','6','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True)
            key=client.post('/import',data={'file':(io.BytesIO(video.read_bytes()),'Match.mp4')}).get_json()['id']
            packs=Path(tmp)/'packs'
            body={'pack':{'id':'my-pack','title':'My pack'},'episode':sample_episode(),'sourceTitle':'Match',
                  'render':{'id':key,'start':2,'end':4,'crop':[0,0,0,0],'filter':'none','resolution':'original'},
                  'masks':[{'x':50,'y':50,'w':25,'h':25,'start':2,'end':4,'questionId':'scorer'}],'originalPadding':1}
            with unittest.mock.patch.dict(os.environ,{'QUIZ_PACKS_DIR':str(packs)}):
                r=client.post('/quiz/studio/episodes?job='+str(uuid.uuid4()),json=body)
                self.assertEqual(r.status_code,200,r.get_json())
                self.assertEqual(r.get_json()['episodes'],1)
                folder=packs/'my-pack'
                pack=json.loads((folder/'pack.json').read_text())
                self.assertEqual(pack['title'],'My pack')
                self.assertEqual(pack['episodes'][0]['media'],{'redacted':'media/goal-one-redacted.mp4','original':'media/goal-one-original.mp4','glimpse':'media/goal-one-glimpse.mp4'})
                studio=json.loads((folder/'studio.json').read_text())['episodes']['goal-one']
                self.assertEqual((studio['start'],studio['end'],studio['masks'][0]['questionId']),(2,4,'scorer'))
                def frames(name):
                    cap=cv2.VideoCapture(str(folder/'media'/name)); n=int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); ok,frame=cap.read(); cap.release()
                    return n,frame
                n,redacted=frames('goal-one-redacted.mp4')
                self.assertEqual(n,50)
                self.assertTrue(150<redacted[130,170].mean()<230)  # the black caption is gone under the mask
                self.assertTrue(150<redacted[170,230].mean()<230)  # the whole mask area is one flat grey
                self.assertGreater(redacted[200,40].mean(),240)     # outside the mask stays white
                n,original=frames('goal-one-original.mp4')
                self.assertEqual(n,100)                          # two seconds plus one second either side
                self.assertLess(original[130,170].mean(),20)       # the original is never masked
                n,glimpse=frames('goal-one-glimpse.mp4')
                self.assertEqual(n,25)                           # the last second of the event
                self.assertLess(glimpse[130,170].mean(),20)        # unredacted, like the original
                # The pack is listed and plays from the player routes.
                listed=client.get('/quiz/packs.json').get_json()['packs']
                self.assertIn('my-pack',[p['id'] for p in listed])
                self.assertEqual(client.get('/quiz/packs/my-pack/media/goal-one-original.mp4').status_code,200)
                self.assertEqual(client.get('/quiz/studio/packs').get_json()['packs'],[{'id':'my-pack','title':'My pack','episodes':1}])
                # Saving again replaces the episode in place; a second one is appended.
                self.assertEqual(client.post('/quiz/studio/episodes',json=body).get_json()['episodes'],1)
                body2={**body,'episode':sample_episode('goal-two'),'masks':[]}
                self.assertEqual(client.post('/quiz/studio/episodes',json=body2).get_json()['episodes'],2)
                self.assertEqual(client.get('/quiz/studio/packs/my-pack').get_json()['pack']['episodes'][1]['id'],'goal-two')

    def test_answer_video_from_another_range_keeps_the_hint_on_the_clip(self):
        client=app.test_client()
        with tempfile.TemporaryDirectory() as tmp:
            video=Path(tmp)/'fixture.mp4'
            # White until 4 s, then black: the clip is white, the answer range is black.
            subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i','color=c=white:size=320x240:rate=25','-vf',"drawbox=color=black:t=fill:enable='gte(t,4)'",'-t','6','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True)
            key=client.post('/import',data={'file':(io.BytesIO(video.read_bytes()),'Match.mp4')}).get_json()['id']
            packs=Path(tmp)/'packs'
            body={'pack':{'id':'my-pack','title':'My pack'},'episode':sample_episode(),'sourceTitle':'Match','answer':{'start':4.4,'end':6},
                  'render':{'id':key,'start':1,'end':3,'crop':[0,0,0,0],'filter':'none','resolution':'original'}}
            with unittest.mock.patch.dict(os.environ,{'QUIZ_PACKS_DIR':str(packs)}):
                for bad in ({'start':3,'end':3},{'start':-1,'end':2},{'start':0,'end':61},{'start':1},'x'):
                    self.assertEqual(client.post('/quiz/studio/episodes',json={**body,'answer':bad,'check':True}).status_code,400,bad)
                r=client.post('/quiz/studio/episodes',json=body)
                self.assertEqual(r.status_code,200,r.get_json())
                def frames(which):
                    cap=cv2.VideoCapture(str(packs/'my-pack'/'media'/f'goal-one-{which}.mp4')); n=int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); ok,frame=cap.read(); cap.release()
                    return n,frame.mean()
                n,mean=frames('original'); self.assertEqual(n,40); self.assertLess(mean,20)
                n,mean=frames('redacted'); self.assertEqual(n,50); self.assertGreater(mean,240)
                n,mean=frames('glimpse'); self.assertEqual(n,25); self.assertGreater(mean,240)
                studio=lambda: client.get('/quiz/studio/packs/my-pack').get_json()['studio']['episodes']['goal-one']
                self.assertEqual(studio()['answer'],{'start':4.4,'end':6})
                # A range outside the video is refused and leaves the saved episode alone.
                self.assertEqual(client.post('/quiz/studio/episodes',json={**body,'answer':{'start':5,'end':9}}).status_code,400)
                self.assertEqual(studio()['answer'],{'start':4.4,'end':6})
                # Going back to the clip with its padding forgets the range.
                self.assertEqual(client.post('/quiz/studio/episodes',json={k:v for k,v in body.items() if k!='answer'}).status_code,200)
                self.assertNotIn('answer',studio())
                self.assertEqual(frames('original')[0],125)

    def test_answer_video_from_another_file_is_shown_whole(self):
        client=app.test_client()
        with tempfile.TemporaryDirectory() as tmp:
            def load(name,color,size):
                video=Path(tmp)/name
                subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i',f'color=c={color}:size={size}:rate=25','-t','4','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True)
                return client.post('/import',data={'file':(io.BytesIO(video.read_bytes()),name)}).get_json()['id']
            match,replay=load('Match.mp4','white','640x480'),load('Replay.mp4','black','320x180')
            packs=Path(tmp)/'packs'
            body={'pack':{'id':'my-pack','title':'My pack'},'episode':sample_episode(),'sourceTitle':'Match','answer':{'start':0,'end':3.6,'file':'Replay','source':replay},
                  'render':{'id':match,'start':1,'end':3,'crop':[10,0,10,0],'filter':'none','resolution':240}}
            with unittest.mock.patch.dict(os.environ,{'QUIZ_PACKS_DIR':str(packs)}):
                self.assertEqual(client.post('/quiz/studio/episodes',json={**body,'answer':{**body['answer'],'source':None}}).status_code,400)
                r=client.post('/quiz/studio/episodes',json=body)
                self.assertEqual(r.status_code,200,r.get_json())
                def look(which):
                    cap=cv2.VideoCapture(str(packs/'my-pack'/'media'/f'goal-one-{which}.mp4')); n=int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); ok,frame=cap.read(); cap.release()
                    return n,frame.shape[:2],frame.mean()>128
                # The crop and a larger resolution belong to the question clip; the hint still shows the clip.
                self.assertEqual(look('original'),(90,(180,320),False))
                self.assertEqual(look('redacted')[::2],(50,True))
                self.assertEqual(look('glimpse')[::2],(25,True))
                saved=client.get('/quiz/studio/packs/my-pack').get_json()['studio']['episodes']['goal-one']
                self.assertEqual(saved['answer'],{'start':0,'end':3.6,'file':'Replay'})

    def test_invalid_episode_is_rejected_before_rendering(self):
        client=app.test_client()
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.dict(os.environ,{'QUIZ_PACKS_DIR':tmp}):
            ep=sample_episode(); ep['questions'][0]['options'][1]['correct']=True
            r=client.post('/quiz/studio/episodes',json={'pack':{'id':'p','title':'P'},'episode':ep,'render':{'id':str(uuid.uuid4()),'start':0,'end':1,'crop':[0,0,0,0]}})
            self.assertEqual(r.status_code,400)
            self.assertIn('not valid yet',r.get_json()['error'])
            self.assertFalse((Path(tmp)/'p').exists())
            bad=client.post('/quiz/studio/episodes',json={'pack':{'id':'../x'},'episode':sample_episode(),'render':{}})
            self.assertEqual(bad.status_code,400)
