import unittest, uuid
from unittest.mock import patch
from app import app, report

class ProgressTests(unittest.TestCase):
    def test_progress(self):
        job=str(uuid.uuid4())
        with app.test_client() as c:
            self.assertIsNone(c.get('/progress/'+job).get_json()['percent'])
            report(job,'Rendering frames',42)
            self.assertEqual(c.get('/progress/'+job).get_json(),{'phase':'Rendering frames','percent':42})
            report(job,'Encoding MP4')
            self.assertIsNone(c.get('/progress/'+job).get_json()['percent'])
    def test_invalid_import(self):
        with app.test_client() as c:
            for body in [{'url':'https://example.org/video','authorized':True},{'url':'https://youtu.be/abc','authorized':False}]:
                result=c.post('/import',json=body)
                self.assertEqual(result.status_code,400)
                self.assertTrue(result.get_json()['error'])
    def test_downloader_error(self):
        with app.test_client() as c, patch('app.download_video',side_effect=ValueError('Video unavailable')):
            job=str(uuid.uuid4())
            result=c.post('/import?job='+job,json={'url':'https://youtu.be/abc','authorized':True})
            self.assertEqual(result.status_code,400)
            self.assertIn('Video unavailable',result.get_json()['error'])
            self.assertIn('Downloading',c.get('/progress/'+job).get_json()['phase'].title())

