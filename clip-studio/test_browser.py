"""Service support for the in-browser engine: no FFmpeg needed for these routes."""
import base64, io, json, os, tempfile, unittest, unittest.mock, uuid
from pathlib import Path

import app as service
from app import app, QUIZ_DIR

MP4 = b'\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2' + b'\x00' * 64


def sample_episode(ep_id='goal-one'):
    sample = json.loads((QUIZ_DIR / 'packs' / 'sample-classics' / 'pack.json').read_text())
    ep = dict(sample['episodes'][0]); ep['id'] = ep_id
    return ep


def body(**extra):
    return {'pack': {'id': 'my-pack', 'title': 'My pack'}, 'episode': sample_episode(), 'sourceTitle': 'Match',
            'render': {'id': 'local-' + str(uuid.uuid4()), 'start': 2, 'end': 4, 'crop': [0, 0, 0, 0], 'filter': 'night', 'resolution': 'original'},
            'masks': [{'x': 50, 'y': 50, 'w': 25, 'h': 25, 'start': 2, 'end': 4}], 'originalPadding': 2, **extra}


class BrowserEngineRoutesTest(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_engine_modules_are_served_and_allowlisted(self):
        for name in service.BROWSER_MODULES:
            with self.client.get('/browser/' + name) as r:
                self.assertEqual(r.status_code, 200, name)
                self.assertIn('javascript', r.mimetype)
        for path in ('/browser/../app.py', '/browser/other.js', '/browser/'):
            with self.client.get(path) as r: self.assertEqual(r.status_code, 404, path)

    def test_editor_versions_agree(self):
        here = Path(service.__file__).parent
        html = (here / 'index.html').read_text()
        self.assertIn(f'<span id="editorVersion">{service.EDITOR_VERSION}</span>', html)
        self.assertEqual(html.count('.js?v=') + html.count('.css?v='), html.count(f'?v={service.EDITOR_VERSION}"'))
        self.assertIn(f"const VERSION = '{service.EDITOR_VERSION}';", (here / 'editor-worker.js').read_text())
        self.assertIn(f'# Clip Studio {service.EDITOR_VERSION}', (here / 'README.md').read_text())
        worker = (here / 'editor-worker.js').read_text()
        for name in service.BROWSER_MODULES: self.assertIn(f"'{name}'", worker)

    def test_health_reports_ffmpeg(self):
        with unittest.mock.patch.object(service, 'has_ffmpeg', return_value=False):
            self.assertIs(self.client.get('/health').get_json()['ffmpeg'], False)

    def test_without_ffmpeg_service_renders_explain_the_browser_route(self):
        service.encoder.cache_clear()
        try:
            with unittest.mock.patch.object(service, 'has_ffmpeg', return_value=False):
                with self.assertRaisesRegex(ValueError, 'in the browser without FFmpeg'):
                    service.run(['ffmpeg', '-version'])
                with self.assertRaisesRegex(ValueError, 'FFmpeg is not installed'):
                    service.encoder()
        finally:
            service.encoder.cache_clear()

    def test_check_validates_without_saving(self):
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.dict(os.environ, {'QUIZ_PACKS_DIR': tmp}):
            r = self.client.post('/quiz/studio/episodes', json=body(check=True))
            self.assertEqual(r.get_json(), {'ok': True})
            self.assertFalse((Path(tmp) / 'my-pack').exists())
            bad = sample_episode(); bad['questions'][0]['options'][1]['correct'] = True
            r = self.client.post('/quiz/studio/episodes', json=body(check=True, episode=bad))
            self.assertEqual(r.status_code, 400)
            self.assertIn('not valid yet', r.get_json()['error'])
            self.assertIn('Open the clip in Quiz questions', r.get_json()['error'])

    def test_saves_clips_rendered_in_the_browser(self):
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.dict(os.environ, {'QUIZ_PACKS_DIR': tmp}):
            data = {'data': json.dumps(body()), 'redacted': (io.BytesIO(MP4 + b'r'), 'redacted.mp4'), 'original': (io.BytesIO(MP4 + b'o'), 'original.mp4')}
            r = self.client.post('/quiz/studio/episodes?job=' + str(uuid.uuid4()), data=data)
            self.assertEqual(r.status_code, 200, r.get_json())
            self.assertEqual(r.get_json()['episodes'], 1)
            folder = Path(tmp) / 'my-pack'
            self.assertEqual((folder / 'media' / 'goal-one-redacted.mp4').read_bytes(), MP4 + b'r')
            self.assertEqual((folder / 'media' / 'goal-one-original.mp4').read_bytes(), MP4 + b'o')
            studio = json.loads((folder / 'studio.json').read_text())['episodes']['goal-one']
            self.assertEqual((studio['filter'], len(studio['masks'])), ('night', 1))
            self.assertEqual(list((folder / 'media').glob('*.tmp')), [])

    def test_rejects_uploads_that_are_not_mp4(self):
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.dict(os.environ, {'QUIZ_PACKS_DIR': tmp}):
            data = {'data': json.dumps(body()), 'redacted': (io.BytesIO(b'<html>' * 10), 'r.mp4'), 'original': (io.BytesIO(MP4), 'o.mp4')}
            r = self.client.post('/quiz/studio/episodes', data=data)
            self.assertEqual(r.status_code, 400)
            self.assertIn('not an MP4', r.get_json()['error'])
            only_one = {'data': json.dumps(body()), 'redacted': (io.BytesIO(MP4), 'r.mp4')}
            self.assertEqual(self.client.post('/quiz/studio/episodes', data=only_one).status_code, 400)
            self.assertFalse((Path(tmp) / 'my-pack' / 'media').exists())

    def test_ai_frames_from_the_browser_are_checked(self):
        jpeg = base64.b64encode(b'\xff\xd8\xff\xe0' + b'\x00' * 32).decode()
        self.assertEqual(service.browser_frames([{'t': 1.234, 'data': jpeg}]), [(1.23, jpeg)])
        for frames in ([], [{'t': 1, 'data': base64.b64encode(b'GIF89a').decode()}], [{'t': 1, 'data': 'not base64!'}], [{'data': jpeg}], 'x'):
            with self.assertRaises(ValueError, msg=str(frames)): service.browser_frames(frames)


if __name__ == '__main__':
    unittest.main()
