import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Miniflare} from 'miniflare';
import {scoreEpisode} from '../../quiz-arena/app/scoring.js';

const root = new URL('../', import.meta.url);
const sampleDir = new URL('../../quiz-arena/packs/sample-classics/', import.meta.url);
const sample = JSON.parse(readFileSync(new URL('pack.json', sampleDir), 'utf8'));
const TOKEN = 'studio-test-token';
const sha = buf => createHash('sha256').update(buf).digest('hex');
let mf;
const call = (path, init = {}) => mf.dispatchFetch(`https://quiz.test${path}`, init);
const studio = (path, init = {}) => call(path, {...init, headers: {authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {})}});
const post = (path, body) => call(path, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});

/** The sample pack with its media uploaded and replaced by clip keys. */
async function uploadSample(id = 'sample-classics') {
  const pack = structuredClone(sample);
  pack.id = id;
  for (const ep of pack.episodes) {
    for (const which of ['redacted', 'original', 'glimpse']) {
      if (!ep.media[which]) continue;
      const data = readFileSync(new URL(ep.media[which], sampleDir));
      const key = `clips/${sha(data)}.mp4`;
      const r = await studio(`/api/studio/${key}`, {method: 'PUT', body: data});
      assert.equal(r.status, 200, await r.text());
      ep.media[which] = key;
    }
  }
  return pack;
}

