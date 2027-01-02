import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';

// Writes a real pack into the service's quiz-packs folder and removes it afterwards.
const baseURL = process.env.CLIP_BASE_URL || 'http://127.0.0.1:8765';
const packsDir = process.env.QUIZ_PACKS_DIR || new URL('../quiz-packs/', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'studio-quiz-'));
const fixture = join(tmp, 'Studio Fixture.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture]);
const replay = join(tmp, 'Replay.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=240x320:rate=50', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', replay]);
const title = 'Studio test ' + Date.now();
const packId = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const browser = await chromium.launch({channel: process.env.CLIP_BROWSER_CHANNEL || undefined});
try {
  const page = await browser.newPage({baseURL, viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // The AI helper's availability depends on the machine; the test fakes the service's answers.
  await page.route('**/quiz/studio/ai', route => route.fulfill({contentType: 'application/json', body: JSON.stringify({available: true, model: 'gemini-3.8-flash', provider: 'gemini', label: 'Gemini'})}));
  // Opening a clip asks the AI for its facts; here it finds none.
  const noFacts = {eventType: 'goal', facts: [], intro: '', reveal: '', prompts: [], picks: [], notes: '', model: 'gemini-3.8-flash'};
  await page.route('**/quiz/studio/ai/suggest', route => route.fulfill({contentType: 'application/json', body: JSON.stringify(noFacts)}));
  await page.goto('/?engine=service');  // these checks cover the service renderer
  await page.locator('#file').setInputFiles(fixture);
  await page.locator('#sourceTitle').filter({hasText: 'Studio Fixture'}).waitFor();
  await page.locator('#start').fill('1');
  await page.locator('#end').fill('3');
  await page.locator('#add').click();

  await page.locator('#tabQuiz').click();
  await page.locator('#quizSummary').filter({hasText: 'Clip 01 · 0 questions · draft'}).waitFor();
  // The answer video shows the clip with 2 s before and after it; its controls leave the question clip alone.
  await page.locator('#answerRange').filter({hasText: '0:00.00–0:05.00 (5.00 s)'}).waitFor();
  await page.waitForFunction(() => document.querySelector('#answerVideo').readyState >= 2);
  const times = () => page.evaluate(() => ['video', 'answerVideo'].map(id => Math.floor(document.getElementById(id).currentTime * 25 + 1e-6)));
  const questionFrame = (await times())[0];
  await page.getByRole('button', {name: 'Answer: forward one second'}).click();
  await page.getByRole('button', {name: 'Answer: forward 0.1 seconds'}).click();
  await page.locator('#answerTime').filter({hasText: '0:01.1 / 0:05.0'}).waitFor();
  assert.deepEqual(await times(), [questionFrame, 28]);
  // The question's seek line covers only the clip.
  assert.deepEqual([await page.locator('#playerSeek').getAttribute('min'), await page.locator('#playerSeek').getAttribute('max')], ['25', '74']);
  await page.locator('#playerSeek').fill('40');
  await page.waitForFunction(() => Math.floor(document.querySelector('#video').currentTime * 25 + 1e-6) === 40);
  assert.equal((await times())[1], 28);
  // It stops at the end of its range, not of the source.
  await page.locator('#answerSeek').fill('120');
  await page.locator('#answerPlay').click();
  await page.waitForFunction(() => { const v = document.querySelector('#answerVideo'); return v.paused && Math.floor(v.currentTime * 25 + 1e-6) === 124; });
  // The question preview says what it shows, and its badge switches the filter off here only.
  await page.locator('#questionLook').click();
  await page.locator('#questionNote').filter({hasText: 'Source picture: the filter preview is off.'}).waitFor();
  await page.locator('#questionLook').click();
  // The two videos are the same height apart from the answer's controls, side by side.
  const [left, right] = [await page.locator('#questionCard').boundingBox(), await page.locator('#answerPane').boundingBox()];
  assert.ok(right.x > left.x + left.width && Math.abs(left.width - right.width) < 2 && left.y === right.y, JSON.stringify([left, right]));

  await page.locator('#qFactsStatus').filter({hasText: 'The AI found nothing to fill in.'}).waitFor();
  await page.locator('#qPack').selectOption('__new__');
  await page.getByLabel('New pack title').fill(title);
  await page.getByText(`Folder: quiz-packs/${packId}`).waitFor();
  await page.getByLabel('Clip id').fill('test-goal');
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
  assert.equal(await page.locator('#qGo option').count(), 4);
  const go = i => page.locator('#qGo').selectOption(String(i));
  await go(2);
  // Year options come from the tournament cycle.
  assert.deepEqual(await page.locator('[data-q="2"][data-wrong]').evaluateAll(els => els.map(e => e.value)), ['1994', '2002', '1990']);
  await go(0);
  // Player and team options come from the catalog, with the rules they matched.
  await page.locator('[data-q="0"][data-wrong="2"]:not([value=""])').waitFor();
  const scorerOptions = await page.locator('[data-q="0"][data-wrong]').evaluateAll(els => els.map(e => e.value));
  assert.equal(new Set(scorerOptions).size, 3);
  assert.ok(!scorerOptions.includes('Dennis Bergkamp'));
  assert.match(await page.locator('[data-q="0"] .badge').first().textContent(), /^suggested: .*Same era/);
  await go(1);
  await page.locator('[data-q="1"][data-wrong="2"]:not([value=""])').waitFor();
  const pairs = await page.locator('[data-q="1"][data-wrong]').evaluateAll(els => els.map(e => e.value));
  assert.equal(pairs.filter(p => p.startsWith('Netherlands v ')).length, 1);
  assert.equal(pairs.filter(p => p.endsWith(' v Argentina')).length, 1);

  // Leak warnings: an intro that names the scorer.
  await page.getByLabel('Intro (no spoilers)').fill('Dennis Bergkamp at France 98.');
  await page.locator('#qLeaks').filter({hasText: 'The intro names the answer to "Who scored?"'}).waitFor();
  await page.getByLabel('Intro (no spoilers)').fill('');
  await page.locator('#qLeaks:empty').waitFor({state: 'attached'});

  // Unknown names: the lookup failure is explained, and typing still works.
  await go(0);
  await page.getByLabel('Scorer', {exact: true}).fill('Test Scorer');
  assert.equal(await page.locator('[data-correct]').inputValue(), 'Test Scorer', 'the correct answer is the fact');
  await page.locator('[data-suggest="0"]').click();
  await page.locator('[data-q="0"] .quiz-note').filter({hasText: 'Wikidata could not be reached (test).'}).waitFor();
  await page.locator('[data-correct]').fill('Dennis Bergkamp');
  assert.equal(await page.getByLabel('Scorer', {exact: true}).inputValue(), 'Dennis Bergkamp');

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
  await page.locator('[data-section="ai"] > summary').click();
  await page.getByRole('button', {name: 'Ask again', exact: true}).click();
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
  assert.equal(await aiRow('Intro').count(), 0, 'an empty intro is filled in without a click');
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
  await go(2);
  await page.locator('[data-ai-options="2"]').click();
  await page.locator('[data-ai-result="2"]').waitFor();
  assert.equal(optionsRequest.kind, 'year');
  assert.equal(optionsRequest.pool.open, true);
  assert.deepEqual(optionsRequest.questions.find(q => q.kind === 'year').options, ['1998', '1994', '2002', '1990']);
  await page.locator('[data-ai-result="2"] .quiz-note').filter({hasText: 'Easy to rule out: 1990'}).waitFor();
  // Changing a fact marks the suggestions as outdated; changing it back clears that.
  assert.equal(await page.locator('[data-ai-stale="2"]').isVisible(), false);
  await page.getByLabel('Venue', {exact: true}).fill('Other Stadium');
  await page.locator('[data-ai-stale="2"]').waitFor();
  await page.getByLabel('Venue', {exact: true}).fill('Test Stadium');
  assert.equal(await page.locator('[data-ai-stale="2"]').isVisible(), false);
  assert.equal(await page.locator('[data-ai-options="2"]').textContent(), 'Regenerate AI answer suggestions');
  await page.locator('[data-ai-option="2"][data-index="0"]').click();
  assert.deepEqual(await page.locator('[data-q="2"][data-wrong]').evaluateAll(els => els.map(e => e.value)), ['1994', '2002', '2006']);
  assert.equal(await page.locator('[data-q="2"] .quiz-options .badge').last().textContent(), 'suggested: AI idea, not in the catalog');

  // Choosing another answer swaps it with the fact, which then needs checking again.
  await page.getByLabel('Make option 1 the correct answer').click();
  assert.deepEqual([await page.locator('[data-correct]').inputValue(), await page.getByLabel('Year', {exact: true}).inputValue(), await page.getByLabel('Year verified').isChecked()], ['1994', '1994', false]);
  await page.getByLabel('Make option 1 the correct answer').click();
  await page.locator('[data-correct-verified]').check();
  assert.deepEqual([await page.getByLabel('Year', {exact: true}).inputValue(), await page.getByLabel('Year verified').isChecked()], ['1998', true]);

  // The designer's own options replace suggestions.
  for (const [q, labels] of [[0, ['Other One', 'Other Two', 'Other Three']], [3, ['UEFA European Championship', 'Copa América', 'Olympic football tournament']]]) {
    await go(q);
    for (const [j, label] of labels.entries()) await page.locator(`[data-q="${q}"][data-wrong="${j}"]`).fill(label);
  }
  await go(0);
  await page.locator('[data-q="0"][data-lock="0"]').check();
  await page.locator('#qProblems:empty').waitFor({state: 'attached'});

  // A new question for a fact without a template, then removed again.
  await page.locator('#qNewKind').selectOption('venue');
  await page.getByRole('button', {name: 'New question', exact: true}).click();
  assert.equal(await page.locator('[data-q="4"][data-key="prompt"]').inputValue(), 'Where was it played?');
  assert.equal(await page.locator('[data-correct]').inputValue(), 'Test Stadium');
  assert.equal(await page.locator('#qGo option:checked').textContent(), 'Question 5 of 5 · Venue');
  await page.locator('#qProblems').filter({hasText: '"Where was it played?" needs 3 more wrong options. Type them under Answers'}).waitFor();
  // On a phone everything is one column and nothing is wider than the screen.
  const desktop = page.viewportSize();
  await page.setViewportSize({width: 390, height: 844});
  const phone = await page.evaluate(() => ({wide: Math.max(document.documentElement.scrollWidth, document.querySelector('#workspace').scrollWidth),
    order: ['questionCard', 'answerPane', 'qPrompt', 'qState'].map(id => document.getElementById(id).getBoundingClientRect().top)}));
  assert.ok(phone.wide <= 390, JSON.stringify(phone));
  assert.deepEqual(phone.order, [...phone.order].sort((a, b) => a - b));
  await page.setViewportSize(desktop);
  // An unchecked fact is noted and blocks nothing.
  await page.getByLabel('Venue verified').uncheck();
  await page.locator('#qFactsNeed').filter({hasText: '1 fact not verified. You can upload anyway'}).waitFor();
  assert.equal(await page.locator('#qProblems li').count(), 1);
  await page.getByRole('button', {name: 'Remove question 5'}).click();
  await page.locator('#qProblems:empty').waitFor({state: 'attached'});
  await page.locator('#qMessage').filter({hasText: 'Removed "Where was it played?".'}).waitFor();
  await page.getByLabel('Venue verified').check();
  // Undo brings a question back in its place, and building from facts leaves a removed one out.
  await go(1);
  const kept = await page.locator('[data-q="1"][data-wrong]').evaluateAll(els => els.map(e => e.value));
  await page.getByRole('button', {name: 'Remove question 2'}).click();
  assert.equal(await page.locator('#qGo option:checked').textContent(), 'Question 2 of 3 · Year');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'qGo');
  if (process.env.SHOTS) await page.screenshot({path: `${process.env.SHOTS}/removed.png`});
  await page.getByRole('button', {name: 'Undo', exact: true}).last().click();
  assert.equal(await page.locator('#qGo option:checked').textContent(), 'Question 2 of 4 · Teams (A v B)');
  assert.deepEqual(await page.locator('[data-q="1"][data-wrong]').evaluateAll(els => els.map(e => e.value)), kept);
  await go(3);
  await page.getByRole('button', {name: 'Remove question 4'}).click();
  await page.getByRole('button', {name: 'Build questions from facts'}).click();
  await page.locator('#qMessage').filter({hasText: 'Left out, because you removed it: Competition.'}).waitFor();
  assert.equal(await page.locator('#qGo option').count(), 3);
  await page.locator('#qNewKind').selectOption('competition');
  await page.getByRole('button', {name: 'New question', exact: true}).click();
  assert.equal(await page.locator('#qGo option:checked').textContent(), 'Question 4 of 4 · Competition');
  for (const [j, label] of ['UEFA European Championship', 'Copa América', 'Olympic football tournament'].entries()) await page.locator(`[data-q="3"][data-wrong="${j}"]`).fill(label);
  await page.locator('#qProblems:empty').waitFor({state: 'attached'});

  // Draw a mask on the picture.
  await page.locator('[data-section="masks"] > summary').click();
  await page.getByRole('button', {name: 'Draw a mask'}).click();
  const box = await page.locator('#maskLayer').boundingBox();
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.9, {steps: 4});
  await page.mouse.up();
  assert.equal(await page.locator('.quiz-mask').count(), 1);
  await page.locator('[data-mask="0"][data-key="questionId"]').selectOption('scorer');

  // The answer video can be another part of the source: the scrub then covers the whole video.
  await page.locator('#answerOther').check();
  await page.locator('#answerSeek').fill('100');
  await page.locator('#answerSetStart').click();
  await page.locator('#answerSeek').fill('137');
  await page.locator('#answerSetEnd').click();
  assert.deepEqual([await page.locator('#answerStart').inputValue(), await page.locator('#answerEnd').inputValue()], ['4', '5.52']);
  await page.locator('#answerRange').filter({hasText: '0:04.00–0:05.52 (1.52 s)'}).waitFor();
  // A wrong end is explained and blocks saving; the typed value stays.
  await page.locator('#answerEnd').fill('3');
  await page.locator('#answerProblem').filter({hasText: 'ends before it starts'}).waitFor();
  await page.locator('#qState').filter({hasText: 'Not ready to upload: 1 thing to fix'}).waitFor();
  await page.locator('#answerEnd').fill('');
  await page.locator('#answerProblem').filter({hasText: 'Set the start and end'}).waitFor();
  await page.locator('#answerEnd').fill('5.52');
  await page.locator('#answerProblem').waitFor({state: 'hidden'});
  await page.locator('#qState[data-state="blocked"], #qState[data-state="ready"]').waitFor();
  // Going back to the clip keeps the range for the next change of mind.
  await page.locator('#answerSame').check();
  await page.locator('#answerRange').filter({hasText: '0:00.00–0:05.00 (5.00 s)'}).waitFor();
  await page.locator('#answerOther').check();
  await page.locator('#answerRange').filter({hasText: '0:04.00–0:05.52 (1.52 s)'}).waitFor();
  // Play answer starts at its start and stops on its last picture.
  await page.locator('#answerPlay').click();
  await page.waitForFunction(() => { const v = document.querySelector('#answerVideo'); return v.paused && Math.floor(v.currentTime * 25 + 1e-6) === 137; });

  // Trimming the clip keeps its draft, and so does undoing the trim.
  const legend = page.locator('.quiz-episode legend');
  await page.locator('#track .active .trim-handle.end').focus();
  await page.keyboard.press('ArrowLeft');
  await legend.filter({hasText: '0:01.00–0:02.96'}).waitFor();
  assert.match(await page.locator('#answerRange').textContent(), /^0:04\.00–0:05\.52/, 'a chosen answer does not follow trims');
  assert.equal(await page.getByLabel('Clip id').inputValue(), 'test-goal');
  assert.equal(await page.locator('.quiz-mask').count(), 1);
  await page.locator('#quizUndo').click();
  await legend.filter({hasText: '0:01.00–0:03.00'}).waitFor();
  assert.equal(await page.getByLabel('Clip id').inputValue(), 'test-goal');

  // A reload keeps the clips and drafts; drafts stored by editors before 0.18 are found by their range.
  await page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('clip-studio-quiz-drafts'));
    const {draft, masks, touched, answer} = Object.values(store).find(e => e.draft.id === 'test-goal');
    localStorage.setItem('clip-studio-quiz-drafts', JSON.stringify({'Studio Fixture|1.000|3.000': {draft, masks, touched, answer}}));
  });
  await page.reload();
  await page.locator('#file').setInputFiles(fixture);
  await page.locator('#timelineStatus').filter({hasText: 'Brought back 1 clip from last time.'}).waitFor();
  await page.locator('#tabQuiz').click();
  await legend.filter({hasText: '0:01.00–0:03.00'}).waitFor();
  assert.equal(await page.getByLabel('Clip id').inputValue(), 'test-goal');
  assert.equal(await page.locator('.quiz-mask').count(), 1);
  assert.equal(await page.locator('#qPack').inputValue(), '__new__');
  await page.getByLabel('New pack title').fill(title);

  // Drafts are stored per clip.
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('clip-studio-quiz-drafts')));
  const entry = Object.values(stored)[0];
  assert.equal(entry.draft.id, 'test-goal');
  assert.equal(entry.masks[0].questionId, 'scorer');

  // Saving is in Export too, beside Upload; Quiz questions has neither button.
  assert.equal(await page.locator('#quizPanel').getByRole('button', {name: /^save/i}).count(), 0);
  await page.locator('#tabExport').click();
  await page.locator('#uSave').click();
  await page.locator('#uMessage').filter({hasText: `Saved test-goal to ${title} (1 clips).`}).waitFor({timeout: 120000});
  await page.locator('#tabQuiz').click();
  await page.locator('#qPack').filter({has: page.locator(`option[value="${packId}"]`)}).waitFor();
  assert.equal(await page.locator('#qPack').inputValue(), packId);

  const folder = join(packsDir, packId);
  const pack = JSON.parse(readFileSync(join(folder, 'pack.json'), 'utf8'));
  assert.equal(pack.title, title);
  const ep = pack.episodes[0];
  assert.deepEqual(ep.questions.map(q => q.kind), ['scorer', 'teams', 'year', 'competition']);
  assert.deepEqual(ep.questions[0].options.map(o => [o.label, o.correct, o.locked ?? false]),
    [['Dennis Bergkamp', true, true], ['Other One', false, true], ['Other Two', false, false], ['Other Three', false, false]]);
  // The designer swapped 1994 in and out above, so it is theirs; 2002 is still a suggestion.
  assert.deepEqual(ep.questions[2].options.slice(1, 3).map(o => [o.label, o.source]), [['1994', 'designer'], ['2002', 'studio']]);
  assert.ok(ep.questions[1].options[1].rules.includes('same-confederation'));
  assert.equal(ep.intro, 'A long ball, one touch, and a turn.');
  for (const file of Object.values(ep.media)) assert.ok(existsSync(join(folder, file)), file);
  const studio = JSON.parse(readFileSync(join(folder, 'studio.json'), 'utf8')).episodes['test-goal'];
  assert.deepEqual([studio.start, studio.end, studio.masks.length], [1, 3, 1]);
  assert.deepEqual(studio.answer, {start: 4, end: 5.52});
  const pictures = file => Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', join(folder, file)]));
  assert.deepEqual([ep.media.redacted, ep.media.original, ep.media.glimpse].map(pictures), [50, 38, 25]);

  // Opening the saved clip again brings its answer range back.
  await page.locator('#answerSame').check();
  await page.locator('#qLoad').selectOption('test-goal');
  await page.locator('#answerRange').filter({hasText: '0:04.00–0:05.52 (1.52 s)'}).waitFor();
  assert.ok(await page.locator('#answerOther').isChecked());

  // Discard changes goes back to the saved clip, and Undo brings the edit back.
  await page.getByLabel('Reveal line').fill('Something else.');
  await page.locator('#qDiscard').click();
  assert.equal(await page.getByLabel('Reveal line').inputValue(), 'Test scorer, 1998 test final.');
  await page.locator('#qUndoLoad').click();
  assert.equal(await page.getByLabel('Reveal line').inputValue(), 'Something else.');
  await page.locator('#qDiscard').click();

  // The answer can come from another file with its own frame rate and size.
  await page.locator('#answerFile').setInputFiles(replay);
  await page.locator('#answerRange').filter({hasText: '0:00.00–0:02.00 (2.00 s)'}).waitFor();
  assert.ok(await page.locator('#answerUpload').isChecked());
  assert.equal(await page.locator('#answerFileName').textContent(), 'Replay');
  await page.waitForFunction(() => document.querySelector('#answerVideo').videoHeight === 320);
  await page.locator('#answerSeek').fill('60');
  await page.locator('#answerSetStart').click();
  assert.equal(await page.locator('#answerStart').inputValue(), '1.2');
  // The three kinds each keep their part.
  await page.locator('#answerOther').click();
  await page.locator('#answerRange').filter({hasText: '0:04.00–0:05.52 (1.52 s)'}).waitFor();
  await page.locator('#answerUpload').click();
  await page.locator('#answerRange').filter({hasText: '0:01.20–0:02.00 (0.80 s)'}).waitFor();
  await page.waitForFunction(() => document.querySelector('#answerVideo').videoHeight === 320);
  if (process.env.SHOTS) await page.screenshot({path: `${process.env.SHOTS}/answer-upload.png`});
  // Export says which answer each clip gets and renders the file whole, in its own size.
  await page.locator('#tabExport').click();
  await page.locator('.export-answer').filter({hasText: 'Answer: “Replay” · 0:01.20 – 0:02.00'}).waitFor();
  await page.locator('#exportSeparate').click();
  await page.locator('#status').filter({hasText: 'Export complete.'}).waitFor();
  if (process.env.SHOTS) await page.screenshot({path: `${process.env.SHOTS}/export-answers.png`});
  await page.locator('#clipFiles').getByRole('button', {name: 'Preview'}).last().click();
  await page.waitForFunction(() => document.querySelector('#output').videoHeight === 320 && Math.abs(document.querySelector('#output').duration - 0.8) < 0.1);
  await page.locator('.export-answer').filter({hasText: 'Replay'}).getByRole('button').click();
  await page.locator('#answerUpload').waitFor();
  await page.locator('#tabExport').click();
  await page.locator('#uSave').click();
  await page.locator('#uMessage').filter({hasText: 'Saved test-goal'}).waitFor({timeout: 120000});
  await page.locator('#tabQuiz').click();
  assert.deepEqual(['redacted', 'original', 'glimpse'].map(k => pictures(ep.media[k])), [50, 40, 25]);
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'studio.json'), 'utf8')).episodes['test-goal'].answer, {start: 1.2, end: 2, file: 'Replay'});

  // Preview as player opens Quiz Arena straight into the saved episode.
  await page.locator('[data-section="preview"] > summary').click();
  const [preview] = await Promise.all([page.waitForEvent('popup'), page.locator('#qPreview').click()]);
  assert.equal(new URL(preview.url()).search, `?pack=${packId}&episode=test-goal`);
  await preview.locator('.preview-note').filter({hasText: title}).waitFor();
  await preview.getByText('EPISODE 1 / 1').waitFor();
  await preview.getByRole('button', {name: 'Watch and answer'}).click();
  await preview.getByText('Who scored?').waitFor();
  await preview.close();

  // The one command uploads; without a cloud address it says how to set it up and renders nothing.
  if (!process.env.QUIZ_CLOUD_URL) {
    await page.locator('#qState').filter({hasText: 'Ready, but uploading is not set up'}).waitFor();
    await page.locator('#qPrompt').press('Control+Enter');
    await page.locator('#uState[data-state="failed"]').filter({hasText: 'QUIZ_CLOUD_URL'}).waitFor();
  }
  // With one, the status follows the clip. The service's answers are faked: nothing leaves this machine.
  const uploading = await browser.newPage({baseURL, viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce', storageState: await page.context().storageState()});
  uploading.on('pageerror', error => errors.push(error.message));
  let saves = 0, uploads = 0, fail = true;
  await uploading.route('**/quiz/studio/ai', route => route.fulfill({json: {available: false}}));
  await uploading.route('**/quiz/studio/cloud', route => route.fulfill({json: {configured: true, url: 'https://cloud.test'}}));
  await uploading.route('**/quiz/studio/episodes*', route => { saves++; return route.continue(); });
  await uploading.route('**/quiz/studio/packs/*/publish*', route => {
    if (fail) return route.fulfill({status: 502, json: {error: 'Could not reach the cloud.'}});
    uploads++;
    const file = join(folder, 'studio.json'), s = JSON.parse(readFileSync(file, 'utf8'));
    const ids = Object.keys(s.episodes);
    s.published = {at: '2026-12-26T00:00:00Z', episodes: Object.fromEntries(ids.map(id => [id, uploads])), saved: Object.fromEntries(ids.map(id => [id, s.episodes[id].savedAt]))};
    writeFileSync(file, JSON.stringify(s));
    return route.fulfill({json: {url: 'https://cloud.test/quiz/', uploaded: 3, reused: 0, episodes: ids.map(id => ({id, version: uploads, changed: true}))}});
  });
  await uploading.goto('/?engine=service');
  await uploading.locator('#file').setInputFiles(fixture);
  await uploading.locator('#sourceTitle').filter({hasText: 'Studio Fixture'}).waitFor();
  if (!await uploading.locator('#clipPick option').count()) {
    await uploading.locator('#start').fill('1');
    await uploading.locator('#end').fill('3');
    await uploading.locator('#add').click();
  }
  await uploading.locator('#tabQuiz').click();
  await uploading.locator('#qPack').selectOption(packId);
  await uploading.locator('#qLoad').selectOption('test-goal');
  if (await uploading.locator('#answerSame').isVisible()) await uploading.locator('#answerSame').check();
  const state = uploading.locator('#qState'), upload = uploading.locator('#uUpload'), cloud = uploading.locator('#uState');
  // The button lives in Export; Quiz questions only says where the clip stands.
  assert.equal(await uploading.locator('#quizPanel').getByRole('button', {name: /upload to cloud/i}).count(), 0);
  await state.filter({hasText: 'Ready to upload'}).waitFor();
  // Missing something: the button is off, the list says what, and the shortcut sends nothing.
  await uploading.getByLabel('Reveal line').fill('');
  await state.filter({hasText: 'Not ready to upload: 1 thing to fix'}).waitFor();
  await uploading.locator('#qProblemsHead').filter({hasText: 'Before you can upload this clip:'}).waitFor();
  // It says how to fix it, and its button opens the section and goes to the field.
  await uploading.locator('[data-section="facts"] > summary').click();
  assert.ok(await uploading.getByLabel('Reveal line').isHidden());
  await uploading.locator('#qProblems li').filter({hasText: 'Type it under "Clip details and facts"'}).getByRole('button', {name: 'Show me'}).click();
  assert.equal(await uploading.evaluate(() => document.activeElement.id), 'qReveal');
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/upload-missing.png`});
  await uploading.getByLabel('Reveal line').press('Control+Enter');
  await cloud.filter({hasText: 'Not ready to upload: the selected clip needs more in Quiz questions. Press Fix beside it'}).waitFor();
  assert.ok(await uploading.locator('#uSave').isDisabled());
  assert.equal(saves, 0);
  await uploading.locator('#tabQuiz').click();
  await uploading.getByLabel('Reveal line').fill('Uploaded in one step.');
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/upload-ready.png`});
  // One key opens Export, saves and uploads. When only the upload fails, trying again does not render again.
  await uploading.getByLabel('Reveal line').press('Control+Enter');
  await uploading.locator('#uState[data-state="failed"]').filter({hasText: 'Saved test-goal, but the upload failed: Could not reach the cloud.'}).waitFor({timeout: 120000});
  assert.deepEqual([saves, uploads], [1, 0]);
  // The failure also stands in Quiz questions, where the line stays in view wherever the page is scrolled.
  await uploading.locator('#tabQuiz').click();
  await uploading.locator('#qState[data-state="failed"]').filter({hasText: 'the upload failed: Could not reach the cloud.'}).waitFor();
  await uploading.evaluate(() => window.scrollTo(0, 0));
  assert.ok(await state.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
  // The log keeps the failure with its reason, apart from the save that worked, also after a reload of the list.
  await uploading.locator('#tabExport').click();
  const log = uploading.locator('#cloudLog'), last = log.locator('.log-run').first();
  await last.filter({hasText: `Upload to ${title} failed. 1 clip saved, not uploaded`}).waitFor();
  await last.locator('.log-error').filter({hasText: 'Could not reach the cloud.'}).waitFor();
  assert.ok(await log.getByRole('button', {name: 'Upload again'}).isVisible());
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/log-failed.png`});
  fail = false;
  // Export shows each clip's status and uploads the selected ones that are ready.
  await uploading.locator('#tabExport').click();
  const clip = uploading.locator('.export-cloud');
  await clip.first().filter({hasText: 'Quiz app: saved, ready to upload'}).waitFor();
  await uploading.locator('#exportParts input[type="checkbox"]').first().uncheck();
  await cloud.filter({hasText: 'Select the clips to upload'}).waitFor();
  assert.ok(await upload.isDisabled());
  await uploading.locator('#exportParts input[type="checkbox"]').first().check();
  await upload.click();
  await cloud.filter({hasText: 'Uploaded: players get this version'}).waitFor();
  await uploading.locator('#uMessage').filter({hasText: '1 clip online'}).waitFor();
  assert.deepEqual([saves, uploads], [1, 1]);
  await last.filter({hasText: `Uploaded 1 clip to ${title}`}).locator('li').filter({hasText: 'test-goal Online, version 1'}).waitFor();
  await clip.first().filter({hasText: 'players get this version (version 1'}).waitFor();
  assert.ok(await upload.isDisabled());
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/upload-done.png`});
  assert.equal(JSON.parse(readFileSync(join(folder, 'pack.json'), 'utf8')).episodes[0].reveal, 'Uploaded in one step.');
  // A second clip without questions is left out, says so, and leads back to its questions.
  await uploading.locator('#tabCut').click();
  await uploading.locator('#start').fill('4');
  await uploading.locator('#end').fill('5');
  await uploading.locator('#addClip').click();
  await uploading.locator('#tabExport').click();
  await clip.nth(1).filter({hasText: 'Quiz app: not ready. The clip has no questions yet.'}).waitFor();
  await clip.nth(1).getByRole('button', {name: 'Fix Clip 02'}).click();
  await uploading.locator('#quizSummary').filter({hasText: 'Clip 02'}).waitFor();
  // Two clips cannot share an id: one would replace the other.
  await uploading.getByLabel('Clip id').fill('test-goal');
  await uploading.getByLabel('Reveal line').fill('Another goal.');
  await uploading.locator('#qProblems').filter({hasText: 'Change the clip id: Clip 01 uses "test-goal" too. Under "Clip details and facts", type another one, such as "test-goal-2".'}).waitFor();
  await uploading.getByLabel('Clip id').fill('second-goal');
  await uploading.locator('#clipPick').selectOption({index: 0});
  // An edit makes it ready again.
  await uploading.getByLabel('Reveal line').fill('Edited.');
  await state.filter({hasText: 'Ready to upload in Export: replaces test-goal in this pack'}).waitFor();
  await uploading.locator('#tabExport').click();
  await cloud.filter({hasText: 'Uploads 1 clip. 1 selected is not ready and will be left out'}).waitFor();
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/export-upload.png`});
  await uploading.keyboard.press('Control+Enter');
  await uploading.locator('#uMessage').filter({hasText: '1 clip online'}).waitFor({timeout: 120000});
  assert.deepEqual([saves, uploads], [2, 2]);
  await last.filter({hasText: `Uploaded 1 clip to ${title}. 1 left out`}).locator('li').filter({hasText: 'second-goal Left out:'}).waitFor();
  // Both ready: one press saves and uploads the two of them.
  await clip.nth(1).getByRole('button').click();
  for (const [label, value] of [['Scorer', 'Someone'], ['Year', '1998']]) {
    await uploading.getByLabel(label, {exact: true}).fill(value);
    await uploading.getByLabel(`${label} verified`).check();
  }
  await uploading.locator('#qNewKind').selectOption('year');
  await uploading.locator('#qNew').click();
  assert.equal(await uploading.locator('[data-q="0"][data-key="optional"]').isChecked(), false, 'the year starts required');
  await uploading.locator('[data-q="0"][data-key="optional"]').check();
  // Every question optional: the line names the checkbox and leads to it, from Export too.
  await uploading.locator('#qProblems li').filter({hasText: 'untick "Optional", next to Difficulty'}).waitFor();
  await uploading.locator('#tabExport').click();
  await clip.nth(1).getByRole('button', {name: 'Fix Clip 02'}).click();
  assert.equal(await uploading.evaluate(() => document.activeElement.dataset.key), 'optional');
  await uploading.locator('[data-q="0"][data-key="optional"]').uncheck();
  for (const [j, value] of ['1990', '1994', '2002'].entries()) await uploading.locator(`[data-q="0"][data-wrong="${j}"]`).fill(value);
  await state.filter({hasText: 'Ready to upload in Export'}).waitFor();
  await uploading.locator('#clipPick').selectOption({index: 0});
  await uploading.getByLabel('Reveal line').fill('Edited again.');
  await uploading.locator('#tabExport').click();
  await cloud.filter({hasText: 'Uploads 2 clips'}).waitFor();
  // Save does both too, and leaves nothing for the upload to render.
  await uploading.locator('#uSave').click();
  await uploading.locator('#uMessage').filter({hasText: /Saved 2 clips to .*: test-goal, second-goal\./}).waitFor({timeout: 120000});
  assert.deepEqual([saves, uploads], [4, 2]);
  assert.ok(await uploading.locator('#uSave').isDisabled());
  await clip.nth(1).filter({hasText: 'Quiz app: saved, ready to upload'}).waitFor();
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/export-saved.png`});
  await upload.click();
  await cloud.filter({hasText: 'Uploaded: players get this version'}).waitFor({timeout: 120000});
  assert.deepEqual([saves, uploads], [4, 3]);
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'pack.json'), 'utf8')).episodes.map(e => e.id), ['test-goal', 'second-goal']);
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/export-uploaded.png`});
  assert.deepEqual(await last.locator('li strong').allTextContents(), ['test-goal', 'second-goal']);
  await log.locator('summary').filter({hasText: `Clips in ${title} (2)`}).click();
  await log.locator('summary').filter({hasText: 'Upload log (6 earlier)'}).click();
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/log-open.png`, fullPage: true});
  await uploading.locator('#tabCut').click();
  assert.deepEqual(await uploading.locator('#segments .cloud-pill').allTextContents(), ['Uploaded', 'Uploaded']);
  if (process.env.SHOTS) await uploading.screenshot({path: `${process.env.SHOTS}/cut-badges.png`});
  // A clip taken off the timeline comes back from the log with its questions.
  await uploading.locator('#segments summary').nth(1).click();
  await uploading.locator('#segments .episode-delete').nth(1).click();
  assert.equal(await uploading.locator('#clipPick option').count(), 1);
  await uploading.locator('#tabExport').click();
  await last.getByRole('button', {name: 'Open clip second-goal'}).click();
  await uploading.locator('#quizSummary').filter({hasText: 'Clip 02 · 1 question · uploaded'}).waitFor();
  assert.equal(await uploading.getByLabel('Clip id').inputValue(), 'second-goal');
  // After a reload the log is still there; opening a clip asks for its video first and then goes to it.
  await uploading.reload();
  await uploading.locator('#tabExport').click();
  await last.getByRole('button', {name: 'Open clip second-goal'}).click();
  await uploading.locator('#importStatus').filter({hasText: 'Open “Studio Fixture” again to continue with second-goal.'}).waitFor();
  await uploading.locator('#file').setInputFiles(fixture);
  await uploading.locator('#quizSummary').filter({hasText: 'Clip 02 · 1 question · uploaded'}).waitFor();
  assert.equal(await uploading.getByLabel('Clip id').inputValue(), 'second-goal');
  await uploading.close();

  // Another browser has no log, but the pack's own clips can be opened, with their questions from the pack.
  const other = await browser.newPage({baseURL, viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  other.on('pageerror', error => errors.push(error.message));
  await other.route('**/quiz/studio/ai', route => route.fulfill({json: {available: false}}));
  await other.goto('/?engine=service');
  await other.locator('#tabExport').click();
  await other.locator('#uPack').selectOption(packId);
  await other.locator('#cloudLog summary').filter({hasText: `Clips in ${title} (2)`}).click();
  const openGoal = other.getByRole('button', {name: 'Open clip test-goal'});
  await openGoal.click();
  // The wrong video is named, and the clip is not opened in it.
  await other.locator('#file').setInputFiles(replay);
  await other.locator('#timelineStatus').filter({hasText: 'This is “Replay”, not “Studio Fixture”, so test-goal was not opened.'}).waitFor();
  await other.locator('#tabExport').click();
  await openGoal.click();
  await other.locator('#file').setInputFiles(fixture);
  await other.locator('#qMessage').filter({hasText: 'Opened test-goal as it is saved in the pack.'}).waitFor();
  assert.equal(await other.getByLabel('Reveal line').inputValue(), 'Edited again.');
  await other.locator('.quiz-episode legend').filter({hasText: '0:01.00–0:03.00'}).waitFor();
  await other.close();

  // Publishing without a cloud address explains how to set it up and leaves the pack alone.
  await page.locator('#tabExport').click();
  const publish = page.getByRole('button', {name: 'Upload saved pack'});
  assert.ok(await publish.isEnabled());
  if (!process.env.QUIZ_CLOUD_URL) {
    await publish.click();
    await page.locator('#uState[data-state="failed"]').filter({hasText: 'QUIZ_CLOUD_URL'}).waitFor();
    assert.ok(await publish.isEnabled());
  }

  // After a restart there is no footage, but a saved pack can still be published.
  const fresh = await browser.newPage({baseURL, viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  await fresh.goto('/');
  await fresh.locator('#tabQuiz').click();
  await fresh.locator('#quizSummary').filter({hasText: 'upload a saved pack'}).waitFor();
  await fresh.locator('#tabExport').click();
  await fresh.locator('#uPack').selectOption(packId);
  const publishFresh = fresh.getByRole('button', {name: 'Upload saved pack'});
  await fresh.locator('#uPublish:enabled').waitFor({timeout: 10000});
  assert.equal(await fresh.locator('#qPreviewPack').getAttribute('href'), `/quiz/?pack=${packId}`);
  if (!process.env.QUIZ_CLOUD_URL) {
    await publishFresh.click();
    await fresh.locator('#uState[data-state="failed"]').filter({hasText: 'QUIZ_CLOUD_URL'}).waitFor();
  }
  await fresh.close();

  // The saved pack plays in Quiz Arena.
  const player = await browser.newPage({baseURL});
  await player.goto('/quiz/');
  await player.locator(`button[data-pack="${packId}"]`).click();
  await player.getByRole('button', {name: 'Watch and answer'}).click();
  await player.getByText('Who scored?').waitFor();
  await player.locator('#clip').waitFor();
  assert.match(await player.locator('#clip').getAttribute('src'), /redacted/);

  // The AI helper fills in the facts of a clip by itself, once, and leaves typed ones alone.
  const auto = await browser.newPage({baseURL, viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  auto.on('pageerror', error => errors.push(error.message));
  await auto.route('**/quiz/studio/ai', route => route.fulfill({contentType: 'application/json', body: JSON.stringify({available: true, model: 'gemini-3.8-flash', provider: 'gemini', label: 'Gemini'})}));
  const asked = [];
  let answer;
  const waiting = new Promise(r => { answer = r; });
  await auto.route('**/quiz/studio/ai/suggest', async route => {
    asked.push(route.request().postDataJSON());
    if (asked.length === 1) await waiting;
    if (asked.length === 3) return route.fulfill({status: 502, contentType: 'application/json', body: JSON.stringify({error: 'Gemini is rate limiting this key.', retry: true})});
    const fact = (kind, value, confidence, evidence) => ({kind, value, confidence, evidence});
    await route.fulfill({contentType: 'application/json', body: JSON.stringify({...noFacts, eventType: 'save', intro: asked.length === 1 ? 'The keeper has no time to think.' : 'PSG and Benfica in Paris.', reveal: 'Benfica at the Parc des Princes.', facts: [
      fact('competition', 'UEFA Champions League', 'high', 'Starball at the feet of the ball carrier.'), fact('home-team', 'Paris Saint-Germain', 'high', 'Home kit and stadium branding.'),
      fact('away-team', 'Benfica', 'medium', 'Red kit with the Sagres sponsor.'), fact('goalkeeper', 'Gianluigi Donnarumma', 'low', 'From memory.'), fact('year', '2022', 'low', 'From memory.')]})});
  });
  await auto.goto('/?engine=service');
  await auto.locator('#file').setInputFiles(fixture);
  await auto.locator('#sourceTitle').filter({hasText: 'Studio Fixture'}).waitFor();
  for (const [from, to] of [['0', '1'], ['2', '3'], ['4', '5']]) {
    await auto.locator('#start').fill(from);
    await auto.locator('#end').fill(to);
    await auto.locator('#add').click();
  }
  await auto.waitForTimeout(1200);
  assert.equal(asked.length, 0, 'cutting clips asks nothing');
  // Stepping past a clip does not send a request for it.
  await auto.locator('#tabQuiz').click();
  await auto.locator('#clipPick').selectOption({index: 0});
  await auto.locator('#qFactsStatus').filter({hasText: 'Gemini is looking at the clip'}).waitFor();
  assert.deepEqual([asked[0].eventType, asked[0].eventChosen, asked[0].facts], ['goal', false, []]);
  // The answer arrives while the designer types: the field, cursor and text stay.
  const year = auto.getByLabel('Year', {exact: true});
  await year.pressSequentially('201');
  answer();
  await auto.locator('#qFactsStatus').filter({hasText: 'AI filled in 3 facts.'}).waitFor();
  await auto.keyboard.type('9');
  assert.equal(await year.inputValue(), '2019');
  assert.equal(await auto.locator('#qEvent').inputValue(), 'save');
  assert.equal(await auto.getByLabel('Teams (A v B)', {exact: true}).inputValue(), 'Paris Saint-Germain v Benfica');
  assert.equal(await auto.getByLabel('Goalkeeper', {exact: true}).inputValue(), 'Gianluigi Donnarumma');
  assert.equal(await auto.getByLabel('Competition', {exact: true}).inputValue(), 'UEFA Champions League');
  assert.equal(await auto.locator('[data-key="verified"]:checked').count(), 0);
  assert.equal(await auto.locator('.fact-ai').count(), 3);
  assert.equal(await auto.getByLabel('Intro (no spoilers)').inputValue(), 'The keeper has no time to think.');
  // The reveal line is there without "Use", follows the facts, and is the designer's once edited.
  const reveal = auto.getByLabel('Reveal line');
  assert.equal(await reveal.inputValue(), 'Save by Gianluigi Donnarumma. Paris Saint-Germain v Benfica. UEFA Champions League, 2019.');
  // Filled facts are marked until they are confirmed, which is optional.
  const needs = () => auto.locator('[data-need="confirm"] th').allTextContents();
  assert.deepEqual(await needs(), ['Goalkeeper', 'Teams (A v B)', 'Year', 'Competition']);
  await auto.locator('#qFactsNeed').filter({hasText: '4 facts not verified. You can upload anyway'}).waitFor();
  assert.equal(await auto.locator('#qProblems').filter({hasText: /verif/i}).count(), 0);
  if (process.env.SHOTS) { await auto.locator('.quiz-facts').scrollIntoViewIfNeeded(); await auto.screenshot({path: `${process.env.SHOTS}/ai-facts.png`}); }
  // An edited fact is the designer's.
  await auto.getByLabel('Goalkeeper', {exact: true}).fill('Odysseas Vlachodimos');
  assert.equal(await auto.locator('.fact-ai:visible').count(), 2);
  assert.match(await reveal.inputValue(), /^Save by Odysseas Vlachodimos\./);
  await auto.getByLabel('Year verified').check();
  assert.deepEqual(await needs(), ['Goalkeeper', 'Teams (A v B)', 'Competition']);
  await reveal.fill('What a save.');
  await year.fill('2021');
  assert.equal(await reveal.inputValue(), 'What a save.');
  await auto.getByRole('button', {name: 'Build it from the facts'}).click();
  assert.match(await reveal.inputValue(), /UEFA Champions League, 2021\.$/);
  // Questions still come from the facts.
  await auto.route('**/quiz/studio/catalog/lookup', route => route.fulfill({status: 502, contentType: 'application/json', body: JSON.stringify({error: 'offline (test)'})}));
  await auto.getByRole('button', {name: 'Build questions from facts'}).click();
  assert.equal(await auto.locator('#qGo option').count(), 3);
  // Asking again replaces only what the AI wrote; an event the designer picks is kept and asked about.
  await auto.locator('#clipPick').selectOption({index: 1});
  await auto.locator('#qEvent').selectOption('penalty');
  await auto.locator('#qFactsStatus').filter({hasText: 'AI filled in'}).waitFor();
  assert.deepEqual([asked.length, asked[1].eventType, asked[1].eventChosen], [2, 'penalty', true]);
  assert.equal(await auto.locator('#qEvent').inputValue(), 'penalty');
  // An intro that names a team stays a suggestion.
  assert.equal(await auto.getByLabel('Intro (no spoilers)').inputValue(), '');
  // A failure is explained and is not repeated by itself.
  await auto.locator('#clipPick').selectOption({index: 2});
  await auto.locator('#qFactsStatus[data-error="true"]').filter({hasText: 'rate limiting'}).waitFor();
  // Clips that had their turn are not sent again.
  await auto.locator('#clipPick').selectOption({index: 0});
  await auto.waitForTimeout(1200);
  await auto.locator('#clipPick').selectOption({index: 2});
  await auto.waitForTimeout(1200);
  assert.equal(asked.length, 3);
  assert.equal(await auto.getByLabel('Goalkeeper', {exact: true}).count(), 0);
  await auto.close();

  assert.deepEqual(errors, []);
  console.log('Clip Studio quiz authoring passed');
} finally {
  await browser.close();
  rmSync(join(packsDir, packId), {recursive: true, force: true});
  rmSync(tmp, {recursive: true, force: true});
}
