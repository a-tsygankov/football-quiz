import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';

const baseURL = process.env.CLIP_BASE_URL || 'http://127.0.0.1:8765';
const dir = mkdtempSync(join(tmpdir(), 'clip-scrub-'));
const videoFile = join(dir, 'Frame sequence.mp4');
const width = 320, height = 240, fps = 25;
const level = n => 20 + (47 * n) % 200;
const frames = Buffer.concat(Array.from({length: 75}, (_, n) => Buffer.alloc(width * height, level(n))));
let browser;
try {
  execFileSync('ffmpeg', ['-v','error','-f','rawvideo','-pixel_format','gray','-video_size','320x240',
    '-framerate',String(fps),'-i','pipe:0','-c:v','libx264','-pix_fmt','yuv420p',videoFile], {input: frames});
  browser = await chromium.launch({channel: process.env.CLIP_BROWSER_CHANNEL || undefined});
  const page = await browser.newPage({baseURL, viewport: {width: 1528, height: 828}});
  page.setDefaultTimeout(15000);
  const byId = id => page.locator('#' + id);
  const downloads = page.locator('#clipFiles a');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  async function importVideo() {
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/import' && r.ok()),
      byId('file').setInputFiles(videoFile)
    ]);
    await page.waitForFunction(() => document.querySelector('#video').readyState >= 2
      && !document.querySelector('#add').disabled);
  }

  async function verifyFrame(n) {
    await page.waitForFunction(({n, expected}) => {
      const video = document.querySelector('#video');
      if (video.seeking || !document.querySelector('#position').textContent.includes('frame ' + (n + 1) + ' /')) return false;
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(video, 0, 0, 1, 1);
      return Math.abs(ctx.getImageData(0, 0, 1, 1).data[0] - expected) <= 4;
    }, {n, expected: level(n)});
  }

  async function addEpisode(start, end) {
    await byId('start').fill(String(start));
    await byId('end').fill(String(end));
    await byId('add').click();
  }

  async function openFinish() {
    await byId('tabExport').click();
  }

  async function exportGroup() {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/export'),
      byId('exportGroup').click()
    ]);
    assert.ok(response.ok(), await response.text());
    await page.waitForFunction(() => !document.querySelector('#exportGroup').disabled);
    return response.json();
  }

  await page.goto('/?engine=service');  // these checks cover the service renderer
  await importVideo();
  assert.equal(await byId('clipName').inputValue(), 'frame-sequence');
  assert.equal(await byId('tabCut').getAttribute('aria-selected'), 'true', 'importing opens Cut clips');
  assert.equal(await byId('exportSeparate').isDisabled(), true);
  for (const id of ['video', 'markStart', 'markEnd', 'add', 'cut', 'nextTenth', 'markLength', 'track', 'zoom', 'zoomRange', 'drawer', 'playerSeek']) {
    const box = await byId(id).boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 828, id + ' outside desktop viewport');
  }

  await byId('nextFrame').click();
  await verifyFrame(1);
  await byId('nextFrame').blur();
  await page.keyboard.press('Shift+ArrowRight');
  await verifyFrame(26);
  await page.keyboard.press('ArrowLeft');
  await verifyFrame(25);
  // 0.1 s is three whole frames at 25 fps, and the button says so.
  assert.equal(await byId('nextTenth').getAttribute('title'), 'Forward 0.12 s (3 frames)');
  await byId('nextTenth').click();
  await verifyFrame(28);
  await byId('backTenth').click();
  await verifyFrame(25);
  await page.getByLabel('More timeline tools').click();
  await byId('fineScrub').fill('17');
  await verifyFrame(17);
  await byId('centerFine').click();
  assert.equal(await byId('fineScrub').getAttribute('max'), '42');
  // Comma and full stop step frames too, and the seek line on the picture covers the source.
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('.');
  await verifyFrame(18);
  await page.keyboard.press(',');
  await verifyFrame(17);
  await byId('playerSeek').fill('50');
  await verifyFrame(50);
  assert.equal(await byId('playerTime').textContent(), '0:02.0 / 0:03.0');
  await page.evaluate(() => { document.querySelector('#video').currentTime = 18.75 / 25; });
  await verifyFrame(18);
  await byId('markStart').click();
  assert.equal(Number(await byId('start').inputValue()), 18 / fps);
  await byId('lane').focus();
  await page.keyboard.press('End');
  await verifyFrame(74);
  await page.keyboard.press('Home');
  await verifyFrame(0);

  await byId('start').fill('2');
  await byId('end').fill('1');
  assert.equal(await byId('markLength').textContent(), 'End is before start');
  await addEpisode(0, 0.6);
  assert.equal(await byId('markLength').textContent(), '0.60 s');
  await addEpisode(1, 1.8);
  const ranges = page.locator('#track .range-select');
  await ranges.nth(1).click();
  await verifyFrame(25);
  assert.equal(Number(await byId('start').inputValue()), 1);
  assert.equal(Number(await byId('end').inputValue()), 1.8);
  const oldWidth = (await ranges.nth(1).boundingBox()).width;
  await byId('zoom').click();
  assert.equal(await byId('zoom').getAttribute('aria-pressed'), 'true');
  assert.ok((await ranges.nth(1).boundingBox()).width > oldWidth, 'zoom should enlarge the episode');
  assert.equal(await byId('playhead').isVisible(), true);
  await byId('zoom').click();
  // The slider zooms around the playhead and Fit shows everything again.
  await byId('zoomRange').fill('50');
  assert.equal(await byId('zoom').textContent(), 'Fit');
  assert.ok((await ranges.nth(1).boundingBox()).width > oldWidth);
  await byId('zoom').click();
  assert.equal(await byId('zoomRange').inputValue(), '0');
  const endHandle = page.locator('#track .active .trim-handle.end');
  await endHandle.focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(Number(await byId('end').inputValue()), 1.8 - 1 / fps);
  await byId('undo').click();
  assert.equal(Number(await byId('end').inputValue()), 1.8);
  await byId('filter').selectOption('none');
  await openFinish();
  const availableSizes = () => page.locator('#resolution option').evaluateAll(options => options.map(o => o.value));
  assert.deepEqual(await availableSizes(), ['original', '144']);
  await byId('resolution').selectOption('144');
  await byId('tabCut').click();
  await page.getByText('Captions and crop').click();
  await byId('edge1').fill('45');
  assert.deepEqual(await availableSizes(), ['original']);
  assert.equal(await byId('resolution').inputValue(), 'original');
  await byId('edge1').fill('0');
  await openFinish();
  await byId('exportLook').filter({hasText: 'Picture: Crop only, no crop.'}).waitFor();
  await byId('resolution').selectOption('144');
  await byId('exportAnswers').uncheck();
  assert.equal(await page.locator('.export-answer:visible').count(), 0);
  const first = await exportGroup();
  assert.equal(first.cached, false);
  const group = page.getByRole('link', {name: 'Download frame-sequence -- 01.mp4', exact: true});
  await group.waitFor();
  const encoded = await page.request.get(await group.getAttribute('href'));
  assert.ok(encoded.ok());
  const probe = JSON.parse(execFileSync('ffprobe', ['-v','error','-select_streams','v:0',
    '-show_entries','stream=width,height,nb_frames','-of','json','pipe:0'], {input: await encoded.body()}));
  assert.deepEqual(probe.streams.map(s => [s.width, s.height, Number(s.nb_frames)]), [[192, 144, 35]]);

  const repeat = await exportGroup();
  assert.equal(repeat.cached, true);
  assert.equal(repeat.id, first.id);
  assert.equal(await downloads.count(), 1);
  await byId('exportSeparate').click();
  await page.getByRole('link', {name: 'Download frame-sequence -- 03.mp4', exact: true}).waitFor();
  assert.equal(await downloads.count(), 3);

  // With answers: the finished clips are reused and each gets the unfiltered
  // clip with up to 2 s more on each side, named after it.
  await byId('exportAnswers').check();
  await page.locator('.export-answer').first().filter({hasText: 'Answer: same clip, no filter · 0:00.00 – 0:02.60'}).waitFor();
  await byId('exportSeparate').click();
  await byId('status').filter({hasText: 'Export complete. 4 files ready to download.'}).waitFor();
  assert.deepEqual(await downloads.allTextContents(), ['01', '02', '03', '02 answer', '03 answer'].map(n => `Download frame-sequence -- ${n}.mp4`));
  const answerFile = await page.request.get(await downloads.nth(3).getAttribute('href'));
  assert.match(answerFile.headers()['content-disposition'], /frame-sequence -- 02 answer\.mp4/);
  const answerProbe = JSON.parse(execFileSync('ffprobe', ['-v','error','-select_streams','v:0',
    '-show_entries','stream=height,nb_frames','-of','json','pipe:0'], {input: await answerFile.body()}));
  assert.deepEqual(answerProbe.streams.map(s => [s.height, Number(s.nb_frames)]), [[144, 65]]);
  // One file of both clips gets an answer per clip; asking again adds nothing.
  for (let i = 0; i < 2; i++) {
    await byId('exportGroup').click();
    await byId('status').filter({hasText: 'Export complete. 3 files'}).waitFor();
    await page.waitForFunction(() => !busy);
    assert.deepEqual((await downloads.allTextContents()).slice(5), ['01 answer 1', '01 answer 2'].map(n => `Download frame-sequence -- ${n}.mp4`));
  }
  const [archive] = await Promise.all([page.waitForEvent('download'), byId('zip').click()]);
  const listing = execFileSync('python3', ['-m', 'zipfile', '-l', await archive.path()]).toString();
  assert.match(listing, /frame-sequence -- 03 answer\.mp4/);
  assert.match(listing, /frame-sequence -- 01 answer 2\.mp4/);
  await page.waitForFunction(() => !busy);

  // The choice is remembered.
  await byId('exportAnswers').uncheck();
  // The same video again: the clip list and picture settings come back, and Undo takes the clips away.
  await byId('tabCut').click();
  await byId('edge0').fill('10');
  await page.reload();
  await byId('importStatus').filter({hasText: 'Last time you kept 2 clips from “Frame sequence”'}).waitFor();
  await importVideo();
  await byId('timelineStatus').filter({hasText: 'Brought back 2 clips'}).waitFor();
  assert.deepEqual(await page.evaluate(() => [segments.map(s => [s.start, s.end]), crop(), document.querySelector('#filter').value,
    document.querySelector('#resolution').value]), [[[0, 0.6], [1, 1.8]], [10, 0, 0, 0], 'none', '144']);
  await byId('undo').click();
  assert.equal(await ranges.count(), 0);
  assert.equal(await byId('exportSeparate').isDisabled(), true);
  // With every clip gone nothing is remembered.
  await importVideo();
  assert.equal(await ranges.count(), 0);
  await addEpisode(0, 0.6);
  await openFinish();
  assert.equal(await byId('exportAnswers').isChecked(), false);
  await byId('exportSeparate').click();
  await page.getByRole('link', {name: 'Download frame-sequence -- 01.mp4', exact: true}).waitFor();
  await importVideo();
  await openFinish();
  await byId('exportSeparate').click();
  await page.getByRole('link', {name: 'Download frame-sequence -- 01.mp4', exact: true}).nth(1).waitFor();
  await page.route('**/editor-version.json', route => route.fulfill({json: {ui: '99.0.0'}}));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await byId('updateNotice').waitFor();
  assert.equal(await downloads.count(), 2);
  assert.deepEqual(errors, []);
  console.log('Decoded frames, grouped and separate exports, clip list restore, 144p dimensions, cache, naming, and safe update passed');
} finally {
  await browser?.close();
  rmSync(dir, {recursive: true, force: true});
}
