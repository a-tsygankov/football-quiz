// The online Clip Studio's server side: sign-in, catalog, Wikidata, the AI helper, draft packs and publishing.
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {Miniflare} from 'miniflare';

const root = new URL('../', import.meta.url);
const sampleDir = new URL('../../quiz-arena/packs/sample-classics/', import.meta.url);
const sample = JSON.parse(readFileSync(new URL('pack.json', sampleDir), 'utf8'));
const TOKEN = 'studio-test-token';
const ORIGIN = 'https://quiz.test';
const sha = buf => createHash('sha256').update(buf).digest('hex');
let mf;
let session = '';
/** What the fake Gemini and Wikidata saw, and what Gemini answers next. */
const outbound = {gemini: [], wikidata: [], reply: '{}'};

const call = (path, init = {}) => mf.dispatchFetch(`${ORIGIN}${path}`, init);
/** A signed-in browser: the session cookie, and Origin on changes, as a page on this site sends. */
const studio = (path, init = {}) => call(path, {...init, headers: {cookie: session, ...(init.method && init.method !== 'GET' && init.method !== 'HEAD' ? {origin: ORIGIN} : {}), ...(init.headers ?? {})}});
const send = (path, body, method = 'POST') => studio(path, {method, headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});

function fakeOutbound(request) {
  const url = new URL(request.url);
  if (url.hostname === 'generativelanguage.googleapis.com') {
    return request.json().then(body => {
      outbound.gemini.push({url: request.url, key: request.headers.get('x-goog-api-key'), body});
      return Response.json({modelVersion: 'gemini-3.8-flash-001', candidates: [{finishReason: 'STOP', content: {parts: [{text: outbound.reply}]}}]});
    });
  }
  if (url.hostname === 'www.wikidata.org') {
    outbound.wikidata.push({url: request.url, agent: request.headers.get('user-agent')});
    const p = url.searchParams;
    if (p.get('action') === 'wbsearchentities') return Response.json({search: [{id: 'Q9', description: 'film'}, {id: 'Q100', description: 'Dutch association football player'}]});
    const claim = (id, q) => ({mainsnak: {datavalue: {value: {id}}}, ...(q ? {qualifiers: q} : {})});
    const time = t => [{datavalue: {value: {time: t}}}];
    const all = {
      Q100: {labels: {en: {value: 'Test Winger'}}, aliases: {en: [{value: 'T. Winger'}]}, sitelinks: Object.fromEntries([...Array(45)].map((_, i) => [`w${i}`, {}])),
        claims: {P106: [claim('Q937857')], P1532: [claim('Q55')], P413: [claim('Q1')], P569: [{mainsnak: {datavalue: {value: {time: '+1990-01-01T00:00:00Z'}}}}],
          P54: [claim('Q200', {P580: time('+2010-00-00T00:00:00Z'), P582: time('+2016-00-00T00:00:00Z')}), claim('Q201', {P580: time('+2016-00-00T00:00:00Z')})]}},
      Q55: {labels: {en: {value: 'Netherlands'}}}, Q1: {labels: {en: {value: 'winger'}}},
      Q200: {labels: {en: {value: 'Test City F.C.'}}}, Q201: {labels: {en: {value: 'Test City U21'}}},
    };
    const ids = (p.get('ids') ?? '').split('|');
    return Response.json({entities: Object.fromEntries(ids.filter(id => all[id]).map(id => [id, all[id]]))});
  }
  return new Response('not faked', {status: 599});
}