before(async () => {
  mf = new Miniflare({
    name: 'football-quiz',
    modules: true,
    scriptPath: new URL('dist/index.js', root).pathname,
    compatibilityDate: '2026-08-01',
    d1Databases: {DB: 'test-db'},
    r2Buckets: ['CLIPS'],
    durableObjects: {ROOMS: {className: 'Room', useSQLite: true}},
    bindings: {STUDIO_TOKEN: TOKEN, MEDIA_SECRET: 'media-secret-for-tests'},
    serviceBindings: {ASSETS: () => new Response('static asset', {headers: {'content-type': 'text/plain'}})},
  });
  const db = await mf.getD1Database('DB');
  for (const file of ['0001_init.sql', '0002_rooms.sql', '0003_reports.sql', '0004_reviews.sql', '0005_studio.sql', '0006_studio_imports.sql', '0007_studio_logins.sql']) {
    const sql = readFileSync(new URL(`migrations/${file}`, root), 'utf8').replace(/--.*$/gm, '');
    for (const stmt of sql.split(';').map(s => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  }
});
after(() => mf?.dispose());

test('version manifest, health and static assets', async () => {
  const v = await (await call('/quiz/version.json')).json();
  const ui = JSON.parse(readFileSync(new URL('../../quiz-arena/package.json', import.meta.url), 'utf8')).version;
  assert.equal(v.ui, ui);
  assert.match(v.api, /^\d+\.\d+\.\d+$/);
  assert.deepEqual((await (await call('/api/health')).json()).schema, {expected: 7, applied: 7});
  assert.equal((await call('/quiz/version.json')).headers.get('cache-control'), 'no-store');
  assert.equal((await call('/', {redirect: 'manual'})).headers.get('location'), 'https://quiz.test/quiz/');
  assert.equal(await (await call('/quiz/app/main.js')).text(), 'static asset');
});

test('studio calls need the token', async () => {
  assert.equal((await call('/api/studio/packs/x', {method: 'PUT', body: '{}'})).status, 401);
  assert.equal((await call('/api/studio/packs/x', {method: 'PUT', body: '{}', headers: {authorization: 'Bearer wrong'}})).status, 401);
});

test('clips are stored under their SHA-256 and checked', async () => {
  const data = Buffer.from('not really a video');
  const bad = await studio(`/api/studio/clips/${'0'.repeat(64)}.mp4`, {method: 'PUT', body: data});
  assert.equal(bad.status, 400);
  const key = `clips/${sha(data)}.mp4`;
  assert.equal((await studio(`/api/studio/${key}`, {method: 'HEAD'})).status, 404);
  assert.equal((await studio(`/api/studio/${key}`, {method: 'PUT', body: data})).status, 200);
  assert.equal((await studio(`/api/studio/${key}`, {method: 'HEAD'})).status, 200);
});

test('publishing validates, versions changed episodes and lists the pack', async () => {
  const pack = await uploadSample();
  const invalid = await studio('/api/studio/packs/sample-classics', {method: 'PUT', body: JSON.stringify({...pack, episodes: []})});
  assert.equal(invalid.status, 400);
  const notUploaded = structuredClone(pack);
  notUploaded.episodes[0].media.redacted = `clips/${'a'.repeat(64)}.mp4`;
  assert.match((await (await studio('/api/studio/packs/sample-classics', {method: 'PUT', body: JSON.stringify(notUploaded)})).json()).error, /has not been uploaded/);

  let r = await (await studio('/api/studio/packs/sample-classics', {method: 'PUT', body: JSON.stringify(pack)})).json();
  assert.deepEqual(r.episodes.map(e => [e.version, e.changed]), pack.episodes.map(() => [1, true]));
  r = await (await studio('/api/studio/packs/sample-classics', {method: 'PUT', body: JSON.stringify(pack)})).json();
  assert.ok(r.episodes.every(e => e.version === 1 && !e.changed));
  pack.episodes[0].reveal += ' (republished)';
  r = await (await studio('/api/studio/packs/sample-classics', {method: 'PUT', body: JSON.stringify(pack)})).json();
  assert.deepEqual(r.episodes.map(e => e.version), [2, ...pack.episodes.slice(1).map(() => 1)]);

  const {packs} = await (await call('/quiz/packs.json')).json();
  const listed = packs.find(p => p.id === 'sample-classics');
  assert.equal(listed.mode, 'server');
  assert.equal(listed.episodes, pack.episodes.length);
});

test('a game hides answers until lock-in, scores on the server and signs clips', async () => {
  const pack = await uploadSample('server-game');
  await studio('/api/studio/packs/server-game', {method: 'PUT', body: JSON.stringify(pack)});
  const start = await (await post('/api/games', {packId: 'server-game', player: 'Ann'})).json();
  const text = JSON.stringify(start);
  for (const secret of ['"correct"', '"facts"', '"reveal"', pack.episodes[0].reveal, 'original']) assert.ok(!text.includes(secret), `start leaks ${secret}`);
  const ep = start.pack.episodes[0];
  const full = pack.episodes[0];
  assert.equal(ep.questions.length, full.questions.length);
  assert.ok(ep.hasEra);

  // Signed clip: full, range, tampered and expired.
  const clip = await call(ep.media.redacted);
  assert.equal(clip.status, 200);
  assert.deepEqual(Buffer.from(await clip.arrayBuffer()), readFileSync(new URL('media/ep1-redacted.mp4', sampleDir)));
  const part = await call(ep.media.redacted, {headers: {range: 'bytes=0-9'}});
  assert.equal(part.status, 206);
  assert.equal((await part.arrayBuffer()).byteLength, 10);
  assert.equal((await call(ep.media.redacted.replace(/sig=[^&]+/, 'sig=AAAA'))).status, 403);
  assert.equal((await call(ep.media.redacted.replace(/exp=\d+/, 'exp=1000'))).status, 403);

  // Hints are recorded by the server; 50/50 removes two wrong options, the same ones on retry.
  const base = `/api/games/${start.gameId}/episodes/${ep.id}`;
  const q0 = full.questions[0];
  const fifty = await (await post(`${base}/hint`, {type: 'fiftyFifty', questionId: q0.id})).json();
  assert.equal(fifty.removed.length, 2);
  for (const id of fifty.removed) assert.equal(q0.options.find(o => o.id === id).correct, false);
  assert.deepEqual((await (await post(`${base}/hint`, {type: 'fiftyFifty', questionId: q0.id})).json()).removed, fifty.removed);
  const era = await (await post(`${base}/hint`, {type: 'era'})).json();
  assert.match(era.era, /\d{4}s/);
  assert.equal(ep.hasCompetition, true);
  assert.equal((await (await post(`${base}/hint`, {type: 'competition'})).json()).competition, 'FIFA World Cup, Quarter-final');
  // The extra second: a signed glimpse clip, which costs 40% on every question.
  assert.equal(ep.hasGlimpse, true);
  assert.equal(JSON.stringify(start).includes('glimpse"'), false);
  const glimpse = (await (await post(`${base}/hint`, {type: 'extraSecond'})).json()).glimpse;
  assert.match(glimpse, /^\/media\/clips\/[a-f0-9]{64}\.mp4\?exp=\d+&sig=/);
  assert.equal((await call(glimpse)).status, 200);

  // Reports are only taken after the reveal.
  assert.equal((await post(`${base}/report`, {questionId: q0.id, reason: 'wrong'})).status, 409);
  // Missing answers are refused.
  assert.equal((await post(`${base}/lock`, {answers: {}})).status, 400);
  // Answer everything right, with double or nothing on the first question.
  const answers = Object.fromEntries(full.questions.map((q, i) => [q.id, {optionId: q.options.find(o => o.correct).id, ...(i === 0 ? {double: true} : {}), fiftyFifty: false}]));
  const locked = await (await post(`${base}/lock`, {answers})).json();
  const expected = scoreEpisode(full, Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, {...a, fiftyFifty: k === q0.id}])), {era: true, competition: true, extraSecond: true}, 0);
  assert.deepEqual(locked.result, expected);
  assert.equal(locked.total, expected.total);
  assert.equal(locked.reveal, full.reveal);
  assert.deepEqual(locked.correct, Object.fromEntries(full.questions.map(q => [q.id, q.options.find(o => o.correct).id])));
  assert.equal((await call(locked.original)).status, 200);
  // A repeated lock returns the stored outcome; hints after lock are refused.
  assert.deepEqual((await (await post(`${base}/lock`, {answers: {}})).json()).result, expected);
  assert.equal((await post(`${base}/hint`, {type: 'era'})).status, 409);

  // After the reveal a player can flag a question; a second report replaces the first.
  assert.equal((await post(`${base}/report`, {questionId: q0.id, reason: 'nonsense'})).status, 400);
  assert.equal((await post(`${base}/report`, {questionId: 'nope', reason: 'wrong'})).status, 400);
  assert.deepEqual(await (await post(`${base}/report`, {questionId: q0.id, reason: 'easy'})).json(), {reported: true});
  assert.deepEqual(await (await post(`${base}/report`, {questionId: q0.id, reason: 'wrong'})).json(), {reported: true});
  const reportStats = await (await studio('/api/studio/packs/server-game/stats')).json();
  assert.deepEqual(reportStats.episodes[ep.id].questions[q0.id].reports, {wrong: 1});

  // Option order is fixed per game and differs between games.
  const again = await (await post('/api/games', {packId: 'server-game', player: 'Ben'})).json();
  const order = s => s.pack.episodes.flatMap(e => e.questions.flatMap(q => q.options.map(o => o.id))).join();
  assert.notEqual(order(again), order(start));

  const db = await mf.getD1Database('DB');
  const stats = await db.prepare('SELECT SUM(answered) AS n, SUM(correct) AS c FROM quiz_question_stats WHERE pack_id = ?').bind('server-game').first();
  assert.deepEqual([stats.n, stats.c], [full.questions.length, full.questions.length]);
});

