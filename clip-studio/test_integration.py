import io, shutil, subprocess, tempfile, unittest, json, uuid
from pathlib import Path
from app import app, source

@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'FFmpeg required')
class IntegrationTest(unittest.TestCase):
    def test_local_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            video=Path(tmp)/'fixture.mp4'
            subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i','testsrc2=size=320x240:rate=25','-t','4','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True)
            with app.test_client() as client:
                self.assertEqual(client.get('/health').status_code,200)
                self.assertIn(b'Quiz Arena',client.get('/quiz/').data)
                job=str(uuid.uuid4())
                result=client.post('/import?job='+job,data={'file':(io.BytesIO(video.read_bytes()),'fixture.mp4')})
                self.assertEqual(result.status_code,200,result.get_json())
                key=result.get_json()['id']
                self.assertEqual(client.get('/progress/'+job).get_json()['percent'],100)
                for kind in ('cut','dissolve','dip-black','wipe-left'):
                    job=str(uuid.uuid4())
                    response=client.post('/export?job='+job,json={'id':key,'segments':[{'start':0,'end':1.2},{'start':2,'end':3.2,'transition':{'kind':kind,'duration':0 if kind=='cut' else .4}}],'crop':[5,5,5,5],'filter':'neutral'})
                    self.assertEqual(response.status_code,200,response.get_json())
                    self.assertEqual(client.get('/progress/'+job).get_json()['phase'],'Export ready')
                    out=source(response.get_json()['id'])
                    probe=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(out)]))
                    self.assertEqual(len(probe['streams']),1)
                    self.assertEqual(probe['streams'][0]['codec_name'],'h264')
                    self.assertEqual(probe['streams'][0]['width'],288)
                    self.assertEqual(probe['streams'][0]['height'],216)
                    self.assertAlmostEqual(float(probe['format']['duration']),2.4 if kind=='cut' else 2.0,delta=.08)
                # Separate exports use the same API, without modifying the source.
                ids=set()
                for ranges,expected in [([{'start':0,'end':1.2}],1.2),([{'start':2,'end':3.2}],1.2),([{'start':0,'end':1.2},{'start':2,'end':3.2}],2.4)]:
                    response=client.post('/export',json={'id':key,'segments':ranges,'crop':[0,0,0,0],'filter':'none'})
                    self.assertEqual(response.status_code,200,response.get_json())
                    ident=response.get_json()['id']
                    self.assertNotIn(ident,ids)
                    ids.add(ident)
                    output=source(ident)
                    actual=float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',str(output)]))
                    self.assertAlmostEqual(actual,expected,delta=.08)
                self.assertTrue(source(key).exists())
                self.assertTrue(all(source(i).exists() for i in ids))
                invalid=client.post('/export',json={'id':key,'segments':[{'start':0,'end':99}],'crop':[0,0,0,0],'filter':'none'})
                self.assertEqual(invalid.status_code,400)

if __name__=='__main__': unittest.main()