before(async () => {
  mf = new Miniflare({
    name: 'football-quiz',
    modules: true,
    scriptPath: new URL('dist/index.js', root).pathname,
    compatibilityDate: '2026-08-01',
    d1Databases: {DB: 'studio-db'},
    r2Buckets: ['CLIPS'],
    durableObjects: {ROOMS: {className: 'Room', useSQLite: true}},
    bindings: {STUDIO_TOKEN: TOKEN, MEDIA_SECRET: 'media-secret-for-tests', GEMINI_API_KEY: 'AIza-test'},
    serviceBindings: {ASSETS: () => new Response('static asset', {headers: {'content-type': 'text/plain'}})},
    outboundService: fakeOutbound,
  });
  const db = await mf.getD1Database('DB');
  for (const file of readdirSync(new URL('migrations/', root)).sort()) {
    const sql = readFileSync(new URL(`migrations/${file}`, root), 'utf8').replace(/--.*$/gm, '');
    for (const stmt of sql.split(';').map(s => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  }
});
after(() => mf?.dispose());

test('the editor version and its quiet progress route', async () => {
  const editor = readFileSync(new URL('../../clip-studio/app.py', import.meta.url), 'utf8').match(/^EDITOR_VERSION = '([^']+)'/m)[1];
  assert.deepEqual(await (await call('/studio/editor-version.json')).json(), {ui: editor});
  assert.equal((await call('/studio/progress/abc')).status, 404);
  assert.equal((await call('/studio', {redirect: 'manual'})).headers.get('location'), `${ORIGIN}/studio/`);
  assert.deepEqual((await (await call('/api/health')).json()).schema, {expected: 7, applied: 7});
});

test('sign-in exchanges the token for a session cookie; changes need this site as Origin', async () => {
  assert.deepEqual(await (await call('/quiz/studio/session')).json(), {configured: true, signedIn: false});
  assert.equal((await call('/quiz/studio/catalog')).status, 401);
  const post = (token, origin = ORIGIN) => call('/quiz/studio/session', {method: 'POST', headers: {'content-type': 'application/json', ...(origin ? {origin} : {})}, body: JSON.stringify({token})});
  assert.equal((await post('wrong')).status, 401);
  assert.equal((await post(TOKEN, 'https://evil.test')).status, 403);
  assert.equal((await post(TOKEN, null)).status, 403);
  const ok = await post(TOKEN);
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /^__Host-quiz_studio=\d+\.[\w-]+; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
  session = cookie.split(';')[0];
  assert.deepEqual(await (await studio('/quiz/studio/session')).json(), {configured: true, signedIn: true});
  // A forged or expired session is refused.
  const [, sig] = session.split('.');
  assert.equal((await call('/quiz/studio/catalog', {headers: {cookie: `__Host-quiz_studio=9999999999.${sig}`}})).status, 401);
  assert.equal((await call('/quiz/studio/catalog', {headers: {cookie: `__Host-quiz_studio=1.${sig}`}})).status, 401);
  // A change without Origin (a cross-site form, an old browser) is refused even with the cookie.
  assert.equal((await call('/quiz/studio/catalog/lookup', {method: 'POST', headers: {cookie: session}, body: '{}'})).status, 403);
  // Clip Studio's local publisher keeps using the bearer token.
  assert.equal((await call('/quiz/studio/ai', {headers: {authorization: `Bearer ${TOKEN}`}})).status, 200);
});

test('signing in with a code that the computer approves', async () => {
  const post = (path, body, headers = {origin: ORIGIN}) => call(path, {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)});
  const pc = {authorization: `Bearer ${TOKEN}`};
  assert.equal((await post('/quiz/studio/session/code', {}, {origin: 'https://evil.test'})).status, 403);
  const {code, secret, expiresIn} = await (await post('/quiz/studio/session/code', {})).json();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(expiresIn, 600);
  const finish = s => post('/quiz/studio/session/code/finish', {secret: s});
  const waiting = await finish(secret);
  assert.deepEqual([await waiting.json(), waiting.headers.get('set-cookie')], [{signedIn: false}, null]);
  // Only the computer's token approves, and the code itself is not the secret.
  assert.equal((await post('/api/studio/session/approve', {code})).status, 401);
  assert.equal((await post('/api/studio/session/approve', {code: 'AAAA-AAAA'}, pc)).status, 404);
  assert.equal((await post('/api/studio/session/approve', {code: ` ${code.toLowerCase()}`}, pc)).status, 200);
  assert.equal((await finish(code)).status, 404);
  assert.equal((await finish(undefined)).status, 404);
  const done = await finish(secret);
  assert.deepEqual(await done.json(), {signedIn: true});
  const cookie = done.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/quiz/studio/ai', {headers: {cookie}})).status, 200);
  assert.equal((await finish(secret)).status, 404, 'a code signs in once');
  // Expired codes neither get approved nor sign in.
  const old = await (await post('/quiz/studio/session/code', {})).json();
  const db = await mf.getD1Database('DB');
  await post('/api/studio/session/approve', {code: old.code}, pc);
  await db.prepare('UPDATE quiz_studio_logins SET created_at = ?').bind(new Date(Date.now() - 11 * 60000).toISOString()).run();
  assert.equal((await finish(old.secret)).status, 404);
  assert.equal((await post('/api/studio/session/approve', {code: old.code}, pc)).status, 404);
  // Codes cannot pile up without end.
  let status = 200;
  for (let i = 0; i < 51; i++) status = (await post('/quiz/studio/session/code', {})).status;
  assert.equal(status, 429);
  await db.prepare('DELETE FROM quiz_studio_logins').run();
});

