import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stake, potential, scoreQuestion, scoreEpisode, canLock, fiftyFiftyRemovals, shuffle, maxEpisodePoints} from '../app/scoring.js';

const option = (id, correct = false) => ({id, label: id, correct, source: 'designer'});
const q = (id, kind, difficulty, optional = false) => ({id, prompt: id, kind, difficulty, optional, options: [option('a', true), option('b'), option('c'), option('d')]});
const episode = {id: 'e', eventType: 'goal', media: {redacted: 'r.mp4', original: 'o.mp4'}, facts: [], reveal: 'x',
  questions: [q('scorer', 'scorer', 3), q('year', 'year', 2), q('winner', 'winner', 1, true)]};

test('base points follow difficulty', () => {
  assert.equal(stake(q('x', 'scorer', 1), {}, false), 100);
  assert.equal(stake(q('x', 'scorer', 5), {}, false), 800);
});

test('hints reduce the stake; era applies only to year and team kinds', () => {
  const scorer = q('s', 'scorer', 3), year = q('y', 'year', 2);
  assert.equal(stake(scorer, {fiftyFifty: true}, false), 150);
  assert.equal(stake(scorer, {}, true), 300);
  assert.equal(stake(year, {}, true), 150);
  assert.equal(stake(year, {fiftyFifty: true}, true), 50);
});

test('the competition hint costs a quarter of team questions only; hints combine', () => {
  const teams = q('t', 'teams', 2), winner = q('w', 'winner', 1), year = q('y', 'year', 2), scorer = q('s', 'scorer', 3);
  assert.equal(stake(teams, {}, {competition: true}), 150);
  assert.equal(stake(winner, {}, {competition: true}), 75);
  assert.equal(stake(year, {}, {competition: true}), 200);
  assert.equal(stake(scorer, {}, {competition: true}), 300);
  assert.equal(stake(teams, {}, {era: true, competition: true}), 100);
  assert.equal(stake(teams, {fiftyFifty: true}, {era: true, competition: true}), 0);
  assert.equal(stake(year, {}, true), stake(year, {}, {era: true}));
});

test('double or nothing doubles a right answer and costs the stake on a wrong one', () => {
  const scorer = q('s', 'scorer', 3);
  assert.equal(potential(scorer, {double: true}, false), 600);
  assert.deepEqual(scoreQuestion(scorer, {optionId: 'a', double: true}, false), {questionId: 's', correct: true, delta: 600});
  assert.deepEqual(scoreQuestion(scorer, {optionId: 'b', double: true}, false), {questionId: 's', correct: false, delta: -300});
  assert.deepEqual(scoreQuestion(scorer, {optionId: 'b'}, false), {questionId: 's', correct: false, delta: 0});
  assert.deepEqual(scoreQuestion(scorer, undefined, false), {questionId: 's', correct: null, delta: 0});
});

test('lock needs every required answer; optional ones can be skipped', () => {
  assert.equal(canLock(episode, {scorer: {optionId: 'a'}}), false);
  assert.equal(canLock(episode, {scorer: {optionId: 'a'}, year: {optionId: 'b'}}), true);
});

test('a perfect episode builds a streak bonus capped at 50%', () => {
  const answers = {scorer: {optionId: 'a'}, year: {optionId: 'a'}};
  const first = scoreEpisode(episode, answers, false, 0);
  assert.deepEqual([first.subtotal, first.perfect, first.streak, first.streakBonus, first.total], [500, true, 1, 50, 550]);
  assert.equal(scoreEpisode(episode, answers, false, 9).streakBonus, 250);
  const missed = scoreEpisode(episode, {...answers, winner: {optionId: 'c'}}, false, 3);
  assert.deepEqual([missed.perfect, missed.streak, missed.streakBonus, missed.total], [false, 0, 0, 500]);
});

test('an episode with only skipped and no right answers is not perfect', () => {
  const none = scoreEpisode({...episode, questions: [q('w', 'winner', 1, true)]}, {}, false, 2);
  assert.equal(none.perfect, false);
});

test('max points add up the base points', () => assert.equal(maxEpisodePoints(episode), 600));

test('50/50 removes two wrong options and never the right one', () => {
  for (let i = 0; i < 50; i++) {
    const removed = fiftyFiftyRemovals(episode.questions[0]);
    assert.equal(removed.length, 2);
    assert.ok(!removed.includes('a'));
    assert.equal(new Set(removed).size, 2);
  }
});

test('shuffle keeps every item', () => {
  assert.deepEqual(shuffle([1, 2, 3, 4]).sort(), [1, 2, 3, 4]);
});

test('calibrated difficulty follows the share of right answers once enough are in', async () => {
  const {calibratedDifficulty, CALIBRATION_MIN_ANSWERS} = await import('../app/scoring.js');
  assert.equal(calibratedDifficulty(CALIBRATION_MIN_ANSWERS - 1, 0), null);
  assert.deepEqual([[10, 9], [10, 7], [10, 5], [10, 3], [10, 1]].map(([a, c]) => calibratedDifficulty(a, c)), [1, 2, 3, 4, 5]);
});

test('the extra second costs 40% of every question in the episode', () => {
  const q = {difficulty: 3, kind: 'scorer'};
  assert.equal(stake(q, {}, {extraSecond: true}), 180);
  assert.equal(stake({difficulty: 2, kind: 'teams'}, {}, {extraSecond: true, era: true, competition: true}), 20); // 1 - .4 - .25 - .25
  assert.equal(stake(q, {fiftyFifty: true}, {extraSecond: true}), 30);
  assert.equal(stake({difficulty: 2, kind: 'teams'}, {fiftyFifty: true}, {extraSecond: true, era: true}), 0); // never below zero
});
