import json, shutil, subprocess, tempfile, unittest, io
from pathlib import Path
import cv2
from unittest.mock import patch
import numpy as np
from app import app, source
import night

GRASS=(40,140,40)  # BGR, luma ~98

class NightPitchTests(unittest.TestCase):
    def test_grass_dark_and_white_light(self):
        frame=np.zeros((72,128,3),np.uint8); frame[:]=GRASS; frame[30:50,60:70]=250
        look=night.NightPitch(128,72)
        out=look.render(look.prepare(frame,0))
        self.assertLess(out[5,5,1],45)
        self.assertGreater(out[40,65,1],180)
        self.assertGreater(int(out[5,5,0]),int(out[5,5,1]))  # cool tint

    def test_pivot_follows_grass_and_resets_on_seek(self):
        frame=np.zeros((72,128,3),np.uint8); frame[:]=(30,110,30)
        look=night.NightPitch(128,72)
        look.prepare(frame,0)
        first=look.pivot
        self.assertAlmostEqual(first,night.pitch_luma(frame),delta=.5)  # first frame: taken straight away
        brighter=frame.copy(); brighter[:]=(36,124,36)
        look.prepare(brighter,1)  # same shot: follows slowly
        self.assertLess(look.pivot-first,(night.pitch_luma(brighter)-first)*.5)
        look.seek(); look.prepare(brighter,2)  # after a seek: jumps
        self.assertAlmostEqual(look.pivot,night.pitch_luma(brighter),delta=.5)

@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'FFmpeg required')
class NightExportTest(unittest.TestCase):
    def test_default_export_is_night_pitch(self):
        with tempfile.TemporaryDirectory() as tmp:
            video=Path(tmp)/'pitch.mp4'
            subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i','color=c=0x288c28:size=320x240:rate=25','-vf','drawbox=x=150:y=100:w=20:h=40:color=white:t=fill','-t','3','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True)
            with app.test_client() as client:
                key=client.post('/import',data={'file':(io.BytesIO(video.read_bytes()),'pitch.mp4')}).get_json()['id']
                response=client.post('/export',json={'id':key,'segments':[{'start':0,'end':1},{'start':1.5,'end':2.5,'transition':{'kind':'dissolve','duration':.4}}],'crop':[0,0,0,0]})
                self.assertEqual(response.status_code,200,response.get_json())
                out=source(response.get_json()['id'])
                with patch('night.caption_hider', side_effect=AssertionError('source rescanned')):
                    changed = client.post('/export', json={'id': key, 'start': 0, 'end': 1, 'crop': [0]*4})
                    self.assertEqual(changed.status_code, 200, changed.get_json())
                    self.assertFalse(changed.get_json()['cached'])
                probe=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(out)]))
                self.assertEqual([s['codec_type'] for s in probe['streams']],['video'])
                cap=cv2.VideoCapture(str(out)); cap.set(cv2.CAP_PROP_POS_FRAMES,10); ok,frame=cap.read(); cap.release()
                self.assertTrue(ok)
                self.assertLess(frame[20,20].mean(),60)      # grass turns near-black
                self.assertGreater(frame[120,160].mean(),170) # white player stays light
                self.assertEqual(client.post('/export',json={'id':key,'segments':[{'start':0,'end':1}],'crop':[0,0,0,0],'filter':'sepia'}).status_code,400)

if __name__=='__main__': unittest.main()
