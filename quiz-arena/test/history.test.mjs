import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clipOutcome, failRun, finishUpload, keepRun, packClipStatus, parseLog, runOutcome, setClip, startSending} from '../app/studio/history.js';

const clip = (id, state, more = {}) => ({id, clip: 'timeline-' + id, title: 'Goals', start: 1, end: 3, state, ...more});
const run = (clips, more = {}) => ({id: 'r1', at: 1000, kind: 'upload', pack: {id: 'top-3', title: 'Top 3'}, state: 'running', clips, ...more});
const texts = (r, live = false) => r.clips.map(c => clipOutcome(r, c, live));

test('a full upload reports each clip with the version players get', () => {
  const r = run([clip('a', 'waiting'), clip('b', 'saved'), clip('c', 'left-out', {reason: 'It has no questions yet.'})]);
  assert.equal(runOutcome(r, true).text, 'Saving to Top 3: 1 of 2 clips done');
  setClip(r, 'timeline-a', {state: 'rendering'});
  assert.deepEqual(texts(r, true), ['Rendering…', 'Saved, waiting for the upload', 'Left out: It has no questions yet.']);
  setClip(r, 'timeline-a', {state: 'saved'});
  startSending(r);
  assert.equal(runOutcome(r, true).text, 'Uploading 2 clips to Top 3…');
  finishUpload(r, {url: 'https://quiz.test/quiz/', episodes: [{id: 'a', version: 2, changed: true}, {id: 'b', version: 1, changed: false}, {id: 'old', version: 4, changed: false}, {id: 'extra', version: 1, changed: true}]});
  assert.deepEqual(texts(r), ['Online, version 2', 'Online, version 1, unchanged', 'Left out: It has no questions yet.', 'Online, version 1. Saved earlier, went along with the pack']);
  assert.deepEqual(runOutcome(r, false), {outcome: 'partial', text: 'Uploaded 3 clips to Top 3. 1 left out'});
  assert.equal(r.online, 4);
});

test('a clip the quiz app does not list is a failure, not a success', () => {
  const r = run([clip('a', 'sending')]);
  finishUpload(r, {url: '', episodes: []});
  assert.equal(runOutcome(r, false).outcome, 'failed');
  assert.match(texts(r)[0], /^Failed: The quiz app did not list/);
});

test('a failed upload keeps the saves apart from a failed render', () => {
  const upload = run([clip('a', 'sending')]);
  failRun(upload, 'Could not reach the cloud.');
  assert.deepEqual([runOutcome(upload, false).text, upload.error, ...texts(upload)], ['Upload to Top 3 failed. 1 clip saved, not uploaded', 'Could not reach the cloud.', 'Saved, not uploaded']);
  const render = run([clip('a', 'saved'), clip('b', 'rendering'), clip('c', 'waiting')]);
  failRun(render, 'No encoder.');
  assert.deepEqual(texts(render), ['Saved, not uploaded', 'Failed: No encoder.', 'Not started']);
});

test('a run the page did not finish says so', () => {
  const r = run([clip('a', 'saved'), clip('b', 'sending'), clip('c', 'rendering')]);
  assert.equal(runOutcome(r, false).outcome, 'unfinished');
  assert.deepEqual(texts(r), ['Saved, not uploaded', 'Saved, upload not confirmed', 'Not finished']);
});

test('the log keeps the newest 50 runs, one entry each, and survives bad storage', () => {
  let log = [];
  for (let i = 0; i < 60; i++) log = keepRun(log, run([], {id: 'r' + i, at: i}));
  log = keepRun(log, run([], {id: 'r59', at: 59, state: 'done'}));
  assert.deepEqual([log.length, log[0].id, log[0].state, log.at(-1).id], [50, 'r59', 'done', 'r10']);
  assert.equal(parseLog(JSON.stringify(log)).length, 50);
  for (const bad of [null, '', '{', '{}', '[null, 1, {"id": "x"}]']) assert.deepEqual(parseLog(bad), []);
});

test('the clips of a pack: online, changed since, never uploaded, unknown', () => {
  const studio = {episodes: {a: {savedAt: '1'}, b: {savedAt: '2'}, c: {savedAt: '1'}, d: {}}, published: {episodes: {a: 3, b: 1}, saved: {a: '1', b: '1'}}};
  assert.deepEqual(['a', 'b', 'c', 'd'].map(id => packClipStatus(studio, id)), [{state: 'online', version: 3}, {state: 'changed', version: 1}, {state: 'saved'}, {state: 'unknown'}]);
});