test('catalog: the seed plus players found on Wikidata', async () => {
  const before = await (await studio('/quiz/studio/catalog')).json();
  assert.ok(before.entities.length > 100);
  assert.equal(before.rules.format, 'football-quiz/distractor-rules');
  const r = await send('/quiz/studio/catalog/lookup', {name: 'Test Winger', type: 'player'});
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.added, 1);
  assert.deepEqual({name: d.entity.name, position: d.entity.position, nationality: d.entity.nationality, active: d.entity.active, teams: d.entity.teams.map(t => t.name), fame: d.entity.fame},
    {name: 'Test Winger', position: 'FW', nationality: 'Netherlands', active: [2010, 2016], teams: ['Test City'], fame: 4});
  assert.match(outbound.wikidata[0].agent, /^FootballQuizStudio\//);
  const after = await (await studio('/quiz/studio/catalog')).json();
  assert.equal(after.entities.at(-1).name, 'Test Winger');
  // A second lookup finds it in the catalog without asking Wikidata.
  const calls = outbound.wikidata.length;
  assert.equal((await (await send('/quiz/studio/catalog/lookup', {name: 't. winger', type: 'player'})).json()).added, 0);
  assert.equal(outbound.wikidata.length, calls);
  assert.equal((await send('/quiz/studio/catalog/lookup', {name: '', type: 'player'})).status, 400);
});

