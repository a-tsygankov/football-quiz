import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {reviewEpisode, withoutPulled, PULL_MIN_REPORTS} from '../app/review.js';

const pack = JSON.parse(readFileSync(new URL('../packs/sample-classics/pack.json', import.meta.url), 'utf8'));
const ep = pack.episodes[0]; // scorer, teams, year required; winner optional
const counts = (wrong = {}, answered = {}) => Object.fromEntries(ep.questions.map(q => [q.id,
  {answered: answered[q.id]?.[0] ?? 0, correct: answered[q.id]?.[1] ?? 0, wrong: wrong[q.id] ?? 0, reports: wrong[q.id] ?? 0}]));

test('the review suggests a difficulty once enough answers exist', () => {
  const r = reviewEpisode(ep, counts({}, {scorer: [10, 9], teams: [3, 3]}));
  assert.equal(r.scorer.suggested, 1); // 90% right
  assert.equal(r.teams.suggested, null); // too few answers
  assert.equal(r.year.answered, 0);
});

test('enough "wrong" reports pull a question, but an episode keeps one required question', () => {
  assert.equal(PULL_MIN_REPORTS, 3);
  let r = reviewEpisode(ep, counts({scorer: 3, winner: 5, teams: 2}));
  assert.deepEqual(ep.questions.filter(q => r[q.id].pulled).map(q => q.id), ['scorer', 'winner']);
  r = reviewEpisode(ep, counts({scorer: 4, teams: 3, year: 6}));
  // All required questions reached the limit: the one with the fewest reports stays.
  assert.deepEqual(ep.questions.filter(q => r[q.id].pulled).map(q => q.id), ['scorer', 'year']);
});

test('withoutPulled drops only the pulled questions', () => {
  assert.equal(withoutPulled(ep, undefined), ep);
  assert.deepEqual(withoutPulled(ep, ['scorer']).questions.map(q => q.id), ep.questions.filter(q => q.id !== 'scorer').map(q => q.id));
  assert.equal(ep.questions.length, 4);
});
