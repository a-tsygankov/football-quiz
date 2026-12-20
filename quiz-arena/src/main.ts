import { episodeEra, validatePack, type Episode, type Option, type Pack, type Question } from './pack.js';
import {
  BASE_POINTS, DIFFICULTY_LABELS, HINT_COST, ERA_KINDS, canLock, fiftyFiftyRemovals, maxEpisodePoints,
  missingRequired, potential, scoreEpisode, shuffle, type Answers, type EpisodeResult,
} from './scoring.js';
import { QUIZ_VERSION, checkUiVersion } from './version.js';

interface PackSummary {
  id: string;
  title: string;
  description?: string;
  episodes: number;
  questions: number;
  origin: 'sample' | 'local';
  base: string;
}

interface Session {
  pack: Pack;
  base: string;
  player: string;
  index: number;
  total: number;
  streak: number;
  bestStreak: number;
  results: { episode: Episode; result: EpisodeResult }[];
}

interface Round {
  episode: Episode;
  options: Record<string, Option[]>;
  hidden: Record<string, string[]>;
  answers: Answers;
  eraUsed: boolean;
  result?: EpisodeResult;
}

const EVENT_NAMES: Record<Episode['eventType'], string> = {
  goal: 'Goal', save: 'Save', penalty: 'Penalty', miss: 'Miss', card: 'Red card', skill: 'Skill',
};

const app = document.querySelector<HTMLElement>('#app')!;
let session: Session | undefined;
let round: Round | undefined;

const esc = (value: unknown) => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pts = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en')} pts`;
const plain = (n: number) => `${n.toLocaleString('en')} pts`;
const $ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = app) => root.querySelector<T>(selector)!;

function focusHeading() {
  app.querySelector<HTMLElement>('h1')?.focus({ preventScroll: false });
}

// ---------- Home ----------

