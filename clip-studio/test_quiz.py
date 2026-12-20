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
