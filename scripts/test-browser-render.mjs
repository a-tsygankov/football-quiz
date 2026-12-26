// The editor imports, filters, encodes and zips in the browser, with no FFmpeg anywhere:
// the test clip itself is encoded in the page with WebCodecs and the engine's own muxer.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const baseURL = process.env.CLIP_BASE_URL || 'http://127.0.0.1:8765';
const browser = await chromium.launch({
  channel: process.env.CLIP_BROWSER_CHANNEL || undefined,
  args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
try {
  // The offline worker can take over the page midway, and requests then miss the stub below.
  const page = await browser.newPage({baseURL, viewport: {width: 1528, height: 828}, serviceWorkers: 'block'});
  page.setDefaultTimeout(60000);
  const errors = [], serviceMedia = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (['/import', '/export', '/archive'].includes(path) || path.startsWith('/filmstrip/')) serviceMedia.push(path);
  });
  const byId = id => page.locator('#' + id);

  await page.goto('/');
  await byId('engineStatus').filter({hasText: 'run in this browser'}).waitFor();

  // 320x240 at 25 fps, 75 frames: grass, a frame-number patch, a moving ball and,
  // from frame 20 to 59, a steady white two-line caption on the 10% margin.
  await page.evaluate(async () => {
    const {muxMp4} = await import('/browser/mux.js');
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
    encoder.configure({codec: 'avc1.42001f', width, height, bitrate: 2e6, framerate: fps, avc: {format: 'avc'}});
    for (let n = 0; n < 75; n++) {
      ctx.fillStyle = 'rgb(40,140,40)'; ctx.fillRect(0, 0, width, height);
      const level = 20 + (47 * n) % 200;
      ctx.fillStyle = `rgb(${level},${level},${level})`; ctx.fillRect(0, 0, 40, 40);
      ctx.fillStyle = '#fff'; ctx.fillRect(60 + 3 * n, 80, 12, 12);
      if (n >= 20 && n < 60) for (const y of [186, 200]) for (let x = 32; x < 200; x += 4) ctx.fillRect(x, y, 2, 9);
      const frame = new VideoFrame(canvas, {timestamp: Math.round(n * 1e6 / fps), duration: 40000});
      encoder.encode(frame, {keyFrame: n % 25 === 0}); frame.close();
    }
    await encoder.flush();
    const blob = muxMp4({width, height, fps, avcC, samples});
    const input = document.getElementById('file'), transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'Test clip.mp4', {type: 'video/mp4'}));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  });
  await byId('sourceTitle').filter({hasText: 'Test clip'}).waitFor();
  await page.waitForFunction(() => document.querySelector('#video').readyState >= 2 && !document.querySelector('#add').disabled);
  assert.match(await byId('position').textContent(), /frame 1 \/ 75/);
  await page.waitForFunction(() => /blob:/.test(document.querySelector('#strip [style*="background-image"]')?.style.backgroundImage || ''));

  // The player previews the chosen filter: night by default, gray shows no colour, none hides it.
  await page.waitForFunction(() => !document.querySelector('#look').hidden);
  const preview = await page.evaluate(async () => {
    const look = document.querySelector('#look'), filter = document.querySelector('#filter');
    const choose = async (value) => { filter.value = value; filter.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 500)); };
    const colour = () => {
      const c = new OffscreenCanvas(32, 24), x = c.getContext('2d');
      x.drawImage(look, 0, 0, 32, 24);
      const d = x.getImageData(0, 0, 32, 24).data;
      let spread = 0;
      for (let i = 0; i < d.length; i += 4) spread = Math.max(spread, Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]));
      return spread;
    };
    await choose('neutral');
    const neutral = colour();
    await choose('gray');
    const gray = colour();
    await choose('none');
    const result = {neutral, gray, hiddenAtNone: look.hidden};
    await choose('night');
    return result;
  });
  assert.ok(preview.neutral > 40, 'neutral preview keeps colour: ' + preview.neutral);
  assert.ok(preview.gray <= 3, 'gray preview has no colour: ' + preview.gray);
  assert.equal(preview.hiddenAtNone, true);

  // Episode masks from the quiz panel fill the preview too, even with no filter.
  const maskPreview = await page.evaluate(async () => {
    const own = window.clipStudio.masksFor, filter = document.querySelector('#filter'), look = document.querySelector('#look');
    window.clipStudio.masksFor = () => [{x: 0, y: 0, w: 50, h: 50, start: 0, end: 3}];
    filter.value = 'none'; filter.dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 500));
    const c = new OffscreenCanvas(32, 24), x = c.getContext('2d');
    x.drawImage(look, 0, 0, 32, 24);
    const d = x.getImageData(2, 2, 12, 8).data;
    let spread = 0;
    for (let i = 4; i < d.length; i += 4) for (let k = 0; k < 3; k++) spread = Math.max(spread, Math.abs(d[i + k] - d[k]));
    const shown = !look.hidden;
    window.clipStudio.masksFor = own;
    filter.value = 'night'; filter.dispatchEvent(new Event('change'));
    document.dispatchEvent(new CustomEvent('clipstudio:masks'));
    return {shown, spread};
  });
  assert.ok(maskPreview.shown, 'masks show the preview with no filter');
  assert.ok(maskPreview.spread <= 2, 'masked preview area is one colour: ' + maskPreview.spread);

  // Reads an export back with the engine: size, frame count, and RGB at points of chosen frames.
  async function inspect(href, frames, points) {
    return page.evaluate(async ({href, frames, points}) => {
      const {demux} = await import('/browser/mp4.js'), {FrameReader} = await import('/browser/decode.js');
      const blob = await (await fetch(href)).blob(), track = await demux(blob);
      const reader = new FrameReader(blob, track, track.samples.length), out = [];
      for (const n of frames) {
        const frame = await reader.frame(n), canvas = new OffscreenCanvas(track.width, track.height), ctx = canvas.getContext('2d');
        ctx.drawImage(frame, 0, 0); frame.close();
        out.push(points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3))));
      }
      return {width: track.width, height: track.height, count: track.samples.length, fps: track.fps, size: blob.size, pixels: out};
    }, {href, frames, points});
  }
  async function exportSegments(settings, ...ranges) {
    await page.evaluate(({settings, ranges}) => {
      for (const [k, v] of Object.entries(settings)) {
        const el = document.getElementById(k);
        if (el.type === 'checkbox') el.checked = v; else el.value = v;
        el.dispatchEvent(new Event(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input'));
      }
    }, {settings, ranges});
    const before = await page.locator('#clipFiles a').count();
    await page.evaluate(ranges => {
      segments = ranges.map(([start, end, kind, duration]) => item(start, end, {kind: kind || 'cut', duration: duration || 0}));
      selected = new Set(segments);
      renderSegments();
    }, ranges);
    await byId('export').click();
    await page.waitForFunction(() => !busy);
    const status = await byId('status').textContent();
    assert.match(status, /Export complete/, status);
    return page.locator('#clipFiles a').nth(before).getAttribute('href');
  }
  const gray = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b);

  await page.locator('#tabExport').click();
  // Grayscale, frame accurate: export frames 10..59; output frame k shows source frame 10 + k.
  let href = await exportSegments({filter: 'gray'}, [0.4, 2.4]);
  assert.match(href, /^blob:/);
  let r = await inspect(href, [0, 25, 49], [[20, 20], [200, 150]]);
  assert.deepEqual([r.width, r.height, r.count, r.fps], [320, 240, 50, 25]);
  for (const [k, n] of [[0, 10], [1, 35], [2, 59]]) {
    const level = 20 + (47 * n) % 200;
    assert.ok(Math.abs(r.pixels[k][0][0] - level) <= 6, `frame ${n}: patch ${r.pixels[k][0]} vs ${level}`);
    for (const p of r.pixels[k]) assert.ok(gray(p) <= 3, 'gray output ' + p);
  }

  // Night pitch: grass goes dark; with caption hiding the caption is filled from the grass around it.
  href = await exportSegments({filter: 'night', hideCaptions: false}, [0.8, 2.4]);
  const shown = await inspect(href, [10], [[33, 190], [101, 204], [250, 150]]);
  href = await exportSegments({filter: 'night', hideCaptions: true}, [0.8, 2.4]);
  const hidden = await inspect(href, [10], [[33, 190], [101, 204], [250, 150]]);
  const luma = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
  assert.ok(luma(hidden.pixels[0][2]) < 70, 'grass is dark: ' + hidden.pixels[0][2]);
  assert.ok(hidden.pixels[0][2][2] > hidden.pixels[0][2][0], 'night look has a blue tint');
  for (const i of [0, 1]) {
    assert.ok(luma(shown.pixels[0][i]) > 150, 'caption visible without hiding: ' + shown.pixels[0][i]);
    assert.ok(luma(hidden.pixels[0][i]) < 90, 'caption hidden: ' + hidden.pixels[0][i]);
  }

  // Crop and resolution, and a dissolve between two parts: 30 + 30 - 10 frames.
  await page.evaluate(() => { const e = document.getElementById('edge0'); e.value = 10; e.dispatchEvent(new Event('input')); });
  href = await exportSegments({filter: 'none', resolution: '144'}, [0, 1.2], [1.6, 2.8, 'dissolve', 0.4]);
  r = await inspect(href, [0], [[1, 1]]);
  assert.deepEqual([r.width, r.height, r.count], [172, 144, 50]);

  // Neutral uniforms keeps the grass green; a mask fills its box with the box's mean colour.
  href = await exportSegments({filter: 'neutral', resolution: 'original'}, [0, 0.4]);
  r = await inspect(href, [0], [[150, 150]]);
  assert.ok(r.pixels[0][0][1] > r.pixels[0][0][0] + 60, 'grass stays green: ' + r.pixels[0][0]);
  const masked = await page.evaluate(async () => {
    const m = await import('/browser/media.js?v=' + document.getElementById('editorVersion').textContent);
    const d = await m.render({id: source, start: 0, end: 0.4, crop: [0, 0, 0, 0], filter: 'none', resolution: 'original'}, () => {},
      [{x: 15, y: 30, w: 15, h: 15, start: 0, end: 0.2}]);
    return d.url;
  });
  r = await inspect(masked, [0, 7], [[62, 82], [92, 104], [86, 84]]);
  assert.deepEqual(r.pixels[0][0].map(v => Math.round(v / 8)), r.pixels[0][1].map(v => Math.round(v / 8)), 'mask is one flat colour');
  assert.ok(r.pixels[0][0][0] > 50 && r.pixels[0][0][0] < 200, 'mask mixes ball and grass: ' + r.pixels[0][0]);
  assert.ok(r.pixels[1][2][0] > 200, 'the mask ends at its end time: ' + r.pixels[1][2]);

  // The answer reveal: the original colours without masks, cropped like the clip, with no captions hidden.
  const answers = page.locator('#clipFiles a').filter({hasText: / answer\.mp4$/});
  assert.deepEqual(await answers.allTextContents(), ['01', '02', '03', '05'].map(n => `Download test-clip -- ${n} answer.mp4`), '04 joins two clips');
  await page.evaluate(() => { document.getElementById('exportAnswers').checked = true; });
  href = await exportSegments({filter: 'night', hideCaptions: true, resolution: 'original'}, [0.8, 1.6]);
  const answerHref = await page.locator('#clipFiles a').last().getAttribute('href');
  assert.notEqual(answerHref, href);
  r = await inspect(answerHref, [30], [[250, 120], [92, 88]]);
  assert.equal(r.count, 75, 'the clip with 2 s either side, inside a 3 s video');
  assert.ok(r.pixels[0][0][1] > r.pixels[0][0][0] + 50, 'the grass is green: ' + r.pixels[0][0]);
  assert.match(await page.locator('.export-answer').textContent(), /same clip, no filter · 0:00\.00 – 0:03\.00/);

  // An answer from another file: its own size, uncropped; when it is not open the clip still exports.
  await page.evaluate(async () => {
    const file = engine.source(source).blob;
    const opened = await importAnswer(new File([file], 'Replay.mp4', {type: 'video/mp4'}));
    answer.files.set('Replay', {id: opened.id, url: opened.url, fps: opened.fps, duration: opened.duration, frames: opened.frames});
    window.ownAnswers = window.clipStudio.answersFor;
    window.clipStudio.answersFor = clips => clips.map(() => ({file: 'Replay', start: 1, end: 2, chosen: true, problem: null}));
    document.getElementById('edge0').value = 20;
  });
  await exportSegments({}, [0.8, 1.6]);
  r = await inspect(await page.locator('#clipFiles a').last().getAttribute('href'), [0], [[10, 10]]);
  assert.deepEqual([r.width, r.height, r.count], [320, 240, 25]);
  assert.match(await page.locator('.export-answer').textContent(), /“Replay” · 0:01\.00 – 0:02\.00/);
  await page.evaluate(() => {
    window.clipStudio.answersFor = clips => clips.map(() => ({file: 'Gone', start: 1, end: 2, chosen: true, problem: 'Choose it again.'}));
  });
  const files = await page.locator('#clipFiles a').count();
  await exportSegments({}, [0.4, 0.8]);
  assert.equal(await page.locator('#clipFiles a').count(), files + 1);
  assert.match(await byId('status').textContent(), /1 file ready to download\. Without an answer video: Clip 01: Choose it again\./);
  await page.evaluate(() => { window.clipStudio.answersFor = window.ownAnswers; document.getElementById('edge0').value = 0; });

  // ZIP of the batch, built in the browser.
  const [download] = await Promise.all([page.waitForEvent('download'), byId('zip').click()]);
  assert.match(download.suggestedFilename(), /^test-clip -- 01\.zip$/);
  const zip = await (await import('node:fs/promises')).readFile(await download.path());
  assert.equal(zip.subarray(0, 2).toString(), 'PK');
  assert.ok(zip.includes(Buffer.from('test-clip -- 05.mp4')));
  assert.ok(zip.includes(Buffer.from('test-clip -- 05 answer.mp4')));

  // Saving a quiz episode renders its clips here (redacted, original, extra second) and uploads them; the service only stores them.
  const saves = [];
  await page.route('**/quiz/studio/episodes?job=*', async route => {
    const request = route.request();
    saves.push({type: request.headers()['content-type'] || '', size: request.postDataBuffer()?.length || 0, body: request.postDataBuffer()?.toString('latin1') || ''});
    await route.fulfill({json: saves.length === 1 ? {ok: true} : {pack: 'p', episode: 'e', episodes: 1, redacted: '/r', original: '/o'}});
  });
  const saved = await page.evaluate(() => bridgeCall('/quiz/studio/episodes', {
    pack: {id: 'p', title: 'P'}, episode: {id: 'e'}, render: {id: source, start: 0.8, end: 1.6, crop: [0, 0, 0, 0], filter: 'night', hideCaptions: true, resolution: 'original'},
    masks: [{x: 0, y: 0, w: 20, h: 20, start: 0.8, end: 1.6}], originalPadding: 0.4,
  }));
  assert.equal(saved.episodes, 1);
  assert.match(saves[0].type, /application\/json/);
  assert.match(saves[0].body, /"check":true/);
  assert.match(saves[1].type, /multipart\/form-data/);
  assert.equal((saves[1].body.match(/ftypisom/g) || []).length, 3, 'redacted, original and the extra second');
  assert.match(saves[1].body, /name="glimpse"/);

  assert.deepEqual(serviceMedia, [], 'no media request reached the service');
  assert.deepEqual(errors, []);
  console.log('Browser render test passed');
} finally {
  await browser.close();
}