async function home(message = '') {
  session = undefined;
  round = undefined;
  app.innerHTML = `<h1 tabindex="-1">Know the game.</h1>
    <p>Watch a redacted clip as often as you like, answer the questions, then see the real footage and your points.</p>
    <section aria-labelledby="packsTitle"><h2 id="packsTitle">Choose a pack</h2>
      <label>Your name<input id="name" maxlength="30" placeholder="Guest" autocomplete="nickname"></label>
      <div id="packs" class="packs" aria-busy="true"><p>Loading packs…</p></div>
      <p id="homeStatus" role="status">${esc(message)}</p>
    </section>
    <section><h2>Play with friends</h2><p>Rooms with a shared screen and phones come in a later version.</p></section>`;
  focusHeading();
  const list = $('#packs');
  try {
    const response = await fetch('/quiz/packs.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { packs } = (await response.json()) as { packs: PackSummary[] };
    list.removeAttribute('aria-busy');
    if (packs.length === 0) {
      list.innerHTML = '<p>No packs found. Put a pack folder in <code>quiz-packs/</code> and reload.</p>';
      return;
    }
    list.innerHTML = packs.map(p => `<button class="pack" data-pack="${esc(p.id)}">
        <strong>${esc(p.title)}</strong>
        <small>${p.episodes} episodes · ${p.questions} questions${p.origin === 'sample' ? ' · sample' : ''}</small>
        ${p.description ? `<span>${esc(p.description)}</span>` : ''}
      </button>`).join('');
    list.querySelectorAll<HTMLButtonElement>('button[data-pack]').forEach(button => {
      button.onclick = () => {
        const summary = packs.find(p => p.id === button.dataset.pack);
        if (summary) void start(summary, ($<HTMLInputElement>('#name').value.trim() || 'Guest'));
      };
    });
  } catch {
    list.removeAttribute('aria-busy');
    list.innerHTML = '<p>Packs could not be loaded. Check that the local service is running, then reload.</p>';
  }
}

async function start(summary: PackSummary, player: string) {
  const status = $('#homeStatus');
  status.textContent = `Opening ${summary.title}…`;
  try {
    const response = await fetch(`${summary.base}pack.json`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data: unknown = await response.json();
    const errors = validatePack(data);
    if (errors.length) {
      status.textContent = `This pack has ${errors.length} problem${errors.length > 1 ? 's' : ''}: ${errors.slice(0, 3).join('; ')}`;
      return;
    }
    session = { pack: data as Pack, base: summary.base, player, index: 0, total: 0, streak: 0, bestStreak: 0, results: [] };
    intro();
  } catch {
    status.textContent = 'The pack could not be opened. Check its pack.json.';
  }
}

// ---------- Intro ----------

function progressBar(s: Session) {
  const n = s.pack.episodes.length;
  return `<div class="row"><small>EPISODE ${s.index + 1} / ${n}</small><small>${plain(s.total)}</small></div>
    <div class="progress" role="progressbar" aria-label="Pack progress" aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="${s.index + 1}"><i style="width:${(100 * (s.index + 1)) / n}%"></i></div>`;
}

function intro() {
  const s = session!;
  const ep = s.pack.episodes[s.index]!;
  const optional = ep.questions.filter(q => q.optional).length;
  app.innerHTML = `${progressBar(s)}
    <h1 tabindex="-1">${esc(EVENT_NAMES[ep.eventType])}</h1>
    <section class="intro">
      ${ep.intro ? `<p class="lead">${esc(ep.intro)}</p>` : ''}
      <dl class="facts">
        <div><dt>Questions</dt><dd>${ep.questions.length}${optional ? ` (${optional} optional)` : ''}</dd></div>
        <div><dt>Up to</dt><dd>${plain(maxEpisodePoints(ep))}</dd></div>
        ${s.streak ? `<div><dt>Streak</dt><dd>${s.streak} perfect</dd></div>` : ''}
      </dl>
      <p>The clip is redacted. Replay it as often as you like before you lock your answers.</p>
      <button id="watch">Watch and answer</button>
    </section>`;
  focusHeading();
  $('#watch').onclick = play;
}

// ---------- Play ----------

function play() {
  const ep = session!.pack.episodes[session!.index]!;
  round = {
    episode: ep,
    options: Object.fromEntries(ep.questions.map(q => [q.id, shuffle(q.options)])),
    hidden: {},
    answers: {},
    eraUsed: false,
  };
  renderRound();
}

function videoBlock(ep: Episode, which: 'redacted' | 'original') {
  const src = session!.base + ep.media[which];
  const poster = ep.media.poster ? ` poster="${esc(session!.base + ep.media.poster)}"` : '';
  return `<figure class="clip">
      <video id="clip" src="${esc(src)}"${poster} controls loop muted playsinline preload="auto" ${which === 'original' ? 'autoplay' : ''} aria-label="${which === 'original' ? 'Original clip' : 'Redacted clip'}"></video>
      <figcaption class="row">
        <span id="clipLabel">${which === 'original' ? 'Original footage' : 'Redacted clip'}</span>
        <span class="speed" role="group" aria-label="Playback speed">
          <button type="button" class="chip" data-speed="0.25">¼×</button>
          <button type="button" class="chip" data-speed="0.5">½×</button>
          <button type="button" class="chip" data-speed="1" aria-pressed="true">1×</button>
        </span>
      </figcaption>
      <p id="clipError" class="warn" role="status" hidden>This clip could not be played. Check the file in the pack's media folder.</p>
    </figure>`;
}

function wireVideo() {
  const video = $<HTMLVideoElement>('#clip');
  video.addEventListener('error', () => { $('#clipError').hidden = false; });
  app.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach(button => {
    button.onclick = () => {
      video.playbackRate = Number(button.dataset.speed);
      app.querySelectorAll('[data-speed]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    };
  });
}

function questionCard(q: Question, index: number) {
  const r = round!;
  const answer = r.answers[q.id] ?? {};
  const locked = !!r.result;
  const hidden = new Set(r.hidden[q.id] ?? []);
  const outcome = r.result?.questions.find(x => x.questionId === q.id);
  const options = r.options[q.id]!.map(o => {
    const chosen = answer.optionId === o.id;
    const state = locked ? (o.correct ? ' correct' : chosen ? ' wrong' : '') : '';
    return `<label class="option${state}${hidden.has(o.id) ? ' removed' : ''}">
        <input type="radio" name="q-${esc(q.id)}" value="${esc(o.id)}" ${chosen ? 'checked' : ''} ${locked || hidden.has(o.id) ? 'disabled' : ''}>
        <span>${esc(o.label)}</span>
        ${locked && o.correct ? '<b class="tag">Correct</b>' : locked && chosen ? '<b class="tag">Your answer</b>' : ''}
      </label>`;
  }).join('');
  const fifty = q.allowFiftyFifty !== false;
  const value = potential(q, answer, r.eraUsed);
  const result = outcome
    ? `<p class="delta ${outcome.correct ? 'up' : outcome.correct === false ? 'down' : ''}">${outcome.correct === null ? 'Skipped' : outcome.correct ? 'Right' : 'Wrong'} · ${pts(outcome.delta)}</p>`
    : '';
  return `<fieldset class="question" id="card-${esc(q.id)}" data-question="${esc(q.id)}">
      <legend><span class="num">${index + 1}</span> ${esc(q.prompt)}</legend>
      <p class="meta">
        <span class="level level-${q.difficulty}">${DIFFICULTY_LABELS[q.difficulty]}</span>
        ${q.optional ? '<span class="pill">Optional</span>' : ''}
        <span class="worth" aria-live="polite">${locked ? '' : `Worth ${plain(value)}`}</span>
      </p>
      <div class="options">${options}</div>
      ${locked ? result : `<div class="row tools">
        ${fifty ? `<button type="button" class="secondary" data-fifty="${esc(q.id)}" ${answer.fiftyFifty ? 'disabled' : ''}>50/50 (−${HINT_COST.fiftyFifty * 100}%)</button>` : ''}
        <label class="toggle"><input type="checkbox" data-double="${esc(q.id)}" ${answer.double ? 'checked' : ''}> Double or nothing</label>
        ${q.optional && answer.optionId ? `<button type="button" class="link" data-clear="${esc(q.id)}">Skip</button>` : ''}
      </div>`}
    </fieldset>`;
}

function renderRound(focusId?: string) {
  const s = session!;
  const r = round!;
  const ep = r.episode;
  const locked = !!r.result;
  const era = episodeEra(ep);
  const eraKinds = ep.questions.some(q => ERA_KINDS.has(q.kind));
  const missing = missingRequired(ep, r.answers).length;
  const potentialTotal = ep.questions.reduce((sum, q) => sum + (r.answers[q.id]?.optionId ? potential(q, r.answers[q.id], r.eraUsed) : 0), 0);
  const video = document.querySelector<HTMLVideoElement>('#clip');
  const keepTime = video && !locked ? video.currentTime : 0;
  app.innerHTML = `${progressBar(s)}
    <h1 tabindex="-1">${esc(EVENT_NAMES[ep.eventType])}</h1>
    ${videoBlock(ep, locked ? 'original' : 'redacted')}
    ${locked ? revealSummary() : `<section class="hints">
      <div class="row"><strong>Potential</strong><span class="points small" id="potential" aria-live="polite">${plain(potentialTotal)}</span></div>
      ${era && eraKinds ? `<p>${r.eraUsed ? `Era hint: <strong>${esc(era)}</strong>` : `<button type="button" class="secondary" id="era">Era hint (−${HINT_COST.era * 100}% on year and team questions)</button>`}</p>` : ''}
    </section>`}
    <form id="answers" novalidate>
      ${ep.questions.map(questionCard).join('')}
      ${locked ? `<button type="button" id="next">${s.index === s.pack.episodes.length - 1 ? 'See final score' : 'Next episode'}</button>`
        : `<button id="lock" ${canLock(ep, r.answers) ? '' : 'aria-disabled="true"'}>${missing ? `Lock answers (${missing} left)` : 'Lock answers'}</button>
           <p id="lockStatus" role="status"></p>`}
    </form>`;
  wireVideo();
  const clip = $<HTMLVideoElement>('#clip');
  if (keepTime) clip.addEventListener('loadedmetadata', () => { clip.currentTime = keepTime; }, { once: true });
  if (!locked) wireAnswers();
  else $('#next').onclick = next;
  if (focusId) app.querySelector<HTMLElement>(focusId)?.focus();
}

function wireAnswers() {
  const r = round!;
  const form = $<HTMLFormElement>('#answers');
  form.addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    if (input.type === 'radio') {
      const qid = input.name.slice(2);
      r.answers[qid] = { ...r.answers[qid], optionId: input.value };
      renderRound(`input[name="${CSS.escape(input.name)}"][value="${CSS.escape(input.value)}"]`);
    } else if (input.dataset.double) {
      const qid = input.dataset.double;
      r.answers[qid] = { ...r.answers[qid], double: input.checked };
      renderRound(`[data-double="${CSS.escape(qid)}"]`);
    }
  });
  app.querySelectorAll<HTMLButtonElement>('[data-fifty]').forEach(button => {
    button.onclick = () => {
      const qid = button.dataset.fifty!;
      const q = r.episode.questions.find(x => x.id === qid)!;
      const removed = fiftyFiftyRemovals(q);
      r.hidden[qid] = removed;
      const answer = { ...r.answers[qid], fiftyFifty: true };
      if (answer.optionId && removed.includes(answer.optionId)) delete answer.optionId;
      r.answers[qid] = answer;
      renderRound(`#card-${CSS.escape(qid)} input:not(:disabled)`);
    };
  });
  app.querySelectorAll<HTMLButtonElement>('[data-clear]').forEach(button => {
    button.onclick = () => {
      const qid = button.dataset.clear!;
      r.answers[qid] = { ...r.answers[qid], optionId: undefined };
      renderRound(`#card-${CSS.escape(qid)} input`);
    };
  });
  const eraButton = app.querySelector<HTMLButtonElement>('#era');
  if (eraButton) eraButton.onclick = () => { r.eraUsed = true; renderRound('#lock'); };
  form.onsubmit = event => {
    event.preventDefault();
    const missing = missingRequired(r.episode, r.answers);
    if (missing.length) {
      $('#lockStatus').textContent = `Answer ${missing.length === 1 ? 'question' : 'questions'} ${missing.map(q => r.episode.questions.indexOf(q) + 1).join(', ')} first.`;
      app.querySelector<HTMLElement>(`#card-${CSS.escape(missing[0]!.id)} input:not(:disabled)`)?.focus();
      return;
    }
    lock();
  };
}

// ---------- Reveal ----------

function lock() {
  const s = session!;
  const r = round!;
  r.result = scoreEpisode(r.episode, r.answers, r.eraUsed, s.streak);
  s.total += r.result.total;
  s.streak = r.result.streak;
  s.bestStreak = Math.max(s.bestStreak, s.streak);
  s.results.push({ episode: r.episode, result: r.result });
  renderRound('#revealTitle');
}

function revealSummary() {
  const r = round!;
  const res = r.result!;
  return `<section class="reveal" aria-labelledby="revealTitle">
      <h2 id="revealTitle" tabindex="-1">${res.total >= 0 ? 'You scored' : 'You lost'} <span class="points">${pts(res.total)}</span></h2>
      <p class="lead">${esc(r.episode.reveal)}</p>
      ${res.streakBonus ? `<p>Perfect episode, streak ${res.streak}: bonus ${pts(res.streakBonus)}.</p>` : res.perfect ? `<p>Perfect episode. Streak ${res.streak}.</p>` : ''}
      <p><small>Total ${plain(session!.total)}</small></p>
    </section>`;
}

function next() {
  const s = session!;
  s.index++;
  if (s.index < s.pack.episodes.length) intro();
  else finish();
}

// ---------- Summary ----------

function finish() {
  const s = session!;
  const best = s.results
    .flatMap(({ episode, result }) => result.questions.filter(q => q.correct).map(q => episode.questions.find(x => x.id === q.questionId)!))
    .sort((a, b) => b.difficulty - a.difficulty)[0];
  const max = s.pack.episodes.reduce((sum, ep) => sum + maxEpisodePoints(ep), 0);
  app.innerHTML = `<h1 tabindex="-1">Final whistle</h1>
    <section><h2 id="player"></h2>
      <div class="points">${plain(s.total)}</div>
      <p>out of ${plain(max)} without bonuses · best streak ${s.bestStreak}</p>
      ${best ? `<p>Hardest question you got right: “${esc(best.prompt)}” (${DIFFICULTY_LABELS[best.difficulty]}, ${plain(BASE_POINTS[best.difficulty])})</p>` : ''}
      <ol class="episodes">${s.results.map(({ episode, result }) => `<li><span>${esc(EVENT_NAMES[episode.eventType])}: ${esc(episode.reveal)}</span><b>${pts(result.total)}</b></li>`).join('')}</ol>
      <div class="row"><button id="again">Play again</button><button class="secondary" id="packsBack">Other packs</button></div>
    </section>`;
  $('#player').textContent = s.player;
  focusHeading();
  $('#again').onclick = () => {
    session = { ...s, index: 0, total: 0, streak: 0, bestStreak: 0, results: [] };
    intro();
  };
  $('#packsBack').onclick = () => void home();
}

// ---------- Updates and install ----------
// Follows skills/release-engineering and pwa-reference/UPDATE.md in a-tsygankov/tools.

const banner = document.querySelector<HTMLElement>('#updateNotice')!;
const bannerText = document.querySelector<HTMLElement>('#updateText')!;
let waitingWorker: ServiceWorker | undefined;
let reloading = false;
let registration: ServiceWorkerRegistration | undefined;

/** A game counts as unsaved once a pack is open and not finished. */
const gameInProgress = () => !!session && session.index < session.pack.episodes.length;

function showBanner() {
  bannerText.textContent = 'A new version of Quiz Arena is available.';
  document.querySelector<HTMLButtonElement>('#reload')!.textContent = 'Reload';
  banner.dataset.confirm = '';
  banner.hidden = false;
}

function reloadToUpdate() {
  if (gameInProgress() && banner.dataset.confirm !== 'yes') {
    bannerText.textContent = 'Reloading ends the current game and its score.';
    document.querySelector<HTMLButtonElement>('#reload')!.textContent = 'Reload anyway';
    banner.dataset.confirm = 'yes';
    return;
  }
  reloading = true;
  if (waitingWorker && waitingWorker.state === 'installed') waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  else location.reload();
}

async function checkVersion() {
  if (document.visibilityState !== 'visible') return;
  const result = await checkUiVersion({ ui: QUIZ_VERSION }, '/quiz/version.json');
  if (result.status === 'update') {
    showBanner();
    registration?.update().catch(() => {});
  }
}

function wireShell() {
  document.querySelector('#quizVersion')!.textContent = QUIZ_VERSION;
  document.querySelector<HTMLButtonElement>('#reload')!.onclick = reloadToUpdate;
  document.querySelector<HTMLButtonElement>('#dismiss')!.onclick = () => { banner.hidden = true; };
  void checkVersion();
  window.addEventListener('online', () => void checkVersion());
  window.addEventListener('pageshow', () => void checkVersion());
  document.addEventListener('visibilitychange', () => void checkVersion());

  if ('serviceWorker' in navigator) {
    const sw = navigator.serviceWorker;
    sw.addEventListener('controllerchange', () => {
      if (reloading) location.reload();
      else showBanner(); // another tab activated the release; let this player choose
    });
    const offer = (worker: ServiceWorker) => { waitingWorker = worker; showBanner(); };
    sw.register('/quiz/quiz-worker.js', { scope: '/quiz/', updateViaCache: 'none' }).then(reg => {
      registration = reg;
      const watch = (worker: ServiceWorker | null) => worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && sw.controller) offer(worker);
      });
      if (reg.waiting && sw.controller) offer(reg.waiting);
      watch(reg.installing);
      reg.addEventListener('updatefound', () => watch(reg.installing));
      const check = () => {
        if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(() => {});
      };
      check();
      document.addEventListener('visibilitychange', check);
      window.addEventListener('online', check);
      window.addEventListener('pageshow', check);
      setInterval(check, 15 * 60 * 1000);
    }).catch(error => console.warn('Service worker unavailable', error));
  }

  let pending: (Event & { prompt: () => Promise<void> }) | null = null;
  const install = document.querySelector<HTMLButtonElement>('#install')!;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    pending = event as Event & { prompt: () => Promise<void> };
    install.hidden = false;
  });
  install.onclick = async () => {
    const prompt = pending;
    pending = null;
    install.hidden = true;
    await prompt?.prompt();
  };
  window.addEventListener('appinstalled', () => { pending = null; install.hidden = true; });
}

wireShell();
void home();
