import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const baseURL = process.env.CLIP_BASE_URL || 'http://127.0.0.1:8765';
const browser = await chromium.launch({channel: process.env.CLIP_BROWSER_CHANNEL || undefined});
try {
  const page = await browser.newPage({baseURL, viewport: {width: 390, height: 844}, reducedMotion: 'reduce'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const byId = id => page.locator('#' + id);

  async function checkViewport() {
    const size = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      contentWidth: document.documentElement.scrollWidth,
      contentHeight: document.documentElement.scrollHeight
    }));
    assert.ok(size.contentWidth <= size.width && size.contentHeight <= size.height, JSON.stringify(size));
    for (const id of ['video', 'track', 'add', await byId('drawer').isVisible() ? 'drawerClose' : 'episodesToggle']) {
      const box = await byId(id).boundingBox();
      assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width + 1 &&
        box.y + box.height <= size.height + 1, id + ' outside ' + size.width + 'x' + size.height);
    }
  }

  async function addEpisode(start, end) {
    await byId('start').fill(String(start));
    await byId('end').fill(String(end));
    await byId('add').click();
  }

  await page.goto('/?engine=service');  // these checks cover the service renderer
  await byId('url').fill('https://example.com/video');
  assert.equal(await byId('load').isDisabled(), true);
  await byId('url').fill('https://www.youtube.com/watch?v=0mHZcc65iKc');
  assert.equal(await byId('load').isDisabled(), true);
  await byId('authorized').check();
  assert.equal(await byId('load').isEnabled(), true);

  let releaseImport;
  const importGate = new Promise(resolve => { releaseImport = resolve; });
  await page.route('**/import?job=*', async route => {
    await importGate;
    await route.fulfill({status: 400, json: {error: 'Test video unavailable'}});
  });
  await byId('load').click();
  await byId('operation').waitFor();
  releaseImport();
  await byId('importStatus').filter({hasText: 'Test video unavailable'}).waitFor();
  assert.equal(await byId('load').isEnabled(), true);
  assert.equal(await byId('operation').isHidden(), true);

  await page.unroute('**/import?job=*');
  await page.route('**/import?job=*', route => route.fulfill({json: {
    id: 'test-source', duration: 20, fps: 25, frames: 500, width: 320, height: 240,
    title: 'Best Goals 2026', prefix: 'best-goals-2026'
  }}));
  await byId('load').click();
  await byId('sourceTitle').filter({hasText: 'Best Goals 2026'}).waitFor();
  assert.equal(await byId('clipName').inputValue(), 'best-goals-2026');
  assert.equal(await byId('tabCut').getAttribute('aria-selected'), 'true');
  assert.equal(await byId('importPanel').isVisible(), false);
  assert.equal(await byId('exportSeparate').isDisabled(), true);
  assert.equal(await byId('nextFrame').isEnabled(), true);
  await checkViewport();
  await page.setViewportSize({width: 1528, height: 828});
  await checkViewport();

  await addEpisode(1, 3);
  await addEpisode(5, 7);
  assert.equal(await byId('undo').isEnabled(), true);
  await byId('undo').click();
  const rows = page.locator('#segments .episode-select');
  assert.equal(await rows.count(), 1);
  const toggle = byId('episodesToggle'), close = byId('drawerClose');
  if (await byId('drawer').isVisible()) await close.click();
  await toggle.focus();
  await page.keyboard.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await byId('drawer').isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'drawerClose', 'focus follows the button');
  assert.equal(await byId('clipCount').textContent(), 'Clips (1)');
  await rows.first().click();
  assert.equal(await rows.first().getAttribute('aria-pressed'), 'true');
  assert.equal(Number(await byId('start').inputValue()), 1);
  // The row's menu deletes a clip, and Undo brings it back.
  await page.getByLabel('More for Clip 01').click();
  await page.getByRole('button', {name: 'Delete Clip 01'}).click();
  assert.equal(await rows.count(), 0);
  await byId('undo').click();
  assert.equal(await rows.count(), 1);
  await byId('lookToggle').click();
  assert.equal(await byId('lookToggle').getAttribute('aria-pressed'), 'false');
  await byId('lookNote').filter({hasText: 'Exports and quiz clips still use the filter'}).waitFor();
  assert.equal(await byId('filter').inputValue(), 'night', 'the switch is preview only');
  await byId('lookToggle').click();
  await close.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await byId('drawer').isVisible(), false);
  await checkViewport();

  // Hiding the tabs gives the whole row to the picture, and is remembered.
  const pictureHeight = async () => (await byId('video').boundingBox()).height;
  const tabRow = (await byId('tabs').boundingBox()).height, before = await pictureHeight();
  await page.getByRole('button', {name: 'Hide workflow tabs'}).click();
  assert.ok(Math.abs(await pictureHeight() - before - tabRow) < 1);
  assert.equal(await byId('stageName').textContent(), 'Timeline Studio');
  await page.getByRole('button', {name: 'Show workflow tabs'}).click();

  // Arrow keys walk through the four stages; the marks and clips stay as they were.
  await byId('tabCut').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await byId('quizPanel').isVisible(), true);
  assert.equal(await byId('video').isVisible(), true);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tabExport');
  assert.equal(await byId('finish').isVisible(), true);
  const include = page.locator('#exportParts').getByRole('checkbox', {name: /Clip 01/});
  await include.uncheck();
  assert.equal(await byId('exportSeparate').isDisabled(), true);
  await include.check();
  let exports = 0;
  await page.route('**/export?job=*', route => route.fulfill({json: {
    id: 'test-output-' + (++exports), url: '/media/test-output', cached: false
  }}));
  await byId('exportSeparate').click();
  await page.getByRole('link', {name: 'Download best-goals-2026 -- 01.mp4', exact: true}).waitFor();
  await page.getByRole('link', {name: 'Download best-goals-2026 -- 01 answer.mp4', exact: true}).waitFor();
  await byId('clipName').fill('Other Title');
  await byId('clipName').blur();
  await byId('nextIndex').fill('8');
  await byId('exportSeparate').click();
  await page.getByRole('link', {name: 'Download other-title -- 08.mp4', exact: true}).waitFor();
  await page.getByRole('link', {name: 'Download other-title -- 08 answer.mp4', exact: true}).waitFor();
  assert.equal(await byId('nextIndex').inputValue(), '9');

  // Quiz Arena gameplay is covered by scripts/test-quiz.mjs; check here that it opens from the editor's origin.
  await page.goto('/quiz/');
  await page.locator('button[data-pack="sample-classics"]').waitFor();
  assert.deepEqual(errors, []);
  console.log('Import recovery, mobile and desktop layout, episode selection, accessible controls, and quiz start passed');
} finally {
  await browser.close();
}