test('the nightly review pulls a question three players call wrong; running games keep it', async () => {
  const pack = await uploadSample('review-pack');
  assert.equal((await studio('/api/studio/packs/review-pack', {method: 'PUT', body: JSON.stringify(pack)})).status, 200);
  const ep = pack.episodes[0];
  const answers = Object.fromEntries(ep.questions.filter(q => !q.optional).map(q => [q.id, {optionId: q.options.find(o => o.correct).id}]));
  const early = await (await post('/api/games', {packId: 'review-pack', player: 'Early'})).json();
  for (let i = 0; i < 3; i++) {
    const g = await (await post('/api/games', {packId: 'review-pack', player: `P${i}`})).json();
    const base = `/api/games/${g.gameId}/episodes/${ep.id}`;
    assert.equal((await post(`${base}/lock`, {answers})).status, 200);
    assert.equal((await post(`${base}/report`, {questionId: 'scorer', reason: 'wrong'})).status, 200);
  }
  assert.equal((await post('/api/studio/review', {})).status, 401);
  const run = await (await studio('/api/studio/review', {method: 'POST'})).json();
  assert.ok(run.pulled >= 1 && run.questions >= ep.questions.length, JSON.stringify(run));
  const stats = await (await studio('/api/studio/packs/review-pack/stats')).json();
  assert.equal(stats.episodes[ep.id].questions.scorer.review.pulled, true);
  assert.equal(stats.episodes[ep.id].questions.scorer.answered, 3);
  assert.equal(stats.episodes[ep.id].questions.teams.review.pulled, false);
  // New games skip the pulled question; a game started earlier keeps it to the end.
  const later = await (await post('/api/games', {packId: 'review-pack', player: 'Later'})).json();
  assert.deepEqual(later.pack.episodes[0].questions.map(q => q.id), ep.questions.filter(q => q.id !== 'scorer').map(q => q.id));
  const {scorer, ...rest} = answers;
  const laterLock = await (await post(`/api/games/${later.gameId}/episodes/${ep.id}/lock`, {answers: rest})).json();
  assert.deepEqual(laterLock.result.questions.map(q => q.questionId).includes('scorer'), false);
  assert.ok(early.pack.episodes[0].questions.some(q => q.id === 'scorer'));
  const earlyLock = await (await post(`/api/games/${early.gameId}/episodes/${ep.id}/lock`, {answers})).json();
  assert.ok(earlyLock.result.questions.some(q => q.questionId === 'scorer'));
  // Publishing a fixed episode makes a new version, which is back in play.
  const fixed = structuredClone(pack);
  fixed.episodes[0].reveal += ' (checked)';
  assert.equal((await studio('/api/studio/packs/review-pack', {method: 'PUT', body: JSON.stringify(fixed)})).status, 200);
  const after = await (await post('/api/games', {packId: 'review-pack', player: 'After'})).json();
  assert.ok(after.pack.episodes[0].questions.some(q => q.id === 'scorer'));
  // The Cron Trigger runs the same review: the new version gets its own rows.
  const worker = await mf.getWorker();
  await worker.scheduled({cron: '17 3 * * *'});
  const db = await mf.getD1Database('DB');
  const {n} = await db.prepare('SELECT COUNT(*) AS n FROM quiz_question_reviews WHERE pack_id = ? AND version = 2').bind('review-pack').first();
  assert.equal(n, ep.questions.length);
});