test('the AI helper asks Gemini with the shared instructions and checks the answer', async () => {
  assert.deepEqual(await (await studio('/quiz/studio/ai')).json(), {provider: 'gemini', label: 'Gemini', available: true, model: 'gemini-3.8-flash'});
  outbound.reply = JSON.stringify({options: [{label: '2002', why: 'next World Cup'}, {label: '1998', why: 'the answer'}, {label: '3000', why: 'future'}], concerns: [{label: '1994', why: 'too early'}]});
  const body = {kind: 'year', facts: [{kind: 'year', value: '1998'}], questions: [{kind: 'year', prompt: 'Which year?', options: ['1998', '1994']}],
    pool: {open: true, candidates: [{label: '1994', about: 'tournament cycle'}]}, count: 2};
  const r = await send('/quiz/studio/ai/options', body);
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.deepEqual(d.options, [{label: '2002', why: 'next World Cup', inPool: false}]);
  assert.deepEqual(d.concerns, [{label: '1994', why: 'too early'}]);
  const sent = outbound.gemini.at(-1);
  assert.equal(sent.key, 'AIza-test');
  assert.ok(!sent.url.includes('AIza'));
  assert.match(sent.url, /\/models\/gemini-3\.8-flash:generateContent$/);
  assert.match(sent.body.systemInstruction.parts[0].text, /as famous as the correct answer/);
  assert.match(sent.body.contents[0].parts[0].text, /The correct answer is: 1998/);
  assert.equal(sent.body.generationConfig.responseJsonSchema.properties.options.items.properties.label.type, 'string');

  outbound.reply = JSON.stringify({eventType: 'save', facts: [{kind: 'year', value: '1998', confidence: 'high', evidence: 'scoreboard'}], intro: 'x', reveal: 'y', prompts: [],
    picks: [{kind: 'scorer', options: [{label: 'Marc Overmars', why: 'Dutch winger'}, {label: 'Dennis Bergkamp', why: 'answer'}]}], notes: ''});
  const frames = [{t: 1, data: '/9j/' + 'A'.repeat(40)}];
  const s = await send('/quiz/studio/ai/suggest', {sourceTitle: 'Best Goals', eventType: 'goal', eventChosen: false, facts: [{kind: 'scorer', value: 'Dennis Bergkamp'}], questions: [{kind: 'scorer', prompt: 'Who scored?'}],
    pools: {scorer: {open: false, candidates: [{label: 'Marc Overmars'}]}}, start: 1, end: 3, frames});
  const sd = await s.json();
  assert.equal(s.status, 200, JSON.stringify(sd));
  assert.deepEqual(sd.picks[0].labels, ['Marc Overmars']);
  assert.equal(sd.eventType, 'save');
  assert.match(outbound.gemini.at(-1).body.contents[0].parts.at(-1).text, /Event type: goal \(the form's default/);
  assert.equal(outbound.gemini.at(-1).body.contents[0].parts[0].inlineData.mimeType, 'image/jpeg');
  assert.equal((await send('/quiz/studio/ai/suggest', {frames: [{t: 1, data: 'not-a-jpeg'}]})).status, 400);
  assert.equal((await send('/quiz/studio/ai/options', {...body, facts: []})).status, 400);
});

/** Uploads a clip as the editor does: HEAD first, then PUT under its hash. */
async function upload(data) {
  const key = `clips/${sha(data)}.mp4`;
  if ((await studio(`/quiz/studio/${key}`, {method: 'HEAD'})).status === 404) {
    const r = await studio(`/quiz/studio/${key}`, {method: 'PUT', body: data});
    assert.equal(r.status, 200, await r.text());
  }
  return key;
}

function onlineEpisode(id) {
  const ep = structuredClone(sample.episodes[0]);
  ep.id = id;
  delete ep.media;
  return ep;
}
const render = {id: 'browser-1', start: 1, end: 4, crop: [0, 0, 0, 0], filter: 'night', hideCaptions: true, resolution: 'original'};

test('episodes are saved into an online draft, then published and played', async () => {
  const media = sample.episodes[0].media;
  const clips = {
    redacted: await upload(readFileSync(new URL(media.redacted, sampleDir))),
    original: await upload(readFileSync(new URL(media.original, sampleDir))),
  };
  const meta = {id: 'online-pack', title: 'Online pack'};
  // The check runs before rendering and needs no clips.
  assert.deepEqual(await (await send('/quiz/studio/episodes?job=x', {pack: meta, episode: onlineEpisode('first-goal'), render, check: true})).json(), {ok: true});
  const bad = await send('/quiz/studio/episodes', {pack: meta, episode: {...onlineEpisode('first-goal'), questions: []}, render, check: true});
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /not valid yet: clip "first-goal"\.questions.*Open the clip in Quiz questions/);
  assert.equal((await send('/quiz/studio/episodes', {pack: meta, episode: onlineEpisode('first-goal'), render, clips: {redacted: clips.redacted, original: `clips/${'1'.repeat(64)}.mp4`}})).status, 400);
  const masks = [{x: 1, y: 80, w: 30, h: 10, start: 1, end: 4, questionId: 'scorer'}];
  const saved = await send('/quiz/studio/episodes', {pack: meta, episode: onlineEpisode('first-goal'), render, clips, masks, sourceTitle: 'Best Goals', answer: {start: 40, end: 52.5}});
  const sd = await saved.json();
  assert.equal(saved.status, 200, JSON.stringify(sd));
  assert.equal(sd.episodes, 1);
  assert.match(sd.redacted, /^\/media\/clips\/[a-f0-9]{64}\.mp4\?exp=\d+&sig=/);
  // An answer from another file is stored with the file's name; the browser's id for it means nothing later.
  await send('/quiz/studio/episodes', {pack: meta, episode: onlineEpisode('second-goal'), render, clips, answer: {start: 0, end: 5, file: 'Replay', source: 'local-1'}});
  const replay = (await (await studio('/quiz/studio/packs/online-pack')).json()).studio.episodes['second-goal'];
  assert.deepEqual(replay.answer, {start: 0, end: 5, file: 'Replay'});
  await send('/quiz/studio/episodes', {pack: meta, episode: onlineEpisode('second-goal'), render, clips});

  const packs = (await (await studio('/quiz/studio/packs')).json()).packs;
  assert.deepEqual(packs.find(p => p.id === 'online-pack'), {id: 'online-pack', title: 'Online pack', episodes: 2});
  const draft = await (await studio('/quiz/studio/packs/online-pack')).json();
  assert.deepEqual(draft.pack.episodes.map(e => e.id), ['first-goal', 'second-goal']);
  assert.deepEqual(draft.studio.episodes['first-goal'].masks, masks);
  assert.equal(draft.studio.episodes['first-goal'].sourceTitle, 'Best Goals');
  assert.deepEqual(draft.studio.episodes['first-goal'].answer, {start: 40, end: 52.5});
  assert.equal('answer' in draft.studio.episodes['second-goal'], false);
  assert.equal((await send('/quiz/studio/episodes', {pack: meta, episode: onlineEpisode('first-goal'), render, clips, answer: {start: 9, end: 9}})).status, 400);
  // Not public until published.
  assert.ok(!(await (await call('/quiz/packs.json')).json()).packs.some(p => p.id === 'online-pack'));

  const pub = await send('/quiz/studio/packs/online-pack/publish', {});
  const pd = await pub.json();
  assert.equal(pub.status, 200, JSON.stringify(pd));
  assert.deepEqual(pd.episodes.map(e => [e.id, e.version, e.changed]), [['first-goal', 1, true], ['second-goal', 1, true]]);
  assert.equal(pd.url, `${ORIGIN}/quiz/`);
  assert.ok((await (await call('/quiz/packs.json')).json()).packs.some(p => p.id === 'online-pack' && p.episodes === 2));
  const game = await (await call('/api/games', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({packId: 'online-pack'})})).json();
  assert.equal(game.pack.episodes.length, 2);
  // Publishing again with no change keeps the versions.
  assert.ok((await (await send('/quiz/studio/packs/online-pack/publish', {})).json()).episodes.every(e => e.version === 1 && !e.changed));
  assert.equal((await studio('/quiz/studio/packs/online-pack/stats')).status, 200);
});

