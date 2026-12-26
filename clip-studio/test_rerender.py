import json
import unittest
from unittest.mock import patch

import rerender_pack as rr

PACK = {'id': 'top-5', 'title': 'Top 5', 'episodes': [
    {'id': 'nr-5', 'question': 'Who scores?', 'options': ['A', 'B'], 'answer': 'A', 'media': {'redacted': 'x'}},
    {'id': 'nr-4', 'question': 'Who?', 'options': ['C', 'D'], 'answer': 'D', 'media': {'redacted': 'y'}}]}
STUDIO = {'episodes': {
    'nr-5': {'sourceTitle': 'Top 5 Football Goals!', 'start': 2.5, 'end': 9.0, 'originalPadding': 2,
             'crop': [0, 0, 0, 0], 'filter': 'night', 'hideCaptions': True, 'resolution': 'original', 'masks': [{'x': 1}]},
    'nr-4': {'sourceTitle': 'Top 5 Football Goals!', 'start': 9.5, 'end': 29.0, 'originalPadding': 1, 'answer': {'start': 40, 'end': 48},
             'crop': [5, 0, 5, 0], 'filter': 'night', 'hideCaptions': True, 'resolution': 480, 'masks': []}}}


class RerenderTest(unittest.TestCase):
    def test_replays_each_episode_with_its_stored_settings_and_unchanged_content(self):
        sent = []

        def fake(service, path, body=None, files=None, timeout=0):
            if path == '/health': return {'service': 'x'}
            if path.startswith('/quiz/studio/packs/'): return {'pack': PACK, 'studio': STUDIO}
            if path == '/import':
                self.assertEqual(body, {'url': 'https://www.youtube.com/watch?v=Fk1YTBFFftM', 'authorized': True})
                return {'id': 'src', 'title': 'Top 5 Football Goals!', 'duration': 69}
            sent.append((path, body)); return {}
        with patch.object(rr, 'call', fake):
            self.assertEqual(rr.main(['top-5', '--source', 'https://www.youtube.com/watch?v=Fk1YTBFFftM']), 0)
        self.assertEqual([p for p, _ in sent], ['/quiz/studio/episodes'] * 2)
        first = sent[0][1]
        self.assertEqual(first['episode'], {k: v for k, v in PACK['episodes'][0].items() if k != 'media'})
        self.assertEqual(first['render'], {'id': 'src', 'start': 2.5, 'end': 9.0, 'crop': [0, 0, 0, 0], 'filter': 'night',
                                           'hideCaptions': True, 'resolution': 'original'})
        self.assertEqual((first['masks'], first['originalPadding']), ([{'x': 1}], 2))
        self.assertNotIn('answer', first)
        self.assertEqual(sent[1][1]['answer'], {'start': 40, 'end': 48})
        self.assertEqual(sent[1][1]['render']['resolution'], 480)
        json.dumps(sent)  # plain JSON

    def test_several_sources_match_by_title_and_unknown_episodes_are_refused(self):
        sources = [{'id': 'a', 'title': 'Other'}, {'id': 'b', 'title': 'Top 5 Football Goals!'}]
        self.assertEqual({s['id'] for _, _, s in rr.plan(PACK, STUDIO, sources)}, {'b'})
        with self.assertRaises(rr.ServiceError):
            rr.plan(PACK, STUDIO, sources[:1] * 2)
        with self.assertRaises(rr.ServiceError):
            rr.plan(PACK, STUDIO, sources[:1], only=['nope'])
        with self.assertRaises(rr.ServiceError):
            rr.plan(PACK, {'episodes': {}}, sources[:1])
        self.assertEqual([e['id'] for e, _, _ in rr.plan(PACK, STUDIO, sources[:1], only=['nr-4'])], ['nr-4'])


    def test_an_answer_from_another_file_needs_that_file(self):
        saved = {**STUDIO['episodes']['nr-4'], 'answer': {'start': 0, 'end': 5, 'file': 'Replay'}}
        studio = {'episodes': {**STUDIO['episodes'], 'nr-4': saved}}
        match, replay = {'id': 'a', 'title': 'Top 5 Football Goals!'}, {'id': 'b', 'title': 'Replay'}
        with self.assertRaisesRegex(rr.ServiceError, 'answer video is the file "Replay"'):
            rr.plan(PACK, studio, [match])
        episode, _, source = rr.plan(PACK, studio, [match, replay], only=['nr-4'])[0]
        sent = rr.body(PACK, episode, saved, source, [match, replay])
        self.assertEqual((sent['render']['id'], sent['answer']), ('a', {'start': 0, 'end': 5, 'file': 'Replay', 'source': 'b'}))
        self.assertNotIn('source', saved['answer'])


if __name__ == '__main__':
    unittest.main()
