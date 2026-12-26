import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';

// Writes a real pack into the service's quiz-packs folder and removes it afterwards.
const baseURL = process.env.CLIP_BASE_URL || 'http://127.0.0.1:8765';
const packsDir = process.env.QUIZ_PACKS_DIR || new URL('../quiz-packs/', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'studio-quiz-'));
const fixture = join(tmp, 'Studio Fixture.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture]);
const title = 'Studio test ' + Date.now();
const packId = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const browser = await chromium.launch({channel: process.env.CLIP_BROWSER_CHANNEL || undefined});
try {
  const page = await browser.newPage({baseURL, viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // The AI helper's availability depends on the machine; the test fakes the service's answers.
  await page.route('**/quiz/studio/ai', route => route.fulfill({contentType: 'application/json', body: JSON.stringify({available: true, model: 'gemini-3.8-flash', provider: 'gemini', label: 'Gemini'})}));
  await page.goto('/?engine=service');  // these checks cover the service renderer
  await page.locator('#file').setInputFiles(fixture);
  await page.locator('#sourceTitle').filter({hasText: 'Studio Fixture'}).waitFor();
  await page.locator('#start').fill('1');
  await page.locator('#end').fill('3');
  await page.locator('#add').click();

  const panel = page.locator('#quizPanel');
  await panel.locator('summary').click();
  await page.locator('#quizSummary').filter({hasText: 'Episode 01 · 0 questions · draft'}).waitFor();
  await page.locator('#qPack').selectOption('__new__');
  await page.getByLabel('New pack title').fill(title);
  await page.getByText(`Folder: quiz-packs/${packId}`).waitFor();
  await page.getByLabel('Episode id').fill('test-goal');
  await page.getByLabel('Reveal line').fill('Test scorer, 1998 test final.');

  const fact = async (label, value) => {
    await page.getByLabel(label, {exact: true}).fill(value);
    await page.getByLabel(`${label} verified`).check();
  };
  await fact('Scorer', 'Dennis Bergkamp');
  await fact('Teams (A v B)', 'Netherlands v Argentina');
  await fact('Year', '1998');
  await fact('Competition', 'FIFA World Cup');
  await page.locator('#qAddFact').selectOption('venue');
  await fact('Venue', 'Test Stadium');
  // No Wikidata in tests: names outside the catalog get a plain message.
  await page.route('**/quiz/studio/catalog/lookup', route => route.fulfill({status: 502, contentType: 'application/json', body: JSON.stringify({error: 'Wikidata could not be reached (test).'})}));
  await page.getByRole('button', {name: 'Build questions from facts'}).click();
  assert.equal(await page.locator('.quiz-question').count(), 4);
  // Year options come from the tournament cycle.
  assert.deepEqual(await page.locator('[data-q="2"][data-wrong]').evaluateAll(els => els.map(e => e.value)), ['1994', '2002', '1990']);
  // Player and team options come from the catalog, with the rules they matched.
  await page.locator('[data-q="0"][data-wrong="2"]:not([value=""])').waitFor();
  const scorerOptions = await page.locator('[data-q="0"][data-wrong]').evaluateAll(els => els.map(e => e.value));
  assert.equal(new Set(scorerOptions).size, 3);
  assert.ok(!scorerOptions.includes('Dennis Bergkamp'));
  assert.match(await page.locator('[data-q="0"] .badge').first().textContent(), /^suggested: .*Same era/);
  const pairs = await page.locator('[data-q="1"][data-wrong]').evaluateAll(els => els.map(e => e.value));
  assert.equal(pairs.filter(p => p.startsWith('Netherlands v ')).length, 1);
  assert.equal(pairs.filter(p => p.endsWith(' v Argentina')).length, 1);

  // Leak warnings: an intro that names the scorer.
  await page.getByLabel('Intro (no spoilers)').fill('Dennis Bergkamp at France 98.');
  await page.locator('#qLeaks').filter({hasText: 'The intro names the answer to "Who scored?"'}).waitFor();
  await page.getByLabel('Intro (no spoilers)').fill('');
  await page.locator('#qLeaks:empty').waitFor({state: 'attached'});

  // Unknown names: the lookup failure is explained, and typing still works.
  await page.getByLabel('Scorer', {exact: true}).fill('Test Scorer');
  await page.locator('[data-suggest="0"]').click();
  await page.locator('[data-q="0"] .quiz-note').filter({hasText: 'Wikidata could not be reached (test).'}).waitFor();
  await page.getByLabel('Scorer', {exact: true}).fill('Dennis Bergkamp');

  // AI helper, with the service's answer faked: cancel first, then review and use.
  let aiRequest = null;
  let release;
  const held = new Promise(r => { release = r; });
  await page.route('**/quiz/studio/ai/suggest', async route => {
    aiRequest = route.request().postDataJSON();
    await held;
    const pool = aiRequest.pools.scorer.candidates.map(c => c.label);
    await route.fulfill({contentType: 'application/json', body: JSON.stringify({
      facts: [{kind: 'stage', value: 'Quarter-final', confidence: 'medium', evidence: 'on-screen graphic'}],
      intro: 'A long ball, one touch, and a turn.', reveal: '', prompts: [{kind: 'scorer', prompt: 'Who scored this goal?'}],
      picks: [{kind: 'scorer', options: pool.slice(3, 6).map(label => ({label, why: 'A forward from the same tournament', inPool: true}))}], notes: '', model: 'gemini-3.8-flash', frames: [1.25, 1.75, 2.25, 2.75]})}).catch(() => {});
  });
  await page.getByRole('button', {name: 'Suggest facts and wording'}).click();
  await page.getByText('Looking at four frames and the title').waitFor();
  await page.getByRole('button', {name: 'Cancel'}).click();
  await page.getByText('Cancelled. Nothing was changed.').waitFor();
  release();
  await page.getByRole('button', {name: 'Suggest facts and wording'}).click();
  await page.locator('.quiz-ai-list').waitFor();
  assert.ok(aiRequest.pools.scorer.candidates.length >= 6, 'the AI gets a candidate pool');
  assert.match(aiRequest.pools.scorer.candidates[0].about, /fame \d\/5/, 'each candidate comes with what the catalog knows');
  assert.equal(aiRequest.pools.year.open, true, 'years may be the AI\'s own values');
  assert.ok(aiRequest.questions.find(q => q.kind === 'teams').options.length === 4, 'the AI sees the other questions\' options');
  assert.equal(aiRequest.sourceTitle, 'Studio Fixture');
  const aiRow = label => page.locator('.quiz-ai-list li').filter({hasText: label}).getByRole('button', {name: 'Use'});
  await aiRow('Intro').click();
  assert.equal(await page.getByLabel('Intro (no spoilers)').inputValue(), 'A long ball, one touch, and a turn.');
  await aiRow('Stage').click();
  assert.equal(await page.getByLabel('Stage', {exact: true}).inputValue(), 'Quarter-final');
  assert.equal(await page.getByLabel('Stage verified').isChecked(), false);
  await aiRow('Wrong options (Scorer)').click();
  assert.deepEqual(await page.locator('[data-q="0"][data-wrong]').evaluateAll(els => els.map(e => e.value)), aiRequest.pools.scorer.candidates.slice(3, 6).map(c => c.label));
  assert.equal(await page.locator('[data-q="0"] .badge').first().textContent(), 'suggested: AI pick');
  await page.getByLabel('Stage verified').check();

  // Ask AI on one question: ranked options with reasons, concerns, and Use fills a free slot.
  let optionsRequest = null;
  await page.route('**/quiz/studio/ai/options', async route => {
    optionsRequest = route.request().postDataJSON();
    await route.fulfill({contentType: 'application/json', body: JSON.stringify({kind: 'year', model: 'gemini-3.8-flash',
      options: [{label: '2006', why: 'The next World Cup but one', inPool: false}, {label: '1986', why: 'Argentina won', inPool: false}],
      concerns: [{label: '1990', why: 'Players remember the 1990 final'}]})});
  });
  await page.locator('[data-ai-options="2"]').click();
  await page.locator('[data-ai-result="2"]').waitFor();
  assert.equal(optionsRequest.kind, 'year');
  assert.equal(optionsRequest.pool.open, true);
  assert.deepEqual(optionsRequest.questions.find(q => q.kind === 'year').options, ['1998', '1994', '2002', '1990']);
  await page.locator('[data-ai-result="2"] .quiz-note').filter({hasText: 'Easy to rule out: 1990'}).waitFor();
  await page.locator('[data-ai-option="2"][data-index="0"]').click();
  assert.deepEqual(await page.locator('[data-q="2"][data-wrong]').evaluateAll(els => els.map(e => e.value)), ['1994', '2002', '2006']);
  assert.equal(await page.locator('[data-q="2"] .quiz-options .badge').last().textContent(), 'suggested: AI idea, not in the catalog');

  // The designer's own options replace suggestions.
  for (const [q, labels] of [[0, ['Other One', 'Other Two', 'Other Three']], [3, ['UEFA European Championship', 'Copa América', 'Olympic football tournament']]]) {
    for (const [j, label] of labels.entries()) await page.locator(`[data-q="${q}"][data-wrong="${j}"]`).fill(label);
  }
  await page.locator('[data-q="0"][data-lock="0"]').check();
  await page.locator('#qProblems:empty').waitFor({state: 'attached'});

  // Draw a mask on the picture.
  await page.getByRole('button', {name: 'Draw a mask'}).click();
  const box = await page.locator('#maskLayer').boundingBox();
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.9, {steps: 4});
  await page.mouse.up();
  assert.equal(await page.locator('.quiz-mask').count(), 1);
  await page.locator('[data-mask="0"][data-key="questionId"]').selectOption('scorer');

  // Trimming the clip keeps its draft, and so does undoing the trim.
  const legend = page.locator('.quiz-episode legend');
  await page.locator('#track .active .trim-handle.end').focus();
  await page.keyboard.press('ArrowLeft');
  await legend.filter({hasText: '0:01.00–0:02.96'}).waitFor();
  assert.equal(await page.getByLabel('Episode id').inputValue(), 'test-goal');
  assert.equal(await page.locator('.quiz-mask').count(), 1);
  await page.locator('#undo').click();
  await legend.filter({hasText: '0:01.00–0:03.00'}).waitFor();
  assert.equal(await page.getByLabel('Episode id').inputValue(), 'test-goal');

  // A reload keeps the clips and drafts; drafts stored by editors before 0.18 are found by their range.
  await page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('clip-studio-quiz-drafts'));
    const {draft, masks, touched} = Object.values(store).find(e => e.draft.id === 'test-goal');
    localStorage.setItem('clip-studio-quiz-drafts', JSON.stringify({'Studio Fixture|1.000|3.000': {draft, masks, touched}}));
  });
  await page.reload();
  await page.locator('#file').setInputFiles(fixture);
  await page.locator('#timelineStatus').filter({hasText: 'Brought back 1 episode from last time.'}).waitFor();
  await panel.locator('summary').click();
  await legend.filter({hasText: '0:01.00–0:03.00'}).waitFor();
  assert.equal(await page.getByLabel('Episode id').inputValue(), 'test-goal');
  assert.equal(await page.locator('.quiz-mask').count(), 1);
  assert.equal(await page.locator('#qPack').inputValue(), '__new__');
  await page.getByLabel('New pack title').fill(title);

  // Drafts are stored per clip.
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('clip-studio-quiz-drafts')));
  const entry = Object.values(stored)[0];
  assert.equal(entry.draft.id, 'test-goal');
  assert.equal(entry.masks[0].questionId, 'scorer');

  await page.getByRole('button', {name: 'Render and save episode'}).click();
  await page.locator('#qMessage').filter({hasText: `Saved test-goal to ${title} (1 episodes).`}).waitFor({timeout: 120000});
  await page.locator('#qPack').filter({has: page.locator(`option[value="${packId}"]`)}).waitFor();
  assert.equal(await page.locator('#qPack').inputValue(), packId);

  const folder = join(packsDir, packId);
  const pack = JSON.parse(readFileSync(join(folder, 'pack.json'), 'utf8'));
  assert.equal(pack.title, title);
  const ep = pack.episodes[0];
  assert.deepEqual(ep.questions.map(q => q.kind), ['scorer', 'teams', 'year', 'competition']);
  assert.deepEqual(ep.questions[0].options.map(o => [o.label, o.correct, o.locked ?? false]),
    [['Dennis Bergkamp', true, true], ['Other One', false, true], ['Other Two', false, false], ['Other Three', false, false]]);
  assert.equal(ep.questions[2].options[1].source, 'studio');
  assert.ok(ep.questions[1].options[1].rules.includes('same-confederation'));
  assert.equal(ep.intro, 'A long ball, one touch, and a turn.');
  for (const file of Object.values(ep.media)) assert.ok(existsSync(join(folder, file)), file);
  const studio = JSON.parse(readFileSync(join(folder, 'studio.json'), 'utf8')).episodes['test-goal'];
  assert.deepEqual([studio.start, studio.end, studio.masks.length], [1, 3, 1]);

  // Preview as player opens Quiz Arena straight into the saved episode.
  const [preview] = await Promise.all([page.waitForEvent('popup'), page.locator('#qPreview').click()]);
  assert.equal(new URL(preview.url()).search, `?pack=${packId}&episode=test-goal`);
  await preview.locator('.preview-note').filter({hasText: title}).waitFor();
  await preview.getByText('EPISODE 1 / 1').waitFor();
  await preview.getByRole('button', {name: 'Watch and answer'}).click();
  await preview.getByText('Who scored?').waitFor();
  await preview.close();

  // Publishing without a cloud address explains how to set it up and leaves the pack alone.
  const publish = page.getByRole('button', {name: 'Publish pack to the cloud'});
  assert.ok(await publish.isEnabled());
  if (!process.env.QUIZ_CLOUD_URL) {
    await publish.click();
    await page.locator('#qMessage[data-error="true"]').filter({hasText: 'QUIZ_CLOUD_URL'}).waitFor();
    assert.ok(await page.getByRole('button', {name: 'Render and save episode'}).isEnabled());
  }

  // After a restart there is no footage, but a saved pack can still be published.
  const fresh = await browser.newPage({baseURL, viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  await fresh.goto('/');
  await fresh.locator('#quizSummary').filter({hasText: 'publish a saved pack'}).click();
  await fresh.locator('#qPack').selectOption(packId);
  const publishFresh = fresh.getByRole('button', {name: 'Publish pack to the cloud'});
  await fresh.locator('#qPublish:enabled').waitFor({timeout: 10000});
  assert.equal(await fresh.locator('#qPreviewPack').getAttribute('href'), `/quiz/?pack=${packId}`);
  if (!process.env.QUIZ_CLOUD_URL) {
    await publishFresh.click();
    await fresh.locator('#qMessage[data-error="true"]').filter({hasText: 'QUIZ_CLOUD_URL'}).waitFor();
  }
  await fresh.close();

  // The saved pack plays in Quiz Arena.
  const player = await browser.newPage({baseURL});
  await player.goto('/quiz/');
  await player.locator(`button[data-pack="${packId}"]`).click();
  await player.getByRole('button', {name: 'Watch and answer'}).click();
  await player.getByText('Who scored?').waitFor();

  assert.deepEqual(errors, []);
  console.log('Clip Studio quiz authoring passed');
} finally {
  await browser.close();
  rmSync(join(packsDir, packId), {recursive: true, force: true});
  rmSync(tmp, {recursive: true, force: true});
}