test('unknown games and packs give plain errors', async () => {
  assert.equal((await post('/api/games', {packId: 'nope'})).status, 404);
  const r = await post('/api/games/aaaaaaaaaaaaaaaaaaaaaa/episodes/x/lock', {answers: {}});
  assert.equal(r.status, 404);
  assert.match((await r.json()).error, /expired/);
});

/** A WebSocket client for a room that collects the server's messages. */
async function connect(code, hello) {
  const res = await call(`/api/rooms/${code}/ws`, {headers: {Upgrade: 'websocket'}});
  assert.equal(res.status, 101);
  const ws = res.webSocket;
  const inbox = [];
  const waiters = [];
  ws.accept();
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    inbox.push(m);
    for (const w of [...waiters]) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const client = {
    ws, inbox,
    send: m => ws.send(JSON.stringify(m)),
    next: (test = () => true) => {
      const hit = inbox.find(test);
      if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
      return new Promise((resolve, reject) => {
        const w = {test: m => { if (test(m)) { inbox.splice(inbox.indexOf(m), 1); return true; } return false; }, resolve};
        waiters.push(w);
        setTimeout(() => reject(new Error('timed out waiting for a room message')), 5000);
      });
    },
    state: test => client.next(m => m.type === 'state' && (!test || test(m.view, m))),
  };
  client.send(hello);
  return client;
}

