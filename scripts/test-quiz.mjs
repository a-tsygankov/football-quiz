import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {chromium} from 'playwright';

const baseURL = process.env.CLIP_BASE_URL || 'http://127.0.0.1:8765';
const browser = await chromium.launch({channel: process.env.CLIP_BROWSER_CHANNEL || undefined});
try {
  const context = await browser.newContext({baseURL, viewport: {width: 390, height: 844}, reducedMotion: 'reduce'});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // The offline step expects failed loads; anything else logged as an error fails the test.
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('ERR_INTERNET_DISCONNECTED')) errors.push(message.text()); });
  const pack = await (await page.request.get('/quiz/packs/sample-classics/pack.json')).json();
  const points = text => Number(text.replace(/[^0-9−-]/g, '').replace('−', '-'));

  async function noHorizontalScroll() {
    const size = await page.evaluate(() => ({width: innerWidth, content: document.documentElement.scrollWidth}));
    assert.ok(size.content <= size.width, JSON.stringify(size));
  }
  const card = q => page.locator(`#card-${q.id}`);
  const pick = (q, label) => card(q).getByLabel(label, {exact: true}).check();
  const correct = q => q.options.find(o => o.correct).label;
  const wrong = q => q.options.find(o => !o.correct).label;

  await page.goto('/quiz/');
  await page.locator('#updateNotice').waitFor({state: 'hidden'});
  await page.getByLabel('Your name').fill('Tester');
  await page.locator('button[data-pack="sample-classics"]').click();
  await page.getByRole('heading', {name: 'Goal'}).waitFor();
  await noHorizontalScroll();
  await page.getByRole('button', {name: 'Watch and answer'}).click();

  // The play screen fits common phone widths, portrait and landscape.
  for (const [width, height] of [[375, 812], [430, 932], [844, 390], [390, 844]]) {
    await page.setViewportSize({width, height});
    await noHorizontalScroll();
  }

  // Episode 1: the redacted clip plays; answer everything right, with one 50/50 and one double.
  const ep1 = pack.episodes[0];
  const video = page.locator('#clip');
  assert.match(await video.getAttribute('src'), /ep1-redacted\.mp4$/);
  await page.waitForFunction(() => document.querySelector('#clip').readyState >= 2);
  await page.getByRole('button', {name: '½×'}).click();
  assert.equal(await video.evaluate(v => v.playbackRate), 0.5);

  const lock = page.locator('#lock');
  assert.equal(await lock.getAttribute('aria-disabled'), 'true');
  await lock.click({force: true}); // aria-disabled still explains what is missing
  await page.locator('#lockStatus').filter({hasText: 'Answer questions 1, 2, 3 first.'}).waitFor();

  const [scorer, teams, year] = ep1.questions;
  // Options work from the keyboard: arrows move within a question's radio group.
  await card(scorer).locator('input').first().focus();
  await page.keyboard.press('Space');
  assert.equal(await card(scorer).locator('input:checked').count(), 1);
  await card(scorer).getByRole('button', {name: /50\/50/}).click();
  assert.equal(await card(scorer).locator('.option.removed').count(), 2);
  assert.equal(await card(scorer).getByLabel(correct(scorer), {exact: true}).isEnabled(), true);
  await pick(scorer, correct(scorer));
  assert.match(await card(scorer).locator('.worth').textContent(), /Worth 150 pts/);
  await pick(teams, correct(teams));
  await card(teams).getByLabel('Double or nothing').check();
  assert.match(await card(teams).locator('.worth').textContent(), /Worth 400 pts/);
  await pick(year, correct(year));
  assert.equal(await page.locator('#potential').textContent(), '750 pts');
  await noHorizontalScroll();
  await lock.click();

  await page.locator('#revealTitle').waitFor();
  assert.match(await video.getAttribute('src'), /ep1-original\.mp4$/);
  assert.equal(await page.locator('.option.correct').count(), ep1.questions.length);
  // 150 + 400 + 200 = 750, perfect episode adds 10% = 825.
  assert.equal(points(await page.locator('#revealTitle .points').textContent()), 825);
  await page.getByText(ep1.reveal).waitFor();

  // Episode 2: the era hint and a wrong double cost points.
  await page.getByRole('button', {name: 'Next episode'}).click();
  await page.getByRole('button', {name: 'Watch and answer'}).click();
  const ep2 = pack.episodes[1];
  await page.getByRole('button', {name: /Era hint/}).click();
  await page.getByText('Era hint: 2000s').waitFor();
  await pick(ep2.questions[0], wrong(ep2.questions[0]));
  await card(ep2.questions[0]).getByLabel('Double or nothing').check();
  await pick(ep2.questions[1], correct(ep2.questions[1]));
  await pick(ep2.questions[2], correct(ep2.questions[2]));
  await page.locator('#lock').click();
  await page.locator('#revealTitle').waitFor();
  // −200 (wrong double on a 200 question) + 225 + 225 (two 300 questions, less 25% for the era hint) = 250.
  assert.equal(points(await page.locator('#revealTitle .points').textContent()), 250);
  assert.equal(await page.locator('.option.wrong').count(), 1);

  // Remaining episodes: required questions only.
  for (const ep of pack.episodes.slice(2)) {
    await page.getByRole('button', {name: /Next episode|See final score/}).click();
    await page.getByRole('button', {name: 'Watch and answer'}).click();
    for (const q of ep.questions.filter(q => !q.optional)) await pick(q, correct(q));
    await page.locator('#lock').click();
    await page.locator('#revealTitle').waitFor();
  }
  await page.getByRole('button', {name: 'See final score'}).click();
  await page.getByRole('heading', {name: 'Final whistle'}).waitFor();
  assert.equal(await page.locator('#player').textContent(), 'Tester');
  assert.equal(await page.locator('.episodes li').count(), pack.episodes.length);
  await noHorizontalScroll();

  await page.setViewportSize({width: 1440, height: 900});
  await page.getByRole('button', {name: 'Play again'}).click();
  await page.getByRole('heading', {name: 'Goal'}).waitFor();

  // The service worker controls the page and precaches this release only.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.locator('button[data-pack="sample-classics"]').waitFor();
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
  assert.deepEqual(await page.evaluate(() => caches.keys()), ['quiz-arena-0.24.0']);
  await page.locator('#updateNotice').waitFor({state: 'hidden'});

  // Offline launch shows the cached shell and explains that packs need the service.
  await context.setOffline(true);
  await page.reload();
  await page.getByText('Packs could not be loaded').waitFor();
  await context.setOffline(false);
  await page.reload();
  await page.locator('button[data-pack="sample-classics"]').click();
  await page.getByRole('button', {name: 'Watch and answer'}).click();
  await pick(pack.episodes[0].questions[0], correct(pack.episodes[0].questions[0]));

  // A different deployed version (newer or a rollback) offers a reload without touching the game.
  await page.route('**/quiz/version.json*', route => route.fulfill({json: {ui: '0.1.9'}}));
  await page.evaluate(() => dispatchEvent(new Event('online')));
  const banner = page.locator('#updateNotice');
  await banner.waitFor();
  await banner.getByRole('button', {name: 'Reload'}).click();
  await banner.getByText('Reloading ends the current game').waitFor();
  await banner.getByRole('button', {name: 'Dismiss'}).click();
  await banner.waitFor({state: 'hidden'});
  assert.equal(await card(pack.episodes[0].questions[0]).locator('input:checked').count(), 1, 'answer kept');
  await page.unroute('**/quiz/version.json*');

  // A new worker waits, is offered, and activates only on Reload; the reload happens once.
  // Playwright cannot route a worker's own script, so publish a second build on disk:
  // this assumes the service serves this checkout, as in CI and local-test.
  const workerFile = new URL('../quiz-arena/quiz-worker.js', import.meta.url);
  const released = readFileSync(workerFile, 'utf8');
  writeFileSync(workerFile, released.replace("const VERSION = '0.24.0'", "const VERSION = '0.24.1-test'"));
  try {
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/quiz/')).update());
  await banner.waitFor();
  assert.equal(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/quiz/')).waiting), true);
  assert.deepEqual(await page.evaluate(() => caches.keys()).then(k => k.sort()), ['quiz-arena-0.24.0', 'quiz-arena-0.24.1-test']);
  await banner.getByRole('button', {name: 'Reload'}).click();
  const navigation = page.waitForEvent('framenavigated');
  await banner.getByRole('button', {name: 'Reload anyway'}).click();
  await navigation;
  await page.locator('button[data-pack="sample-classics"]').waitFor();
  await page.waitForFunction(async () => (await caches.keys()).join() === 'quiz-arena-0.24.1-test');
  } finally {
    writeFileSync(workerFile, released);
  }

  // Pass and play: two players take turns on one device; answers stay hidden until both locked in.
  const pp = await context.newPage();
  await pp.goto('/quiz/');
  await pp.getByLabel('Your name').fill('Ann');
  await pp.getByLabel(/Pass and play/).fill('Ben, ann, ');
  await pp.locator('button[data-pack="sample-classics"]').click();
  await pp.getByText('Players take turns on this device: Ann, Ben.').waitFor();
  for (const [i, ep] of pack.episodes.entries()) {
    await pp.getByRole('button', {name: 'Start with Ann'}).click();
    for (const [turn, name] of ['Ann', 'Ben'].entries()) {
      await pp.getByRole('heading', {name: `Pass the device to ${name}`}).waitFor();
      await pp.getByRole('button', {name: `I'm ${name}, show the clip`}).click();
      for (const q of ep.questions.filter(q => !q.optional)) {
        const p = turn === 0 || q !== ep.questions[0] ? correct(q) : wrong(q);
        await pp.locator(`#card-${q.id}`).getByLabel(p, {exact: true}).check();
      }
      await pp.locator('#lock').click();
      if (turn === 0) {
        await pp.getByRole('heading', {name: 'Pass the device to Ben'}).waitFor();
        assert.equal(await pp.getByText('Answer:').count(), 0);
      }
    }
    await pp.getByRole('heading', {name: 'Everyone has locked in'}).waitFor();
    assert.equal(await pp.locator('.reveal table.results tbody tr').count(), 2);
    await pp.getByText(ep.reveal).waitFor();
    await pp.getByRole('button', {name: i + 1 < pack.episodes.length ? 'Next episode' : 'See final scores'}).click();
  }
  await pp.getByRole('heading', {name: 'Ann wins'}).waitFor();
  assert.equal(await pp.locator('table.results tbody tr').count(), 2);
  await pp.close();

  // A room code typed on the home screen opens the party page for that room; the share QR is only online.
  const joiner = await context.newPage();
  await joiner.goto('/quiz/');
  assert.equal(await joiner.locator('.qr-share').count(), 0);
  await joiner.locator('#roomCode').fill('abcd');
  await joiner.getByRole('button', {name: 'Join room'}).click();
  await joiner.waitForURL(/\/quiz\/party\?code=ABCD$/);
  await joiner.close();

  // Clip Studio's "Preview as player" link: straight into one episode of a local pack.
  const preview = await context.newPage();
  await preview.goto('/quiz/?pack=sample-classics&episode=' + pack.episodes[1].id);
  await preview.locator('.preview-note').waitFor();
  await preview.getByText('EPISODE 1 / 1').waitFor();
  // The first sample episode has an extra second: an unredacted glimpse that plays at once.
  await preview.goto('/quiz/?pack=sample-classics&episode=' + pack.episodes[0].id);
  await preview.getByRole('button', {name: 'Watch and answer'}).click();
  await preview.getByRole('button', {name: /Extra second \(−40% on every question\)/}).click();
  await preview.waitForFunction(() => document.querySelector('#glimpse')?.readyState >= 2);
  assert.match(await preview.locator('#glimpse').getAttribute('src'), /ep1-glimpse\.mp4$/);
  await preview.goto('/quiz/?pack=sample-classics&episode=nope');
  await preview.getByText('has no saved episode "nope"').waitFor();
  await preview.goto('/quiz/?pack=nope');
  await preview.getByText('The pack "nope" is not saved on this computer.').waitFor();
  await preview.close();

  assert.deepEqual(errors, []);
  console.log('Quiz Arena browser checks passed');
} finally {
  await browser.close();
}
