import os, unittest
from unittest import mock
import app as service

class ShutdownTest(unittest.TestCase):
    def setUp(self):
        self.client = service.app.test_client()

    def test_health_reports_pid(self):
        self.assertEqual(self.client.get('/health').get_json()['pid'], os.getpid())

    def test_requires_header(self):
        with mock.patch.object(service.threading, 'Timer') as timer:
            self.assertEqual(self.client.post('/shutdown').status_code, 403)
            timer.assert_not_called()

    def test_refuses_web_pages(self):
        with mock.patch.object(service.threading, 'Timer') as timer:
            r = self.client.post('/shutdown', headers={'X-Clip-Studio': 'shutdown', 'Origin': 'https://example.com'})
            self.assertEqual(r.status_code, 403)
            timer.assert_not_called()

    def test_get_is_not_allowed(self):
        self.assertEqual(self.client.get('/shutdown', headers={'X-Clip-Studio': 'shutdown'}).status_code, 405)

    def test_waits_for_running_render_unless_forced(self):
        with mock.patch.object(service.threading, 'Timer') as timer:
            with service.lock:
                busy = self.client.post('/shutdown', headers={'X-Clip-Studio': 'shutdown'})
                self.assertEqual(busy.status_code, 409)
                timer.assert_not_called()
                forced = self.client.post('/shutdown?force=1', headers={'X-Clip-Studio': 'shutdown'})
            self.assertEqual(forced.status_code, 200)
            timer.assert_called_once_with(0.3, service.stop_process)
            timer.return_value.start.assert_called_once()

    def test_stops(self):
        with mock.patch.object(service.threading, 'Timer') as timer:
            r = self.client.post('/shutdown', headers={'X-Clip-Studio': 'shutdown'})
        self.assertEqual(r.get_json(), {'status': 'stopping', 'pid': os.getpid()})
        timer.assert_called_once_with(0.3, service.stop_process)

if __name__ == '__main__':
    unittest.main()
