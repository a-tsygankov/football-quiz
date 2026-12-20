// The online Clip Studio at /studio/ on the quiz Worker: sign in, open a local video (it stays in
// the browser), write an episode's questions, save it into an online draft (clips rendered here
// and uploaded under their hash) and publish it so it plays from /quiz/.
// Needs the Worker running (cd cloud && npm run dev) with STUDIO_TOKEN from cloud/.dev.vars.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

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
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (r.method() === 'PUT') uploads.push(new URL(r.url()).pathname); });

  await page.goto('/studio/');
  await page.locator('#engineStatus').filter({hasText: 'Online: open an MP4 or MOV file'}).waitFor();
  assert.equal(await page.locator('#url').isVisible(), false, 'no YouTube import online');
  assert.equal(await page.locator('#editorVersion').textContent(), (await (await page.request.get('/studio/editor-version.json')).json()).ui);

  // Sign in from the quiz panel; a wrong token is explained.
  await page.locator('#quizPanel summary').click();
  await page.getByLabel('Studio token').fill('wrong');
  await page.getByRole('button', {name: 'Sign in'}).click();
  await page.getByText('That studio token is not right.').waitFor();
  await page.getByLabel('Studio token').fill(token);
  await page.getByRole('button', {name: 'Sign in'}).click();
  await page.locator('#qPack').waitFor();
  const cookies = await page.context().cookies();
  assert.ok(cookies.some(c => c.name === '__Host-quiz_studio' && c.httpOnly && c.sameSite === 'Strict'), 'an HttpOnly session cookie');

  // A local MP4 made in the page: 320x240, 25 fps, 3 seconds, its grass shade new on every run
  // (clips are stored under their hash, so the same video would already be in the bucket).
  await page.evaluate(async shade => {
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
    const input = document.getElementById('file'), transfer = new DataTransfer();
    transfer.items.add(new File([muxMp4({width, height, fps, avcC, samples})], 'Online Fixture.mp4', {type: 'video/mp4'}));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  }, 60 + Math.floor(Math.random() * 150));
  await page.locator('#sourceTitle').filter({hasText: 'Online Fixture'}).waitFor();
  await page.waitForFunction(() => document.querySelector('#video').readyState >= 2 && !document.querySelector('#add').disabled);
  await page.locator('#start').fill('0.4');
  await page.locator('#end').fill('2.6');
  await page.locator('#add').click();
  await page.locator('#quizSummary').filter({hasText: 'draft'}).waitFor();

  // Write the episode. The catalog comes from the Worker.
  await page.locator('#qPack').selectOption('__new__');
  await page.getByLabel('New pack title').fill(`Online ${suffix}`);
  await page.getByText(`Saved online as draft "${packId}"`).waitFor();
  await page.getByLabel('Episode id').fill('online-goal');
  await page.getByLabel('Reveal line').fill('Dennis Bergkamp, 1998.');
  for (const [label, value] of [['Scorer', 'Dennis Bergkamp'], ['Teams (A v B)', 'Netherlands v Argentina'], ['Year', '1998']]) {
    await page.getByLabel(label, {exact: true}).fill(value);
    await page.getByLabel(`${label} verified`).check();
  }
  await page.getByRole('button', {name: 'Build questions from facts'}).click();
  await page.locator('[data-q="0"][data-wrong="2"]:not([value=""])').waitFor();
  await page.locator('[data-q="1"][data-wrong="2"]:not([value=""])').waitFor();
  await page.locator('#qProblems:empty').waitFor({state: 'attached'});
  // No Gemini key in the dev Worker: the helper says how to set it up.
  await page.locator('.quiz-ai').filter({hasText: 'GEMINI_API_KEY'}).waitFor();

  // Save: renders three clips in this browser, uploads them, records the episode in the draft.
  await page.locator('#qSave').click();
  await page.locator('#qMessage').filter({hasText: 'Saved online-goal'}).waitFor({timeout: 120000});
  assert.equal(uploads.filter(p => /^\/quiz\/studio\/clips\/[a-f0-9]{64}\.mp4$/.test(p)).length, 3, 'redacted, original and extra second: ' + uploads.join(', '));
  const draft = (await fetchJson(`/quiz/studio/packs/${packId}`)).body;
  assert.deepEqual(Object.keys(draft.pack.episodes[0].media).sort(), ['glimpse', 'original', 'redacted']);
  assert.equal(draft.studio.episodes['online-goal'].sourceTitle, 'Online Fixture');
  // Saving again uploads nothing new: the clips are already stored under their hash.
  await page.locator('#qSave').click();
  await page.locator('#qMessage').filter({hasText: 'Saved online-goal'}).waitFor({timeout: 120000});
  assert.equal(uploads.length, 3, 'nothing uploaded twice');

  // Publish, then the pack is public.
  await page.locator('#qPublish').click();
  await page.locator('#qMessage').filter({hasText: 'Published 1 episodes (1 new or changed)'}).waitFor();
  const listed = (await (await page.request.get('/quiz/packs.json')).json()).packs;
  assert.ok(listed.some(p => p.id === packId && p.episodes === 1 && p.questions === 3), JSON.stringify(listed));

  // Sign out: the panel asks to sign in again.
  await page.getByRole('button', {name: 'Sign out'}).click();
  await page.getByLabel('Studio token').waitFor();
  assert.equal((await fetchJson('/quiz/studio/catalog')).status, 401);
  assert.deepEqual(errors, []);
  console.log('Online Clip Studio test passed');
} finally {
  await browser.close();
}
