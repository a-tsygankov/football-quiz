// Phase 5 gate: a 4-player party game runs a full pack without a reload.
// Needs the cloud Worker (cd cloud && npm run dev) with the sample pack published (test-cloud.mjs does that).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium, devices} from 'playwright';

const root = new URL('..', import.meta.url).pathname;
const baseURL = process.env.CLOUD_BASE_URL || 'http://127.0.0.1:8787';
const pack = JSON.parse(readFileSync(join(root, 'quiz-arena/packs/sample-classics/pack.json'), 'utf8'));
const label = (q, right) => q.options.find(o => o.correct === right).label;

const browser = await chromium.launch();
const errors = [];
const watch = (page, who) => {
  page.on('pageerror', e => errors.push(`${who}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${who}: ${m.text()}`); });
};
try {
  // The shared screen sets up a room.
  const hostContext = await browser.newContext({baseURL, viewport: {width: 1280, height: 800}, reducedMotion: 'reduce'});
  const host = await hostContext.newPage();
  watch(host, 'host');
  await host.goto('/quiz/party');
  await host.getByLabel('Pack').selectOption('sample-classics');
  // Pub rules ask for an 18+ confirmation.
  await host.getByRole('radio', {name: /^Pub rules/}).check();
  await host.getByRole('button', {name: 'Create room'}).click();
  await host.getByRole('alert').filter({hasText: '18 or older'}).waitFor();
  await host.getByRole('radio', {name: /^Classic/}).check();
  await host.getByRole('button', {name: 'Create room'}).click();
  await host.waitForURL(/\/quiz\/party\?code=[A-Z]{4}&host=1$/);
  const code = new URL(host.url()).searchParams.get('code');
  assert.equal(await host.locator('.code').textContent(), code);
  await host.waitForFunction(() => document.querySelector('.join img')?.naturalWidth > 0);
  await host.evaluate(() => { window.__sameDocument = true; });

  // Four phones join with the room link.
  const names = ['Ann', 'Ben', 'Cy', 'Dee'];
  const phones = [];
  for (const name of names) {
    const context = await browser.newContext({...devices['iPhone 13'], baseURL, reducedMotion: 'reduce'});
    const page = await context.newPage();
    watch(page, name);
    await page.goto(`/quiz/party?code=${code}`);
    await page.getByLabel('Your name').fill(name);
    await page.getByRole('button', {name: 'Join'}).click();
    await page.getByText(`You're in room ${code}`).waitFor();
    phones.push({name, context, page});
  }
  // A taken name is refused with a plain message.
  const dupe = await (await browser.newContext({...devices['iPhone 13'], baseURL})).newPage();
  await dupe.goto(`/quiz/party?code=${code}`);
  await dupe.getByLabel('Your name').fill('ann');
  await dupe.getByRole('button', {name: 'Join'}).click();
  await dupe.getByRole('alert').filter({hasText: 'already playing'}).waitFor();
  await dupe.context().close();

  await host.getByRole('heading', {name: '4 players'}).waitFor();
  await host.getByRole('button', {name: 'Start the game'}).click();

  for (const [i, ep] of pack.episodes.entries()) {
    await host.getByRole('heading', {name: `Episode ${i + 1} of ${pack.episodes.length}`}).waitFor();
    await host.waitForFunction(() => document.querySelector('#clip')?.readyState >= 2);
    // Late players can still join: the shared screen keeps the room's QR code and code in view.
    assert.equal(await host.locator('.join.small img').getAttribute('src'), `/api/rooms/${code}/qr.svg`);
    assert.equal(await host.locator('.join.small .code').textContent(), code);
    assert.match(await host.locator('#clip').getAttribute('src'), /\/media\/clips\/[a-f0-9]{64}\.mp4\?exp=/);
    if (i === 2) {
      // The host pauses: phones say so, then answering resumes.
      await host.getByRole('button', {name: 'Pause'}).click();
      await phones[0].page.getByText('The host paused the game.').waitFor();
      await host.getByRole('button', {name: 'Resume'}).click();
      await phones[0].page.getByRole('button', {name: 'Lock in answers'}).waitFor();
    }
    for (const [p, phone] of phones.entries()) {
      const page = phone.page;
      // Episode 2: Cy's phone reloads mid-answer and rejoins with the same seat.
      if (i === 1 && phone.name === 'Cy') {
        await page.reload();
        await page.getByText(`Episode 2 of ${pack.episodes.length}`).waitFor();
      }
      await page.getByText(`Episode ${i + 1} of ${pack.episodes.length}`).waitFor();
      for (const q of ep.questions.filter(q => !q.optional)) {
        // Ann is always right; the others get the first question wrong.
        const right = p === 0 || q !== ep.questions[0];
        await page.locator(`#card-${q.id}`).getByLabel(label(q, right), {exact: true}).check();
      }
      if (i === 0 && p === 1) {
        // Ben takes the extra second: only his phone gets the glimpse clip.
        await page.getByRole('button', {name: /Extra second/}).click();
        await page.waitForFunction(() => document.querySelector('#glimpse')?.readyState >= 2);
        // The answers he already picked survive the re-render.
        assert.equal(await page.locator('input[type=radio]:checked').count(), ep.questions.filter(q => !q.optional).length);
        assert.equal(await phones[0].page.locator('#glimpse').count(), 0);
      }
      if (i === 0 && p === 0) {
        await page.locator('#card-scorer').getByRole('button', {name: /50\/50/}).click();
        await page.waitForFunction(() => document.querySelectorAll('#card-scorer .option.removed').length === 2);
        // The chosen answer survives the re-render that the hint causes.
        assert.equal(await page.locator('#card-scorer input:checked').count(), 1);
      }
      await page.getByRole('button', {name: 'Lock in answers'}).click();
      await page.getByText(/Locked in|Revealing|\+\d+ pts|pts/).first().waitFor();
    }
    await host.getByRole('heading', {name: `Episode ${i + 1} of ${pack.episodes.length}: the answers`}).waitFor();
    await host.getByText(ep.reveal).waitFor();
    await host.waitForFunction(() => /\/media\/clips\//.test(document.querySelector('#clip')?.src ?? ''));
    for (const phone of phones) await phone.page.getByText(ep.reveal).waitFor();
    if (i === 0) {
      // 150 (50/50) + 200 + 200 = 550, +10% perfect = 605.
      await phones[0].page.locator('.points').filter({hasText: '+605 pts'}).waitFor();
      // Ben reports a question after the reveal.
      await phones[1].page.getByLabel(/Something off/).first().selectOption('wrong');
      await phones[1].page.getByText('Reported: the answer is wrong. Thanks.').waitFor();
    }
    await host.getByRole('button', {name: i + 1 < pack.episodes.length ? 'Next episode' : 'See final scores'}).click();
  }

  await host.getByRole('heading', {name: 'Final whistle: Ann wins'}).waitFor();
  assert.equal(await host.evaluate(() => window.__sameDocument), true, 'the shared screen never reloaded');
  assert.equal(await host.locator('table.results tr').count(), names.length + 1);
  for (const phone of phones) await phone.page.getByRole('heading', {name: 'Final whistle'}).waitFor();
  // The service worker's first install is not reported as an update.
  for (const page of [host, ...phones.map(p => p.page)]) assert.equal(await page.locator('#updateNotice').isHidden(), true);
  await phones[0].page.getByText(`You finished 1 of ${names.length}`).waitFor();
  const size = await phones[1].page.evaluate(() => ({width: innerWidth, content: document.documentElement.scrollWidth}));
  assert.ok(size.content <= size.width, JSON.stringify(size));

  // The finished game shows up in the results history.
  await host.goto('/quiz/party');
  await host.getByRole('heading', {name: 'Recent games'}).waitFor();
  await host.getByText(/Classic · Ann \d+/).first().waitFor();

  // The only expected error: the refused Pub rules room (no 18+ confirmation).
  // Teams: the same phones join a new room; each question goes to the team's majority vote.
  await host.getByLabel('Pack').selectOption('sample-classics');
  await host.getByRole('radio', {name: /^Teams/}).check();
  await host.getByRole('button', {name: 'Create room'}).click();
  await host.waitForURL(/host=1$/);
  const teamCode = new URL(host.url()).searchParams.get('code');
  for (const phone of phones) {
    await phone.page.goto(`/quiz/party?code=${teamCode}`);
    await phone.page.getByLabel('Your name').fill(phone.name);
    await phone.page.getByRole('button', {name: 'Join'}).click();
  }
  await host.getByRole('heading', {name: '4 players'}).waitFor();
  await host.getByText('Team Red').waitFor();
  await host.getByRole('button', {name: 'Start the game'}).click();
  const ep = pack.episodes[0];
  // Red is Ann and Cy (both right); Blue is Ben and Dee (both wrong).
  for (const [p, phone] of phones.entries()) {
    await phone.page.getByText('majority vote').waitFor();
    for (const q of ep.questions.filter(q => !q.optional)) await phone.page.locator(`#card-${q.id}`).getByLabel(label(q, p % 2 === 0), {exact: true}).check();
    await phone.page.getByRole('button', {name: 'Lock in answers'}).click();
    await phone.page.getByText(/Locked in|Revealing|Team Red said|Your team said/).first().waitFor();
  }
  await host.getByText(ep.reveal).waitFor();
  await phones[0].page.getByText(`Your team said ${label(ep.questions[0], true)}`).first().waitFor();
  await phones[3].page.getByText(`Your team said ${label(ep.questions[0], false)}`).first().waitFor();
  const teams = await host.locator('.board.teams li').allTextContents();
  assert.match(teams[0], /Team Red[\s\S]*Ann[\s\S]*Cy/);
  assert.match(teams[1], /Team Blue[\s\S]*0 pts/);
  host.once('dialog', d => d.accept());
  await host.getByRole('button', {name: 'Next episode'}).waitFor();
  await host.getByRole('button', {name: 'Next episode'}).click();
  await host.getByRole('button', {name: 'End the game'}).click();
  await host.getByRole('heading', {name: 'Final whistle: Team Red wins'}).waitFor();
  await phones[2].page.getByText('Team Red finished 1 of 2').waitFor();

  assert.deepEqual(errors, ['host: Failed to load resource: the server responded with a status of 400 (Bad Request)']);
  console.log(`A ${names.length}-player party game ran all ${pack.episodes.length} episodes in room ${code} without a reload`);
} finally {
  await browser.close();
}
