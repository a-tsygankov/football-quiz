import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkUiVersion, QUIZ_VERSION} from '../app/version.js';

const current = {ui: '1.2.3'};
const serve = remote => async (url, init) => {
  assert.equal(init.cache, 'no-store');
  assert.match(url, /_version_check=\d+/);
  return {ok: true, json: async () => remote};
};

test('same version is current', async () => assert.equal((await checkUiVersion(current, '/quiz/version.json', serve({ui: '1.2.3'}))).status, 'current'));
test('a newer release or a rollback is an update', async () => {
  for (const ui of ['1.2.4', '1.2.2']) assert.equal((await checkUiVersion(current, '/quiz/version.json', serve({ui}))).status, 'update');
});
test('a different build of the same version is an update', async () => {
  assert.equal((await checkUiVersion({ui: '1.2.3', build: 'a'}, '/v', serve({ui: '1.2.3', build: 'b'}))).status, 'update');
});
test('offline, errors and malformed manifests never report an update', async () => {
  assert.equal((await checkUiVersion(current, '/v', async () => { throw new Error('offline'); })).status, 'unavailable');
  assert.equal((await checkUiVersion(current, '/v', async () => ({ok: false, json: async () => ({})}))).status, 'unavailable');
  assert.equal((await checkUiVersion(current, '/v', serve({}))).status, 'unavailable');
});
test('the bundled version is a semantic version', () => assert.match(QUIZ_VERSION, /^\d+\.\d+\.\d+$/));