test('a clip with unconfirmed facts goes online, and the database says which facts they are', async () => {
  const media = sample.episodes[0].media, meta = {id: 'unconfirmed-pack', title: 'Unconfirmed pack'};
  const clips = {redacted: await upload(readFileSync(new URL(media.redacted, sampleDir))), original: await upload(readFileSync(new URL(media.original, sampleDir)))};
  const episode = onlineEpisode('unsure-goal');
  episode.facts[0].verified = false;
  const saved = await send('/quiz/studio/episodes', {pack: meta, episode, render, clips});
  assert.equal(saved.status, 200, await saved.text());
  assert.equal((await send('/quiz/studio/packs/unconfirmed-pack/publish', {})).status, 200);
  const game = await call('/api/games', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({packId: 'unconfirmed-pack'})});
  assert.equal(game.status, 200, await game.text());
  // The query in cloud/README.md, for the live version of each clip.
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const sql = readme.match(/```sql\n([\s\S]*?)```/)[1];
  const db = await mf.getD1Database('DB');
  const {results} = await db.prepare(sql).all();
  assert.deepEqual(results, [{pack: 'unconfirmed-pack', clip: 'unsure-goal', fact: episode.facts[0].kind, value: String(episode.facts[0].value)}]);
});

test('a pack published from the local studio opens online and keeps its episodes when one is added', async () => {
  const pack = structuredClone(sample);
  pack.id = 'local-pack';
  for (const ep of pack.episodes) {
    for (const which of ['redacted', 'original', 'glimpse']) if (ep.media[which]) ep.media[which] = await upload(readFileSync(new URL(ep.media[which], sampleDir)));
  }
  const put = await call('/api/studio/packs/local-pack', {method: 'PUT', headers: {authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json'}, body: JSON.stringify(pack)});
  assert.equal(put.status, 200, await put.text());
  const opened = await (await studio('/quiz/studio/packs/local-pack')).json();
  assert.deepEqual(opened.pack.episodes.map(e => e.id), pack.episodes.map(e => e.id));
  assert.equal((await send('/quiz/studio/packs/local-pack/publish', {})).status, 400);
  const clips = {redacted: pack.episodes[0].media.redacted, original: pack.episodes[0].media.original, glimpse: pack.episodes[0].media.glimpse ?? pack.episodes[0].media.original};
  const r = await send('/quiz/studio/episodes', {pack: {id: 'local-pack', title: pack.title}, episode: onlineEpisode('added-online'), render, clips});
  assert.equal(r.status, 200, await r.text());
  const pd = await (await send('/quiz/studio/packs/local-pack/publish', {})).json();
  assert.deepEqual(pd.episodes.map(e => [e.id, e.changed]), [...pack.episodes.map(e => [e.id, false]), ['added-online', true]]);
});

test('a YouTube link sent from the phone is downloaded by the computer and opened by the phone', async () => {
  const pc = (path, init = {}) => call(path, {...init, headers: {authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {})}});
  const post = (path, body = {}) => pc(path, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  const read = async r => ({status: r.status, body: await r.json()});
  // Only one video's YouTube link, with permission, from a signed-in studio.
  for (const url of ['https://example.com/watch?v=Fk1YTBFFftM', 'http://youtu.be/Fk1YTBFFftM', 'https://www.youtube.com/playlist?list=PL1', 'https://youtu.be.evil.test/Fk1YTBFFftM', 'https://a@youtu.be/Fk1YTBFFftM', 'nonsense', null])
    assert.equal((await send('/quiz/studio/imports', {url, authorized: true})).status, 400, String(url));
  assert.equal((await send('/quiz/studio/imports', {url: 'https://youtu.be/Fk1YTBFFftM'})).status, 400);
  assert.equal((await call('/quiz/studio/imports', {method: 'POST', headers: {origin: ORIGIN}, body: '{}'})).status, 401);
  assert.equal((await call('/api/studio/imports/claim', {method: 'POST'})).status, 401);

  const sent = await read(await send('/quiz/studio/imports', {url: 'https://youtu.be/Fk1YTBFFftM?si=share', authorized: true}));
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.deepEqual([sent.body.url, sent.body.status, sent.body.computerOnline], ['https://www.youtube.com/watch?v=Fk1YTBFFftM', 'queued', false]);
  const id = sent.body.id;
  for (const url of ['https://m.youtube.com/watch?v=Fk1YTBFFftM&t=3', 'https://youtube.com/shorts/Fk1YTBFFftM?feature=share', 'https://www.youtube.com/live/Fk1YTBFFftM'])
    assert.equal((await read(await send('/quiz/studio/imports', {url, authorized: true}))).body.id, id, 'the same video is one import');
  assert.equal((await studio(`/quiz/studio/imports/${id}/video`)).status, 404);

  assert.deepEqual((await read(await post('/api/studio/imports/claim'))).body.import, {id, url: 'https://www.youtube.com/watch?v=Fk1YTBFFftM'});
  assert.equal((await read(await post('/api/studio/imports/claim'))).body.import, null, 'handed out once');
  assert.equal((await post(`/api/studio/imports/${id}`, {phase: 'Downloading YouTube video', percent: 40})).status, 200);
  const working = (await read(await studio(`/quiz/studio/imports/${id}`))).body;
  assert.deepEqual([working.status, working.phase, working.percent, working.computerOnline], ['working', 'Downloading YouTube video', 40, true]);

  const video = Buffer.from('a downloaded video');
  const put = target => pc(`/api/studio/imports/${target}/video?title=${encodeURIComponent('Top 5 – Tore')}`, {method: 'PUT', headers: {'content-length': String(video.length)}, body: video});
  assert.equal((await put(id)).status, 200);
  const ready = (await read(await studio(`/quiz/studio/imports/${id}`))).body;
  assert.deepEqual([ready.status, ready.title, ready.size], ['ready', 'Top 5 – Tore', video.length]);
  const opened = await studio(`/quiz/studio/imports/${id}/video`);
  assert.equal(opened.headers.get('content-length'), String(video.length));
  assert.deepEqual(Buffer.from(await opened.arrayBuffer()), video);
  assert.equal((await call(`/quiz/studio/imports/${id}/video`)).status, 401, 'not public');
  assert.equal((await put(id)).status, 409, 'a finished import is not replaced');

  // Cancelling deletes the video and stops the computer.
  assert.equal((await studio(`/quiz/studio/imports/${id}`, {method: 'DELETE'})).status, 200);
  const bucket = await mf.getR2Bucket('CLIPS');
  assert.equal(await bucket.head(`sources/${id}.mp4`), null);
  assert.equal((await studio(`/quiz/studio/imports/${id}`)).status, 404);
  assert.equal((await post(`/api/studio/imports/${id}`, {phase: 'x'})).status, 404);

  // A failed download says why, and the same link can be tried again.
  const again = async () => (await read(await send('/quiz/studio/imports', {url: 'https://youtu.be/Fk1YTBFFftM', authorized: true}))).body.id;
  const second = await again();
  await post('/api/studio/imports/claim');
  await post(`/api/studio/imports/${second}`, {error: 'Video exceeds five minutes'});
  const failed = (await read(await studio(`/quiz/studio/imports/${second}`))).body;
  assert.deepEqual([failed.status, failed.error], ['failed', 'Video exceeds five minutes']);
  const third = await again();
  assert.notEqual(third, second);

  // A computer that went away: the link is handed out again. A day later everything is gone.
  const db = await mf.getD1Database('DB');
  await post('/api/studio/imports/claim');
  await db.prepare('UPDATE quiz_studio_imports SET updated_at = ? WHERE id = ?').bind(new Date(Date.now() - 11 * 60000).toISOString(), third).run();
  assert.equal((await read(await post('/api/studio/imports/claim'))).body.import.id, third);
  assert.equal((await put(third)).status, 200);
  await db.prepare('UPDATE quiz_studio_imports SET updated_at = ?').bind(new Date(Date.now() - 25 * 3600000).toISOString()).run();
  await send('/quiz/studio/imports', {url: 'https://youtu.be/AAAAAAAAAAA', authorized: true});
  assert.equal((await studio(`/quiz/studio/imports/${third}`)).status, 404);
  assert.equal(await bucket.head(`sources/${third}.mp4`), null);
});

test('signing out ends the session', async () => {
  const r = await studio('/quiz/studio/session', {method: 'DELETE'});
  assert.match(r.headers.get('set-cookie'), /^__Host-quiz_studio=; Max-Age=0/);
});