test('a party room: join by code, wait for everyone, reveal together, record the result', async () => {
  const pack = await uploadSample('party-pack');
  assert.equal((await studio('/api/studio/packs/party-pack', {method: 'PUT', body: JSON.stringify(pack)})).status, 200);
  assert.equal((await post('/api/rooms', {packId: 'party-pack', rules: {preset: 'pub'}})).status, 400); // 18+ not confirmed
  const created = await (await post('/api/rooms', {packId: 'party-pack', rules: {preset: 'classic'}})).json();
  assert.match(created.code, /^[A-HJ-NP-Z]{4}$/);
  assert.equal(created.joinUrl, `https://quiz.test/quiz/party?code=${created.code}`);
  const qr = await call(created.qr);
  assert.equal(qr.headers.get('content-type'), 'image/svg+xml');
  assert.match(await qr.text(), /<svg/);
  assert.equal((await call('/api/rooms/ZZZZ/qr.svg')).status, 404);
  const siteQr = await call('/quiz/qr.svg');
  assert.equal(siteQr.headers.get('content-type'), 'image/svg+xml');
  assert.match(await siteQr.text(), /<svg/);

  const code = created.code;
  const bad = await connect(code, {type: 'hello', role: 'host', token: 'wrong'});
  assert.match((await bad.next(m => m.type === 'error')).message, /not the host/);
  const host = await connect(code, {type: 'hello', role: 'host', token: created.hostToken});
  await host.state(v => v.host && v.phase === 'lobby');
  const ann = await connect(code, {type: 'hello', role: 'player', name: 'Ann'});
  const annView = (await ann.state(v => v.you)).view;
  const ben = await connect(code, {type: 'hello', role: 'player', name: 'Ben'});
  await host.state(v => v.players.length === 2);

  host.send({type: 'start'});
  const {view: playing, media} = await ann.state(v => v.phase === 'answering');
  assert.match(media.redacted, /^\/media\/clips\/[a-f0-9]{64}\.mp4\?exp=\d+&sig=/);
  assert.equal(media.original, undefined);
  assert.doesNotMatch(JSON.stringify(playing), /"correct"|"facts"|bergkamp-1998.*reveal/);
  const ep = sample.episodes[0];
  const qs = playing.round.episode.questions;
  assert.deepEqual(qs.map(q => q.id), ep.questions.map(q => q.id));
  const right = Object.fromEntries(ep.questions.filter(q => !q.optional).map(q => [q.id, {optionId: q.options.find(o => o.correct).id}]));
  const wrongA = Object.fromEntries(ep.questions.filter(q => !q.optional).map(q => [q.id, {optionId: q.options.find(o => !o.correct).id}]));

  ann.send({type: 'hint', request: {type: 'fiftyFifty', questionId: 'scorer'}});
  const hinted = await ann.state(v => v.you.entry?.removed?.scorer);
  assert.equal(hinted.view.you.entry.removed.scorer.length, 2);
  // The host pauses: phones cannot lock in until it resumes.
  host.send({type: 'pause'});
  await ann.state(v => v.round?.pausedAt);
  ann.send({type: 'lock', answers: right});
  assert.match((await ann.next(m => m.type === 'error')).message, /paused/);
  ann.inbox.length = 0; // only states after the resume count below
  host.send({type: 'resume'});
  await ann.state(v => v.round.pausedAt === undefined);
  ann.send({type: 'lock', answers: right});
  await host.state(v => v.players.find(p => p.name === 'Ann').locked && v.phase === 'answering');
  ben.send({type: 'lock', answers: wrongA});
  const revealed = await host.state(v => v.phase === 'reveal');
  assert.match(revealed.media.original, /^\/media\/clips\//);
  const out = revealed.view.round.reveal;
  assert.equal(out.correct.scorer, 'dennis-bergkamp');
  const annId = annView.you.id;
  // 150 (50/50 on a 300 question) + 200 + 200 = 550, +10% for a perfect episode = 605.
  assert.equal(out.outcomes[annId].total, 605);
  assert.equal(out.picks.scorer['dennis-bergkamp'], 1);
  // After the reveal Ann reports a question; it is stored like a solo game's report.
  ann.send({type: 'report', questionId: 'scorer', reason: 'unclear'});
  assert.deepEqual((await ann.state(v => v.you.reports)).view.you.reports, {scorer: 'unclear'});
  const partyReports = await (await studio('/api/studio/packs/party-pack/stats')).json();
  assert.deepEqual(partyReports.episodes['bergkamp-1998'].questions.scorer.reports, {unclear: 1});

  // Ben's phone drops and comes back with the same name; his seat and score are kept.
  const benId = (await ben.state()).view.you?.id ?? revealed.view.players.find(p => p.name === 'Ben').id;
  ben.ws.close();
  await host.state(v => v.players.find(p => p.name === 'Ben' && !p.connected));
  const ben2 = await connect(code, {type: 'hello', role: 'player', name: 'Ben'});
  assert.equal((await ben2.state(v => v.you)).view.you.id, benId);

  // The rest of the pack: the host closes answers early on one episode.
  for (let i = 1; i < sample.episodes.length; i++) {
    host.send({type: 'next'});
    await host.state(v => v.phase === 'answering' && v.round.index === i);
    const e = sample.episodes[i];
    ann.send({type: 'lock', answers: Object.fromEntries(e.questions.filter(q => !q.optional).map(q => [q.id, {optionId: q.options.find(o => o.correct).id}]))});
    if (i === 2) {
      await host.state(v => v.players.find(p => p.name === 'Ann').locked);
      host.send({type: 'close'});
    } else ben2.send({type: 'lock', answers: Object.fromEntries(e.questions.filter(q => !q.optional).map(q => [q.id, {optionId: q.options.find(o => !o.correct).id}]))});
    await host.state(v => v.phase === 'reveal' && v.round.index === i);
  }
  host.send({type: 'next'});
  const final = await host.state(v => v.phase === 'final');
  assert.deepEqual(final.view.players.map(p => p.name), ['Ann', 'Ben']);
  assert.equal(final.view.history.length, sample.episodes.length);

  const recent = await (await call('/api/rooms/recent')).json();
  assert.equal(recent.rooms[0].code, code);
  assert.deepEqual(recent.rooms[0].players.map(p => p.name), ['Ann', 'Ben']);
  const stats = await (await mf.getD1Database('DB')).prepare("SELECT answered, correct FROM quiz_question_stats WHERE pack_id = 'party-pack' AND episode_id = 'bergkamp-1998' AND question_id = 'scorer'").first();
  assert.deepEqual(stats, {answered: 2, correct: 1});
  // A finished room takes no new players.
  const late = await connect(code, {type: 'hello', role: 'player', name: 'Late'});
  assert.match((await late.next(m => m.type === 'error')).message, /finished/);
  for (const c of [host, ann, ben2, bad, late]) try { c.ws.close(); } catch {}
});

test('studio stats report answers per question of the published versions', async () => {
  assert.equal((await call('/api/studio/packs/party-pack/stats')).status, 401);
  const d = await (await studio('/api/studio/packs/party-pack/stats')).json();
  // The party test above: Ann right and Ben wrong on the first episode's scorer.
  assert.deepEqual(d.episodes['bergkamp-1998'].questions.scorer, {answered: 2, correct: 1, reports: {unclear: 1}});
  assert.equal(d.episodes['bergkamp-1998'].version, 1);
  assert.equal((await studio('/api/studio/packs/nope/stats')).status, 404);
});
