// The online Clip Studio at /studio/ on the quiz Worker: sign in, open a local video (it stays in
// the browser), write an episode's questions, save it into an online draft (clips rendered here
// and uploaded under their hash) and publish it so it plays from /quiz/.
// Then the same on a phone-size screen with a YouTube link, this script standing in for the computer
// that downloads it. Needs the Worker running (cd cloud && npm run dev) with STUDIO_TOKEN from cloud/.dev.vars.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {chromium, devices} from 'playwright';

const baseURL = process.env.CLOUD_BASE_URL || 'http://127.0.0.1:8787';
const token = process.env.CLOUD_STUDIO_TOKEN || 'dev-token';
const suffix = Date.now().toString(36);
const packId = `online-${suffix}`;
const browser = await chromium.launch({
  channel: process.env.CLIP_BROWSER_CHANNEL || undefined,
  args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({baseURL, viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  page.setDefaultTimeout(60000);
  const errors = [], uploads = [];
  /** A request from the page itself, with its session cookie. */
  const fetchJson = path => page.evaluate(async path => { const r = await fetch(path); return {status: r.status, body: await r.json()}; }, path);
  /** Saves the selected clips from Export, then goes back to the questions. */
  const saveClips = async () => {
    await page.locator('#tabExport').click();
    await page.locator('#uSave').click();
    await page.locator('#uMessage').filter({hasText: 'Saved online-goal'}).waitFor({timeout: 120000});
    await page.locator('#tabQuiz').click();
  };
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (r.method() === 'PUT') uploads.push(new URL(r.url()).pathname); });

  await page.goto('/studio/');
  await page.locator('#engineStatus').filter({hasText: 'Online: paste a YouTube link'}).waitFor();
  assert.equal(await page.locator('#editorVersion').textContent(), (await (await page.request.get('/studio/editor-version.json')).json()).ui);

  // Sign in from the quiz panel; a wrong token is explained.
  await page.locator('#tabQuiz').click();
  await page.getByLabel('Studio token').fill('wrong');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.getByText('That studio token is not right.').waitFor();
  await page.getByLabel('Studio token').fill(token);
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.locator('#qPack').waitFor();
  const cookies = await page.context().cookies();
  assert.ok(cookies.some(c => c.name === '__Host-quiz_studio' && c.httpOnly && c.sameSite === 'Strict'), 'an HttpOnly session cookie');

  // A local MP4 made in the page; its bytes come back for the YouTube link test below: 320x240, 25 fps, 3 seconds, its grass shade new on every run
  // (clips are stored under their hash, so the same video would already be in the bucket).
  const makeVideo = async shade => Buffer.from(await page.evaluate(async shade => {
    const {muxMp4} = await import('./browser/mux.js');
    const width = 320, height = 240, fps = 25, canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d');
    const samples = [];
    let avcC = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description) avcC = new Uint8Array(meta.decoderConfig.description);
        const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
        samples.push({data, pts: chunk.timestamp, key: chunk.type === 'key'});
      },
      error: e => { throw e; },
    });
    encoder.configure({codec: 'avc1.42001f', width, height, bitrate: 1e6, framerate: fps, avc: {format: 'avc'}});
    for (let n = 0; n < 75; n++) {
      ctx.fillStyle = `rgb(40,${shade},40)`; ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#fff'; ctx.fillRect(60 + 3 * n, 80, 12, 12);
      const frame = new VideoFrame(canvas, {timestamp: Math.round(n * 1e6 / fps), duration: 40000});
      encoder.encode(frame, {keyFrame: n % 25 === 0}); frame.close();
    }
    await encoder.flush();
    const file = new File([muxMp4({width, height, fps, avcC, samples})], 'Online Fixture.mp4', {type: 'video/mp4'});
    const input = document.getElementById('file'), transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
    let binary = '';
    for (const b of new Uint8Array(await file.arrayBuffer())) binary += String.fromCharCode(b);
    return btoa(binary);
  }, shade), 'base64');
  const fixture = await makeVideo(60 + Math.floor(Math.random() * 90));
  await page.locator('#sourceTitle').filter({hasText: 'Online Fixture'}).waitFor();
  await page.waitForFunction(() => document.querySelector('#video').readyState >= 2 && !document.querySelector('#add').disabled);
  await page.locator('#start').fill('0.4');
  await page.locator('#end').fill('2.6');
  await page.locator('#add').click();
  await page.locator('#tabQuiz').click();
  await page.locator('#quizSummary').filter({hasText: 'draft'}).waitFor();

  // Write the episode. The catalog comes from the Worker.
  await page.locator('#qPack').selectOption('__new__');
  await page.getByLabel('New pack title').fill(`Online ${suffix}`);
  await page.getByText(`Saved online as draft "${packId}"`).waitFor();
  await page.getByLabel('Clip id').fill('online-goal');
  await page.getByLabel('Reveal line').fill('Dennis Bergkamp, 1998.');
  for (const [label, value] of [['Scorer', 'Dennis Bergkamp'], ['Teams (A v B)', 'Netherlands v Argentina'], ['Year', '1998']]) {
    await page.getByLabel(label, {exact: true}).fill(value);
    if (label !== 'Year') await page.getByLabel(`${label} verified`).check(); // confirming is optional
  }
  await page.getByRole('button', {name: 'Build questions from facts'}).click();
  await page.locator('[data-q="0"][data-wrong="2"]:not([value=""])').waitFor();
  await page.locator('#qNext').click();
  await page.locator('[data-q="1"][data-wrong="2"]:not([value=""])').waitFor();
  await page.locator('#qProblems:empty').waitFor({state: 'attached'});
  // No Gemini key in the dev Worker: the helper says how to set it up.
  await page.locator('[data-section="ai"] > summary').click();
  await page.locator('.quiz-ai').filter({hasText: 'GEMINI_API_KEY'}).waitFor();

  // The answer video is another part of the source, rendered in this browser like the clip.
  await page.locator('#answerOther').check();
  await page.locator('#answerStart').fill('0');
  await page.locator('#answerEnd').fill('0.8');
  await page.locator('#answerRange').filter({hasText: '0:00.00–0:00.80 (0.80 s)'}).waitFor();

  // Save: renders three clips in this browser, uploads them, records the episode in the draft.
  await saveClips();
  assert.equal(uploads.filter(p => /^\/quiz\/studio\/clips\/[a-f0-9]{64}\.mp4$/.test(p)).length, 3, 'redacted, original and extra second: ' + uploads.join(', '));
  const draft = (await fetchJson(`/quiz/studio/packs/${packId}`)).body;
  assert.deepEqual(Object.keys(draft.pack.episodes[0].media).sort(), ['glimpse', 'original', 'redacted']);
  assert.equal(draft.studio.episodes['online-goal'].sourceTitle, 'Online Fixture');
  assert.deepEqual(draft.studio.episodes['online-goal'].answer, {start: 0, end: 0.8});
  const answerSeconds = await page.evaluate(src => new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.onloadedmetadata = () => resolve(v.duration); v.onerror = () => reject(Error('the answer video does not play')); v.src = src;
  }), await page.locator('#qMessage a').filter({hasText: 'Answer video'}).getAttribute('href'));
  assert.ok(Math.abs(answerSeconds - 0.8) < 0.05, `the answer video is ${answerSeconds} s long`);
  // Saved: nothing left to save. After an edit to the text, saving uploads nothing new: the clips are already stored under their hash.
  await page.locator('#tabExport').click();
  assert.ok(await page.locator('#uSave').isDisabled());
  await page.locator('#tabQuiz').click();
  await page.getByLabel('Reveal line').fill('Dennis Bergkamp, 1998, again.');
  await saveClips();
  assert.equal(uploads.length, 3, 'nothing uploaded twice');

  // Another file as the answer: a WebM is refused with a reason and the answer stays what it was.
  await page.locator('#answerFile').setInputFiles({name: 'Replay.webm', mimeType: 'video/webm', buffer: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])});
  await page.locator('#answerProblem').filter({hasText: 'Choose an MP4 or MOV file for the answer.'}).waitFor();
  assert.ok(await page.locator('#answerOther').isChecked());
  await page.locator('#answerFile').setInputFiles({name: 'Replay.mp4', mimeType: 'video/mp4', buffer: fixture});
  await page.locator('#answerRange').filter({hasText: '0:00.00–0:03.00 (3.00 s)'}).waitFor();
  await page.locator('#answerStart').fill('1');
  await page.waitForFunction(() => document.querySelector('#answerVideo').readyState >= 2);
  // The same file again takes the place of the first and keeps the part.
  const firstUrl = await page.locator('#answerVideo').evaluate(v => v.src);
  await page.locator('#answerFile').setInputFiles({name: 'Replay.mp4', mimeType: 'video/mp4', buffer: fixture});
  await page.waitForFunction(url => { const v = document.querySelector('#answerVideo'); return v.src !== url && v.readyState >= 2; }, firstUrl);
  await page.locator('#answerRange').filter({hasText: '0:01.00–0:03.00 (2.00 s)'}).waitFor();
  assert.equal(await page.evaluate(url => fetch(url).then(() => 'open', () => 'closed'), firstUrl), 'closed', 'the replaced file is let go');
  await saveClips();
  assert.equal(uploads.length, 4, 'only the new answer was uploaded');
  assert.deepEqual((await fetchJson(`/quiz/studio/packs/${packId}`)).body.studio.episodes['online-goal'].answer, {start: 1, end: 3, file: 'Replay'});
  // After a reload the page asks for both files again and keeps the part.
  await page.reload();
  await page.locator('#file').setInputFiles({name: 'Online Fixture.mp4', mimeType: 'video/mp4', buffer: fixture});
  await page.locator('#sourceTitle').filter({hasText: 'Online Fixture'}).waitFor();
  await page.waitForFunction(() => document.querySelector('#video').readyState >= 2 && !document.querySelector('#add').disabled);
  await page.locator('#tabQuiz').click();
  await page.locator('#answerProblem').filter({hasText: 'Choose the answer video "Replay" again'}).waitFor();
  await page.locator('#qState').filter({hasText: 'Not ready to upload'}).waitFor();
  await page.locator('#answerFile').setInputFiles({name: 'Replay.mp4', mimeType: 'video/mp4', buffer: fixture});
  await page.locator('#answerRange').filter({hasText: '0:01.00–0:03.00 (2.00 s)'}).waitFor();
  await page.locator('#answerProblem').waitFor({state: 'hidden'});
  await page.locator('#qPack').selectOption(packId);

  // One command saves the edit and puts the pack online.
  await page.getByLabel('Reveal line').fill('Uploaded in one step.');
  await page.locator('#qState').filter({hasText: 'Ready to upload'}).waitFor();
  await page.locator('#tabExport').click();
  await page.locator('.export-cloud').filter({hasText: 'Quiz app: ready to upload'}).waitFor();
  await page.locator('#uUpload').click();
  await page.locator('#uMessage').filter({hasText: '1 clip online, 1 new or changed'}).waitFor({timeout: 120000});
  await page.locator('#uState').filter({hasText: 'Uploaded: players get this version'}).waitFor();
  assert.equal((await fetchJson(`/quiz/studio/packs/${packId}`)).body.pack.episodes[0].reveal, 'Uploaded in one step.');
  const listed = (await (await page.request.get('/quiz/packs.json')).json()).packs;
  assert.ok(listed.some(p => p.id === packId && p.episodes === 1 && p.questions === 3), JSON.stringify(listed));

  // The sign-in ends before an upload: the page asks for it again and keeps the video, the clip and the edit.
  await page.locator('#tabQuiz').click();
  await page.getByLabel('Reveal line').fill('Edited while signed out.');
  await page.context().clearCookies();
  await page.locator('#tabExport').click();
  await page.locator('#uUpload').click();
  await page.locator('#uSignIn').click();
  await page.getByText('Your sign-in has ended. Sign in again, then upload again in Export').waitFor();
  await page.locator('#qToken').fill(token);
  await page.locator('#qSignIn button[type="submit"]').click();
  await page.locator('#qState').filter({hasText: 'Ready to upload'}).waitFor();
  assert.equal(await page.getByLabel('Reveal line').inputValue(), 'Edited while signed out.');
  await page.locator('#tabExport').click();
  await page.locator('#uUpload').click();
  await page.locator('#uMessage').filter({hasText: '1 clip online, 1 new or changed'}).waitFor({timeout: 120000});

  // On a phone: a YouTube link, downloaded by the author's computer.
  const computer = async (path, init = {}) => {
    const r = await fetch(`${baseURL}/api/studio/imports${path}`, {method: 'POST', ...init, headers: {authorization: `Bearer ${token}`, ...init.headers}});
    assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`);
    return r.json();
  };
  const videoId = `T${suffix}`.padEnd(11, '_').slice(0, 11), link = `https://youtu.be/${videoId}?si=share`;
  const phoneContext = await browser.newContext({...devices['iPhone 15'], baseURL, reducedMotion: 'reduce'});
  // Like Safari on an iPhone: no frame is announced until the video plays or seeks.
  await phoneContext.addInitScript(() => {
    window.addEventListener('loadeddata', e => e.stopImmediatePropagation(), true);
    delete HTMLVideoElement.prototype.requestVideoFrameCallback;
  });
  const phone = await phoneContext.newPage();
  phone.setDefaultTimeout(60000);
  phone.on('pageerror', e => errors.push(e.message));
  await phone.goto('/studio/');
  await phone.locator('#engineStatus').filter({hasText: 'Online: paste a YouTube link'}).waitFor();
  await phone.locator('#url').fill(link);
  await phone.locator('#authorized').check();
  await phone.locator('#load').click();
  // Not signed in yet: the page says so and leads to the sign-in field.
  await phone.locator('#importStatus').filter({hasText: 'Sign in under Quiz questions'}).waitFor({state: 'attached'});
  await phone.getByText('Sign in to import YouTube links').waitFor();
  // The phone has no token: it shows a code, which the computer approves with the real script.
  await phone.getByRole('button', {name: 'Sign in with a code'}).click();
  const code = await phone.locator('.quiz-code strong').textContent();
  if (process.env.SHOTS) await phone.screenshot({path: `${process.env.SHOTS}/phone-code.png`});
  await phone.reload();
  await phone.locator('#tabQuiz').click();
  assert.equal(await phone.locator('.quiz-code strong').textContent(), code, 'a reload keeps the code');
  const approved = execFileSync(process.env.PYTHON || 'python', [fileURLToPath(new URL('../clip-studio/approve_login.py', import.meta.url)), code],
    {encoding: 'utf8', env: {...process.env, QUIZ_CLOUD_URL: baseURL, QUIZ_CLOUD_TOKEN: token}});
  assert.match(approved, /Approved/);
  await phone.locator('#qPack').waitFor();
  await phone.locator('#tabImport').click();
  await phone.locator('#url').fill(link);
  await phone.locator('#authorized').check();
  await phone.locator('#load').click();
  await phone.locator('#linkStatus').filter({hasText: /Waiting for your computer|Your computer is not connected/}).waitFor();
  const task = (await computer('/claim')).import;
  assert.equal(task.url, `https://www.youtube.com/watch?v=${videoId}`);
  await computer(`/${task.id}`, {headers: {'content-type': 'application/json'}, body: JSON.stringify({phase: 'Downloading YouTube video', percent: 40})});
  await phone.locator('#linkStatus').filter({hasText: 'Downloading YouTube video · on your computer'}).waitFor();
  if (process.env.SHOTS) await phone.screenshot({path: `${process.env.SHOTS}/phone-link.png`});
  // The phone may close the page meanwhile; it finds the link again and opens the video by itself.
  await phone.reload();
  await phone.locator('#linkStatus').filter({hasText: 'on your computer'}).waitFor();
  await computer(`/${task.id}/video?title=Phone%20Goals`, {method: 'PUT', body: fixture});
  await phone.locator('#sourceTitle').filter({hasText: 'Phone Goals'}).waitFor();
  await phone.waitForFunction(() => document.querySelector('#video').readyState >= 2 && !document.querySelector('#add').disabled);
  assert.equal(await phone.locator('#linkPanel').isVisible(), false);
  if (process.env.SHOTS) await phone.screenshot({path: `${process.env.SHOTS}/phone-open.png`});
  // The picture on screen: the brightness of the filtered preview, or null while it is hidden.
  const picture = () => phone.evaluate(() => {
    const look = document.querySelector('#look');
    if (look.hidden) return null;
    const c = new OffscreenCanvas(8, 8), x = c.getContext('2d');
    x.drawImage(look, 0, 0, 8, 8);
    return [...x.getImageData(1, 6, 1, 1).data].slice(0, 3).join();
  });
  await phone.locator('#filter').evaluate(el => { el.value = 'gray'; el.dispatchEvent(new Event('change')); });
  await phone.waitForFunction(() => !document.querySelector('#look').hidden);
  const firstPicture = await picture();
  // A second link: nothing was kept from the first video, so the new one opens by itself and shows.
  const secondId = `U${suffix}`.padEnd(11, '_').slice(0, 11), brighter = await makeVideo(250);
  await phone.locator('#tabImport').click();
  await phone.locator('#url').fill(`https://youtu.be/${secondId}`);
  await phone.locator('#authorized').check();
  // The panel opens before the request is stored, so wait for the answer: only then can the computer claim it.
  const stored = phone.waitForResponse(r => new URL(r.url()).pathname === '/quiz/studio/imports' && r.request().method() === 'POST');
  await phone.locator('#load').click();
  assert.equal((await stored).status(), 200);
  await phone.locator('#linkStatus').waitFor();
  const second = (await computer('/claim')).import;
  await computer(`/${second.id}/video?title=Second%20Goals`, {method: 'PUT', body: brighter});
  await phone.locator('#sourceTitle').filter({hasText: 'Second Goals'}).waitFor();
  await phone.waitForFunction(() => !document.querySelector('#look').hidden && !document.querySelector('#add').disabled);
  assert.notEqual(await picture(), firstPicture, 'the picture is of the new video');
  // With an episode kept, the first link again (still in the cloud) asks before replacing the video.
  await phone.locator('#add').click();
  await phone.locator('#tabImport').click();
  await phone.locator('#url').fill(link);
  await phone.locator('#authorized').check();
  await phone.locator('#load').click();
  await phone.locator('#linkOpen').waitFor();
  assert.match(await phone.locator('#sourceTitle').textContent(), /Second Goals/);
  if (process.env.SHOTS) await phone.screenshot({path: `${process.env.SHOTS}/phone-ready.png`});
  await phone.locator('#linkCancel').click();
  assert.equal(await phone.locator('#linkPanel').isVisible(), false);
  await phoneContext.close();

  // Sign out: the panel asks to sign in again.
  await page.locator('#tabQuiz').click();
  await page.getByLabel('Account').click();
  await page.getByRole('button', {name: 'Sign out'}).click();
  await page.getByLabel('Studio token').waitFor();
  assert.equal((await fetchJson('/quiz/studio/catalog')).status, 401);
  assert.deepEqual(errors, []);
  console.log('Online Clip Studio test passed');
} finally {
  await browser.close();
}
