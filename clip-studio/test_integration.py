import io, shutil, subprocess, tempfile, unittest, json, uuid, zipfile
from pathlib import Path
import unittest.mock
import cv2
import numpy as np
from app import app, source, encoder

@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'FFmpeg required')
class IntegrationTest(unittest.TestCase):
    def test_detect_live_nvenc(self):
        # Use the same dimensions as a real editor fixture. Some drivers reject 128x128.
        probe = subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                                'color=size=320x240:rate=25', '-frames:v', '2',
                                '-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr',
                                '-cq', '23', '-b:v', '0', '-f', 'null', '-'], capture_output=True)
        expected = 'h264_nvenc' if probe.returncode == 0 else 'libx264'
        self.assertEqual(encoder()[0], expected)

    def test_local_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            video=Path(tmp)/'fixture.mp4'
            subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i','testsrc2=size=320x240:rate=25','-t','4','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True)
            with app.test_client() as client:
                self.assertEqual(client.get('/health').status_code,200)
                with client.get('/quiz/') as quiz:
                    self.assertIn(b'Quiz Arena',quiz.data)
                job=str(uuid.uuid4())
                result=client.post('/import?job='+job,data={'file':(io.BytesIO(video.read_bytes()),'Best Goals_2026.MP4')})
                self.assertEqual(result.status_code,200,result.get_json())
                key=result.get_json()['id']
                self.assertEqual(result.get_json()['prefix'],'best-goals-2026')
                self.assertAlmostEqual(result.get_json()['fps'],25)
                self.assertEqual(result.get_json()['frames'],100)
                self.assertEqual((result.json['width'],result.json['height']),(320,240))
                with client.get('/filmstrip/'+key) as strip:
                    self.assertEqual(strip.status_code,200)
                    self.assertEqual(strip.mimetype,'image/jpeg')
                    self.assertTrue(strip.cache_control.immutable)
                    self.assertTrue(strip.cache_control.private)
                    sheet=cv2.imdecode(np.frombuffer(strip.data,np.uint8),cv2.IMREAD_COLOR)
                    self.assertEqual(sheet.shape,(72,2048,3))
                    cap=cv2.VideoCapture(str(source(key)))
                    try:
                        for i in range(16):
                            cap.set(cv2.CAP_PROP_POS_FRAMES,(2*i+1)*100//32)
                            ok,frame=cap.read()
                            self.assertTrue(ok)
                            tile=sheet[:,i*128:(i+1)*128]
                            self.assertLess(tile[:,:12].mean(),3)
                            self.assertLess(tile[:,-12:].mean(),3)
                            expected=cv2.resize(frame,(96,72),interpolation=cv2.INTER_AREA)
                            self.assertLess(cv2.absdiff(expected,tile[:,16:112]).mean(),12)
                    finally:
                        cap.release()
                    with unittest.mock.patch('app.build_filmstrip',side_effect=AssertionError('must reuse filmstrip')):
                        with client.get('/filmstrip/'+key) as again:
                            self.assertEqual(again.data,strip.data)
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
                payload={'id':key,'segments':[{'start':0,'end':1.2}],'crop':[0,0,0,0],'filter':'none'}
                reduced=client.post('/export',json={**payload,'resolution':144})
                self.assertEqual(reduced.status_code,200,reduced.json)
                self.assertFalse(reduced.json['cached'])
                self.assertEqual((reduced.json['width'],reduced.json['height']),(192,144))
                stream=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(source(reduced.json['id']))]))['streams'][0]
                self.assertEqual((stream['width'],stream['height']),(192,144))
                upscaled=client.post('/export',json={**payload,'crop':[0,5,0,5],'resolution':240})
                self.assertEqual(upscaled.status_code,400)
                with unittest.mock.patch('app.encode_frames',side_effect=AssertionError('cache hit must not encode')):
                    self.assertEqual(client.post('/export',json={**payload,'resolution':144}).json['id'],reduced.json['id'])
                    cached=client.post('/export',json={**payload,'resolution':'original'})
                    self.assertEqual(cached.status_code,200,cached.get_json())
                    self.assertTrue(cached.get_json()['cached'])
                    self.assertIn(cached.get_json()['id'],ids)
                changed=client.post('/export',json={**payload,'filter':'gray'})
                self.assertFalse(changed.get_json()['cached'])
                self.assertNotIn(changed.get_json()['id'],ids)
                entries=[{'id':i,'prefix':'Best Goals','index':n+1} for n,i in enumerate(sorted(ids))]
                dl=client.get('/download/'+entries[0]['id']+'?prefix=Best+Goals&index=1')
                self.assertIn('best-goals -- 01.mp4',dl.headers['Content-Disposition'])
                dl.close()
                dl=client.get('/download/'+entries[0]['id']+'?prefix=Best+Goals&index=1&part=answer+2')
                self.assertIn('best-goals -- 01 answer 2.mp4',dl.headers['Content-Disposition']); dl.close()
                self.assertEqual(client.get('/download/'+entries[0]['id']+'?prefix=x&index=1&part=../x').status_code,400)
                archive=client.post('/archive',json={'prefix':'Best Goals','index':1,'items':entries})
                self.assertEqual(archive.status_code,200)
                self.assertIn('best-goals -- 01.zip',archive.headers['Content-Disposition'])
                with zipfile.ZipFile(io.BytesIO(archive.data)) as z:
                    self.assertEqual(z.namelist(),['best-goals -- 01.mp4','best-goals -- 02.mp4','best-goals -- 03.mp4'])
                    for entry,name in zip(entries,z.namelist()): self.assertEqual(z.read(name),source(entry['id']).read_bytes())
                archive.close()
                self.assertFalse(list(source(key).parent.glob('*.zip')))
                invalid=client.post('/export',json={'id':key,'segments':[{'start':0,'end':99}],'crop':[0,0,0,0],'filter':'none'})
                self.assertEqual(invalid.status_code,400)

if __name__=='__main__': unittest.main()
