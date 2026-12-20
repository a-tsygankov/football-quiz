// Phase 4 gate: a pack published by Clip Studio plays on a phone through the cloud Worker.
// Needs the Worker running (cd cloud && npm run dev) with STUDIO_TOKEN from cloud/.dev.vars.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium, devices} from 'playwright';

const root = new URL('..', import.meta.url).pathname;
const baseURL = process.env.CLOUD_BASE_URL || 'http://127.0.0.1:8787';
const token = process.env.CLOUD_STUDIO_TOKEN || 'dev-token';
const pack = JSON.parse(readFileSync(join(root, 'quiz-arena/packs/sample-classics/pack.json'), 'utf8'));

// 1. Publish with Clip Studio's own publisher, as the editor's button does.
const packs = mkdtempSync(join(tmpdir(), 'packs-'));
cpSync(join(root, 'quiz-arena/packs/sample-classics'), join(packs, 'sample-classics'), {recursive: true});
const run = spawnSync('python', ['-c', `import json,sys,publish; print(json.dumps(publish.publish(sys.argv[1])))`, join(packs, 'sample-classics')],
  {cwd: join(root, 'clip-studio'), env: {...process.env, QUIZ_CLOUD_URL: baseURL, QUIZ_CLOUD_TOKEN: token}, encoding: 'utf8'});
rmSync(packs, {recursive: true, force: true});
assert.equal(run.status, 0, run.stderr);
const published = JSON.parse(run.stdout.trim().split('\n').pop());
assert.equal(published.episodes.length, pack.episodes.length);
assert.equal(published.url, `${baseURL}/quiz/`);

// 2. Play it on a phone.
const browser = await chromium.launch();
try {
  const context = await browser.newContext({...devices['iPhone 13'], baseURL, reducedMotion: 'reduce'});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const starts = [];
  page.on('response', async r => { if (r.url().endsWith('/api/games') && r.request().method() === 'POST') starts.push(await r.text()); });
  const points = text => Number(text.replace(/[^0-9−-]/g, '').replace('−', '-'));
  const card = q => page.locator(`#card-${q.id}`);
  const pick = (q, label) => card(q).getByLabel(label, {exact: true}).check();
  const correct = q => q.options.find(o => o.correct).label;
  const wrong = q => q.options.find(o => !o.correct).label;

  const version = await (await page.request.get('/quiz/version.json')).json();
  assert.equal(version.ui, JSON.parse(readFileSync(join(root, 'quiz-arena/package.json'), 'utf8')).version);
  assert.ok(version.build);

  await page.goto('/');
  await page.waitForURL(/\/quiz\/$/);
  await page.getByLabel('Your name').fill('Phone');
  await page.locator('button[data-pack="sample-classics"]').click();
  await page.getByRole('heading', {name: 'Goal'}).waitFor();
  // The answers stay on the server until lock-in.
  assert.equal(starts.length, 1);
  assert.doesNotMatch(starts[0], /"correct"|"facts"|"reveal"|original/);
  await page.getByRole('button', {name: 'Watch and answer'}).click();

  const ep1 = pack.episodes[0];
  const video = page.locator('#clip');
  assert.match(await video.getAttribute('src'), /\/media\/clips\/[a-f0-9]{64}\.mp4\?exp=\d+&sig=/);
  await page.waitForFunction(() => document.querySelector('#clip').readyState >= 2);
  const [scorer, teams, year] = ep1.questions;
  await card(scorer).getByRole('button', {name: /50\/50/}).click();
  await page.waitForFunction(id => document.querySelectorAll(`#card-${id} .option.removed`).length === 2, scorer.id);
  await pick(scorer, correct(scorer));
  await pick(teams, correct(teams));
  await card(teams).getByLabel('Double or nothing').check();
  await pick(year, correct(year));
  await page.locator('#lock').click();
  await page.locator('#revealTitle').waitFor();
  // Same score as local play: the server runs the same scoring code.
  assert.equal(points(await page.locator('#revealTitle .points').textContent()), 825);
  assert.equal(await page.locator('.option.correct').count(), ep1.questions.length);
  assert.match(await video.getAttribute('src'), /\/media\/clips\/[a-f0-9]{64}\.mp4\?exp=/);
  await page.getByText(ep1.reveal).waitFor();
  // After the reveal a player can report a question; the author sees it in the studio stats.
  await card(year).getByLabel(/Something off/).selectOption('unclear');
  await card(year).getByText('Reported: the question is unclear. Thanks.').waitFor();
  const stats = await (await fetch(`${baseURL}/api/studio/packs/sample-classics/stats`, {headers: {authorization: `Bearer ${token}`}})).json();
  assert.ok(stats.episodes[ep1.id].questions[year.id].reports.unclear >= 1, JSON.stringify(stats.episodes[ep1.id]));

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
  assert.equal(points(await page.locator('#revealTitle .points').textContent()), 250);

  for (const ep of pack.episodes.slice(2)) {
    await page.getByRole('button', {name: /Next episode|See final score/}).click();
    await page.getByRole('button', {name: 'Watch and answer'}).click();
    for (const q of ep.questions.filter(q => !q.optional)) await pick(q, correct(q));
    await page.locator('#lock').click();
    await page.locator('#revealTitle').waitFor();
  }
  await page.getByRole('button', {name: 'See final score'}).click();
  await page.getByRole('heading', {name: 'Final whistle'}).waitFor();
  const size = await page.evaluate(() => ({width: innerWidth, content: document.documentElement.scrollWidth}));
  assert.ok(size.content <= size.width, JSON.stringify(size));
  await page.screenshot({path: join(tmpdir(), 'cloud-phone-final.png')});
  assert.deepEqual(errors, []);
  console.log(`Published ${published.episodes.length} episodes (${published.uploaded} clips uploaded) and played them on a phone`);
} finally {
  await browser.close();
}
