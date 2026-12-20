import { episodeCompetition, episodeEra, validatePack, type Episode, type Pack } from './pack.js';
import {
  BASE_POINTS, DIFFICULTY_LABELS, HINT_COST, ERA_KINDS, COMPETITION_KINDS, canLock, fiftyFiftyRemovals, maxEpisodePoints,
  missingRequired, potential, scoreEpisode, shuffle, type Answers, type EpisodeResult, type EpisodeHints,
} from './scoring.js';
import {
  publicFromEpisode, REPORT_LABELS, REPORT_REASONS, type ReportReason, type ReportRequest, type GameStart, type HintResponse, type LockResponse, type PublicEpisode, type PublicQuestion,
} from './protocol.js';
import { wireShell } from './shell.js';

interface PackSummary {
  id: string;
  title: string;
  description?: string;
  episodes: number;
  questions: number;
  origin: 'sample' | 'local' | 'cloud';
  /** 'server' packs are played through the cloud API, which keeps the answers. */
  mode?: 'server';
  base?: string;
}

/** What a locked episode reveals. */
interface Outcome { result: EpisodeResult; correct: Record<string, string>; reveal: string; original: string }

/**
 * One game of a pack. Local packs are scored in the browser; cloud packs are scored by
 * the server, which sends the answers only at lock-in. The UI is the same for both.
 */
interface Game {
  title: string;
  episodes: PublicEpisode[];
  fiftyFifty(ep: PublicEpisode, questionId: string): Promise<string[]>;
  era(ep: PublicEpisode): Promise<string>;
  competition(ep: PublicEpisode): Promise<string>;
  /** The extra-second hint: the URL of the episode's glimpse clip. */
  extraSecond(ep: PublicEpisode): Promise<string>;
  lock(ep: PublicEpisode, answers: Answers, hints: EpisodeHints, streak: number): Promise<Outcome>;
  /** Cloud games only: flags a question for the pack's author after the reveal. */
  report?(ep: PublicEpisode, questionId: string, reason: ReportReason): Promise<void>;
}

interface Session {
  game: Game;
  summary: PackSummary;
  player: string;
  index: number;
  total: number;
  streak: number;
  bestStreak: number;
  results: { episode: PublicEpisode; result: EpisodeResult; reveal: string }[];
  /** Opened from Clip Studio's "Preview as player": a local pack, maybe a single episode. */
  preview?: boolean;
  /**
   * Pass and play: several players take turns on this device. The fields above hold the
   * player whose turn it is; each seat keeps its own copy between turns.
   */
  seats?: Seat[];
  turn?: number;
}

type SeatState = Pick<Session, 'game' | 'player' | 'total' | 'streak' | 'bestStreak' | 'results'>;
interface Seat extends SeatState {
  /** This episode's locked round, kept hidden until every player has had a turn. */
  pending?: Round;
}

const MAX_SEATS = 8;

interface Round {
  episode: PublicEpisode;
  hidden: Record<string, string[]>;
  answers: Answers;
  eraUsed: boolean;
  era?: string;
  competitionUsed?: boolean;
  competition?: string;
  extraSecondUsed?: boolean;
  glimpse?: string;
  busy?: boolean;
  outcome?: Outcome;
  /** Questions reported after the reveal, by question id. */
  reports?: Record<string, ReportReason>;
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

// ---------- Games: local packs and cloud packs ----------

function localGame(pack: Pack, base: string): Game {
  const full = new Map(pack.episodes.map(ep => [ep.id, ep]));
  const episodes = pack.episodes.map(ep => {
    const pub = publicFromEpisode(ep, !!episodeEra(ep), { redacted: base + ep.media.redacted, ...(ep.media.poster ? { poster: base + ep.media.poster } : {}) });
    for (const q of pub.questions) q.options = shuffle(q.options);
    return pub;
  });
  return {
    title: pack.title,
    episodes,
    fiftyFifty: async (ep, qid) => fiftyFiftyRemovals(full.get(ep.id)!.questions.find(q => q.id === qid)!),
    era: async ep => episodeEra(full.get(ep.id)!) ?? '',
    competition: async ep => episodeCompetition(full.get(ep.id)!) ?? '',
    extraSecond: async ep => base + (full.get(ep.id)!.media.glimpse ?? ''),
    lock: async (ep, answers, hints, streak) => {
      const episode = full.get(ep.id)!;
      return {
        result: scoreEpisode(episode, answers, hints, streak),
        correct: Object.fromEntries(episode.questions.map(q => [q.id, q.options.find(o => o.correct)!.id])),
        reveal: episode.reveal,
        original: base + episode.media.original,
      };
    },
  };
}

async function api<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
  const data = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(data.error || `The server answered ${response.status}.`);
  return data as T;
}

async function cloudGame(summary: PackSummary, player: string): Promise<Game> {
  const start = await api<GameStart>('/api/games', { packId: summary.id, player });
  const at = (ep: PublicEpisode, action: string) => `/api/games/${encodeURIComponent(start.gameId)}/episodes/${encodeURIComponent(ep.id)}/${action}`;
  return {
    title: start.pack.title,
    episodes: start.pack.episodes,
    fiftyFifty: async (ep, questionId) => (await api<HintResponse & { removed: string[] }>(at(ep, 'hint'), { type: 'fiftyFifty', questionId })).removed,
    era: async ep => (await api<HintResponse & { era: string }>(at(ep, 'hint'), { type: 'era' })).era,
    competition: async ep => (await api<HintResponse & { competition: string }>(at(ep, 'hint'), { type: 'competition' })).competition,
    extraSecond: async ep => (await api<HintResponse & { glimpse: string }>(at(ep, 'hint'), { type: 'extraSecond' })).glimpse,
    lock: async (ep, answers) => {
      const r = await api<LockResponse>(at(ep, 'lock'), { answers });
      return { result: r.result, correct: r.correct, reveal: r.reveal, original: r.original };
    },
    report: async (ep, questionId, reason) => { await api<{ reported: boolean }>(at(ep, 'report'), { questionId, reason } satisfies ReportRequest); },
  };
}

// ---------- Home ----------

/** The online version, where party rooms and the share QR code work (not the local Clip Studio service). */
const online = () => !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);

async function home(message = '') {
  session = undefined;
  round = undefined;
  app.innerHTML = `<h1 tabindex="-1">Know the game.</h1>
    <p>Watch a redacted clip as often as you like, answer the questions, then see the real footage and your points.</p>
    <section aria-labelledby="packsTitle"><h2 id="packsTitle">Choose a pack</h2>
      <label>Your name<input id="name" maxlength="30" placeholder="Guest" autocomplete="nickname"></label>
      <label>Pass and play: more players on this device <small>(optional, separated by commas)</small><input id="others" maxlength="200" placeholder="Ben, Cy" autocomplete="off"></label>
      <div id="packs" class="packs" aria-busy="true"><p>Loading packs…</p></div>
      <p id="homeStatus" role="status">${esc(message)}</p>
    </section>
    <section aria-labelledby="friendsTitle"><h2 id="friendsTitle">Play with friends</h2>
      <p>On one device, type the other players in <strong>Pass and play</strong> above and take turns.</p>
      <p>With phones and a shared screen, host a party room: the screen shows a QR code, and players scan it with their phone camera to join.</p>
      <p><a class="button" href="/quiz/party">Host a party room</a></p>
      <form id="joinRoom" class="row" action="/quiz/party"><label style="flex:1">Got a room code?<input name="code" id="roomCode" maxlength="4" autocapitalize="characters" autocomplete="off" placeholder="ABCD" required pattern="[A-Za-z]{4}"></label><button>Join room</button></form>
      ${online() ? `<div class="qr-share"><img src="/quiz/qr.svg" alt="QR code that opens this quiz"><p><small>Scan to open this quiz on another phone.</small></p></div>` : ''}
    </section>`;
  focusHeading();
  $<HTMLFormElement>('#joinRoom').onsubmit = event => {
    event.preventDefault();
    location.href = `/quiz/party?code=${encodeURIComponent($<HTMLInputElement>('#roomCode').value.trim().toUpperCase())}`;
  };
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
        if (summary) void start(summary, ($<HTMLInputElement>('#name').value.trim() || 'Guest'), undefined, others());
      };
    });
  } catch {
    list.removeAttribute('aria-busy');
    list.innerHTML = '<p>Packs could not be loaded. Check your connection (or that the local service is running), then reload.</p>';
  }
}

/** Names typed for pass and play, without duplicates of each other or of the first player. */
function others(): string[] {
  const first = ($<HTMLInputElement>('#name').value.trim() || 'Guest').toLowerCase();
  const seen = new Set([first]);
  return $<HTMLInputElement>('#others').value.split(',').map(n => n.replace(/\s+/g, ' ').trim().slice(0, 30))
    .filter(n => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase())).slice(0, MAX_SEATS - 1);
}

async function start(summary: PackSummary, player: string, preview?: { episode?: string }, more: string[] = []) {
  const status = $('#homeStatus');
  status.textContent = `Opening ${summary.title}…`;
  try {
    const names = [player, ...more];
    const games: Game[] = [];
    if (summary.mode === 'server') {
      // Each player gets their own cloud game, so the server scores everyone.
      for (const name of names) games.push(await cloudGame(summary, name));
    } else {
      const response = await fetch(`${summary.base}pack.json`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data: unknown = await response.json();
      const errors = validatePack(data);
      if (errors.length) {
        status.textContent = `This pack has ${errors.length} problem${errors.length > 1 ? 's' : ''}: ${errors.slice(0, 3).join('; ')}`;
        return;
      }
      for (const _ of names) games.push(localGame(data as Pack, summary.base ?? ''));
    }
    if (preview?.episode) {
      for (const game of games) game.episodes = game.episodes.filter(ep => ep.id === preview.episode);
      if (!games[0]!.episodes.length) { status.textContent = `${summary.title} has no saved episode "${preview.episode}". Save it in Clip Studio first.`; return; }
    }
    const fresh = (game: Game, name: string): SeatState => ({ game, player: name, total: 0, streak: 0, bestStreak: 0, results: [] });
    session = { ...fresh(games[0]!, player), summary, index: 0, ...(preview ? { preview: true } : {}) };
    if (names.length > 1) { session.seats = names.map((name, i) => fresh(games[i]!, name)); session.turn = 0; }
    intro();
  } catch (error) {
    status.textContent = summary.mode === 'server' ? `The pack could not be opened: ${(error as Error).message}` : 'The pack could not be opened. Check its pack.json.';
  }
}

// ---------- Intro ----------

function progressBar(s: Session) {
  const n = s.game.episodes.length;
  return `${s.preview ? `<p class="preview-note" role="note"><span class="pill">Preview</span> ${esc(s.summary.title)}, as a player sees it. Nothing is saved.</p>` : ''}
    <div class="row"><small>EPISODE ${s.index + 1} / ${n}</small><small>${s.seats ? esc(s.player) + ' · ' : ''}${plain(s.total)}</small></div>
    <div class="progress" role="progressbar" aria-label="Pack progress" aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="${s.index + 1}"><i style="width:${(100 * (s.index + 1)) / n}%"></i></div>`;
}

function intro() {
  const s = session!;
  const ep = s.game.episodes[s.index]!;
  const optional = ep.questions.filter(q => q.optional).length;
  app.innerHTML = `${progressBar(s)}
    <h1 tabindex="-1">${esc(EVENT_NAMES[ep.eventType])}</h1>
    <section class="intro">
      ${ep.intro ? `<p class="lead">${esc(ep.intro)}</p>` : ''}
      <dl class="facts">
        <div><dt>Questions</dt><dd>${ep.questions.length}${optional ? ` (${optional} optional)` : ''}</dd></div>
        <div><dt>Up to</dt><dd>${plain(maxEpisodePoints(ep))}</dd></div>
        ${s.streak && !s.seats ? `<div><dt>Streak</dt><dd>${s.streak} perfect</dd></div>` : ''}
      </dl>
      <p>The clip is redacted. Replay it as often as you like before you lock your answers.</p>
      ${s.seats ? `<p>Players take turns on this device: ${esc(s.seats.map(x => x.player).join(', '))}. Nobody sees the answers until everyone has locked in.</p>
        <button id="watch">Start with ${esc(s.seats[0]!.player)}</button>` : '<button id="watch">Watch and answer</button>'}
    </section>`;
  focusHeading();
  $('#watch').onclick = s.seats ? () => takeTurn(0) : play;
}

// ---------- Pass and play ----------

const seatState = (s: SeatState): SeatState => ({ game: s.game, player: s.player, total: s.total, streak: s.streak, bestStreak: s.bestStreak, results: s.results });

/** Hands the device to the next player: their scores move into the session, without showing anyone's answers. */
function takeTurn(turn: number) {
  const s = session!;
  Object.assign(s.seats![s.turn!]!, seatState(s));
  s.turn = turn;
  Object.assign(s, seatState(s.seats![turn]!));
  round = undefined;
  app.innerHTML = `${progressBar(s)}
    <h1 tabindex="-1">Pass the device to ${esc(s.player)}</h1>
    <section class="intro"><p class="lead">${esc(s.player)}, it's your turn. Your answers stay hidden from the others.</p>
      <button id="ready">I'm ${esc(s.player)}, show the clip</button></section>`;
  focusHeading();
  $('#ready').onclick = play;
}

/** Locks the current player's answers; the reveal waits for the last player. */
async function lockTurn() {
  const s = session!;
  const r = round!;
  if (r.busy) return;
  r.busy = true;
  renderRound('#lock');
  try {
    r.outcome = await s.game.lock(r.episode, r.answers, used(r), s.streak);
  } catch (error) {
    r.busy = false;
    renderRound('#lock', `${(error as Error).message} Try again.`);
    return;
  }
  r.busy = false;
  s.total += r.outcome.result.total;
  s.streak = r.outcome.result.streak;
  s.bestStreak = Math.max(s.bestStreak, s.streak);
  s.results.push({ episode: r.episode, result: r.outcome.result, reveal: r.outcome.reveal });
  Object.assign(s.seats![s.turn!]!, seatState(s), { pending: r });
  if (s.turn! + 1 < s.seats!.length) takeTurn(s.turn! + 1);
  else groupReveal();
}

/** Everyone has locked in: the original clip, the answers and each player's points. */
function groupReveal() {
  const s = session!;
  const seats = s.seats!;
  const first = seats[0]!.pending!;
  const ep = first.episode;
  const ranked = [...seats].sort((a, b) => b.total - a.total);
  round = first;
  app.innerHTML = `${progressBar(s)}
    <h1 tabindex="-1">${esc(EVENT_NAMES[ep.eventType])}: the answers</h1>
    ${videoBlock(ep, 'original')}
    <section class="reveal" aria-labelledby="revealTitle">
      <h2 id="revealTitle" tabindex="-1">Everyone has locked in</h2>
      <p class="lead">${esc(first.outcome!.reveal)}</p>
      <table class="results"><thead><tr><th>Player</th><th>This episode</th><th>Total</th></tr></thead><tbody>
        ${ranked.map(x => `<tr><td>${esc(x.player)}${x.pending!.outcome!.result.perfect ? ' <span class="pill">Perfect</span>' : ''}</td><td>${pts(x.pending!.outcome!.result.total)}</td><td>${plain(x.total)}</td></tr>`).join('')}
      </tbody></table>
    </section>
    ${ep.questions.map((q, i) => {
      const right = first.outcome!.correct[q.id];
      const label = (id?: string) => q.options.find(o => o.id === id)?.label ?? '';
      return `<section class="question"><h3><span class="num">${i + 1}</span> ${esc(q.prompt)}</h3>
        <p>Answer: <strong>${esc(label(right))}</strong></p>
        <ul class="seat-picks">${seats.map(x => {
          const picked = x.pending!.answers[q.id]?.optionId;
          const res = x.pending!.outcome!.result.questions.find(y => y.questionId === q.id);
          return `<li>${esc(x.player)}: ${picked ? `${picked === right ? '✓' : '✗'} ${esc(label(picked))}` : 'skipped'}${res ? ` · ${pts(res.delta)}` : ''}</li>`;
        }).join('')}</ul></section>`;
    }).join('')}
    <button type="button" id="next">${s.index === s.game.episodes.length - 1 ? 'See final scores' : 'Next episode'}</button>`;
  wireVideo();
  $('#next').onclick = next;
  $('#revealTitle').focus();
}

// ---------- Play ----------

const used = (r: Round): EpisodeHints => ({ era: r.eraUsed, competition: !!r.competitionUsed, extraSecond: !!r.extraSecondUsed });

function play() {
  const ep = session!.game.episodes[session!.index]!;
  round = { episode: ep, hidden: {}, answers: {}, eraUsed: false };
  renderRound();
}

function videoBlock(ep: PublicEpisode, which: 'redacted' | 'original') {
  const src = which === 'original' ? round!.outcome!.original : ep.media.redacted;
  const poster = ep.media.poster ? ` poster="${esc(ep.media.poster)}"` : '';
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
      <p id="clipError" class="warn" role="status" hidden>This clip could not be played. ${session!.summary.mode === 'server' ? 'Check your connection and reload.' : 'Check the file in the pack\'s media folder.'}</p>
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

function questionCard(q: PublicQuestion, index: number) {
  const r = round!;
  const answer = r.answers[q.id] ?? {};
  const locked = !!r.outcome;
  const hidden = new Set(r.hidden[q.id] ?? []);
  const outcome = r.outcome?.result.questions.find(x => x.questionId === q.id);
  const options = q.options.map(o => {
    const chosen = answer.optionId === o.id;
    const right = r.outcome?.correct[q.id] === o.id;
    const state = locked ? (right ? ' correct' : chosen ? ' wrong' : '') : '';
    return `<label class="option${state}${hidden.has(o.id) ? ' removed' : ''}">
        <input type="radio" name="q-${esc(q.id)}" value="${esc(o.id)}" ${chosen ? 'checked' : ''} ${locked || r.busy || hidden.has(o.id) ? 'disabled' : ''}>
        <span>${esc(o.label)}</span>
        ${locked && right ? '<b class="tag">Correct</b>' : locked && chosen ? '<b class="tag">Your answer</b>' : ''}
      </label>`;
  }).join('');
  const fifty = q.allowFiftyFifty !== false;
  const value = potential(q, answer, used(r));
  const reported = r.reports?.[q.id];
  const reportBox = locked && session!.game.report
    ? reported
      ? `<p class="small" role="status">Reported: ${esc(REPORT_LABELS[reported].toLowerCase())}. Thanks.</p>`
      : `<label class="small report">Something off? <select data-report="${esc(q.id)}" ${r.busy ? 'disabled' : ''}>
          <option value="">Report this question…</option>
          ${REPORT_REASONS.map(reason => `<option value="${reason}">${REPORT_LABELS[reason]}</option>`).join('')}
        </select></label>`
    : '';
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
      ${locked ? result + reportBox : `<div class="row tools">
        ${fifty ? `<button type="button" class="secondary" data-fifty="${esc(q.id)}" ${answer.fiftyFifty || r.busy ? 'disabled' : ''}>50/50 (−${HINT_COST.fiftyFifty * 100}%)</button>` : ''}
        <label class="toggle"><input type="checkbox" data-double="${esc(q.id)}" ${answer.double ? 'checked' : ''}> Double or nothing</label>
        ${q.optional && answer.optionId ? `<button type="button" class="link" data-clear="${esc(q.id)}">Skip</button>` : ''}
      </div>`}
    </fieldset>`;
}

function renderRound(focusId?: string, status = '') {
  const s = session!;
  const r = round!;
  const ep = r.episode;
  const locked = !!r.outcome;
  const eraKinds = ep.questions.some(q => ERA_KINDS.has(q.kind));
  const competitionKinds = ep.questions.some(q => COMPETITION_KINDS.has(q.kind));
  const missing = missingRequired(ep, r.answers).length;
  const potentialTotal = ep.questions.reduce((sum, q) => sum + (r.answers[q.id]?.optionId ? potential(q, r.answers[q.id], used(r)) : 0), 0);
  const video = document.querySelector<HTMLVideoElement>('#clip');
  const keepTime = video && !locked ? video.currentTime : 0;
  app.innerHTML = `${progressBar(s)}
    <h1 tabindex="-1">${esc(EVENT_NAMES[ep.eventType])}</h1>
    ${videoBlock(ep, locked ? 'original' : 'redacted')}
    ${locked ? revealSummary() : `<section class="hints">
      <div class="row"><strong>Potential</strong><span class="points small" id="potential" aria-live="polite">${plain(potentialTotal)}</span></div>
      ${ep.hasEra && eraKinds ? `<p>${r.eraUsed ? `Era hint: <strong>${esc(r.era ?? '')}</strong>` : `<button type="button" class="secondary" id="era" ${r.busy ? 'disabled' : ''}>Era hint (−${HINT_COST.era * 100}% on year and team questions)</button>`}</p>` : ''}
      ${ep.hasCompetition && competitionKinds ? `<p>${r.competitionUsed ? `Competition hint: <strong>${esc(r.competition ?? '')}</strong>` : `<button type="button" class="secondary" id="competitionHint" ${r.busy ? 'disabled' : ''}>Competition hint (−${HINT_COST.competition * 100}% on team questions)</button>`}</p>` : ''}
      ${ep.hasGlimpse ? (r.extraSecondUsed
        ? `<figure class="clip glimpse"><video id="glimpse" src="${esc(r.glimpse ?? '')}" controls loop muted playsinline autoplay aria-label="Extra second, unredacted"></video><figcaption>Extra second, unredacted</figcaption></figure>`
        : `<p><button type="button" class="secondary" id="extraSecond" ${r.busy ? 'disabled' : ''}>Extra second (−${HINT_COST.extraSecond * 100}% on every question)</button></p>`) : ''}
    </section>`}
    <form id="answers" novalidate>
      ${ep.questions.map(questionCard).join('')}
      ${locked ? `<button type="button" id="next">${s.index === s.game.episodes.length - 1 ? 'See final score' : 'Next episode'}</button>
           <p id="lockStatus" role="status">${esc(status)}</p>`
        : `<button id="lock" ${canLock(ep, r.answers) && !r.busy ? '' : 'aria-disabled="true"'}>${r.busy ? 'Checking…' : missing ? `Lock answers (${missing} left)` : 'Lock answers'}</button>
           <p id="lockStatus" role="status">${esc(status)}</p>`}
    </form>`;
  wireVideo();
  const clip = $<HTMLVideoElement>('#clip');
  if (keepTime) clip.addEventListener('loadedmetadata', () => { clip.currentTime = keepTime; }, { once: true });
  if (!locked) wireAnswers();
  else wireReveal();
  if (focusId) app.querySelector<HTMLElement>(focusId)?.focus();
}

/** Runs a server call for this round; the round stays as it was if the call fails. */
async function busy(work: () => Promise<void>, focus?: string) {
  const r = round!;
  if (r.busy) return;
  r.busy = true;
  renderRound(focus);
  try {
    await work();
    r.busy = false;
    renderRound(focus);
  } catch (error) {
    r.busy = false;
    if (round === r) renderRound(r.outcome ? '#next' : '#lock', `${(error as Error).message} Try again.`);
  }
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
      void busy(async () => {
        const removed = await session!.game.fiftyFifty(r.episode, qid);
        r.hidden[qid] = removed;
        const answer = { ...r.answers[qid], fiftyFifty: true };
        if (answer.optionId && removed.includes(answer.optionId)) delete answer.optionId;
        r.answers[qid] = answer;
      }, `#card-${CSS.escape(qid)} input:not(:disabled)`);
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
  if (eraButton) eraButton.onclick = () => void busy(async () => { r.era = await session!.game.era(r.episode); r.eraUsed = true; }, '#lock');
  const competitionButton = app.querySelector<HTMLButtonElement>('#competitionHint');
  if (competitionButton) competitionButton.onclick = () => void busy(async () => { r.competition = await session!.game.competition(r.episode); r.competitionUsed = true; }, '#lock');
  const extraButton = app.querySelector<HTMLButtonElement>('#extraSecond');
  if (extraButton) extraButton.onclick = () => void busy(async () => { r.glimpse = await session!.game.extraSecond(r.episode); r.extraSecondUsed = true; }, '#glimpse');
  form.onsubmit = event => {
    event.preventDefault();
    if (r.busy) return;
    const missing = missingRequired(r.episode, r.answers);
    if (missing.length) {
      $('#lockStatus').textContent = `Answer ${missing.length === 1 ? 'question' : 'questions'} ${missing.map(q => r.episode.questions.indexOf(q) + 1).join(', ')} first.`;
      app.querySelector<HTMLElement>(`#card-${CSS.escape(missing[0]!.id)} input:not(:disabled)`)?.focus();
      return;
    }
    void (session!.seats ? lockTurn() : lock());
  };
}

// ---------- Reveal ----------

async function lock() {
  const s = session!;
  const r = round!;
  await busy(async () => {
    const outcome = await s.game.lock(r.episode, r.answers, used(r), s.streak);
    r.outcome = outcome;
    s.total += outcome.result.total;
    s.streak = outcome.result.streak;
    s.bestStreak = Math.max(s.bestStreak, s.streak);
    s.results.push({ episode: r.episode, result: outcome.result, reveal: outcome.reveal });
  }, '#revealTitle');
}

function wireReveal() {
  const r = round!;
  $('#next').onclick = next;
  app.querySelectorAll<HTMLSelectElement>('[data-report]').forEach(select => {
    select.onchange = () => {
      const qid = select.dataset.report!;
      const reason = select.value as ReportReason;
      if (!REPORT_REASONS.includes(reason)) return;
      void busy(async () => {
        await session!.game.report!(r.episode, qid, reason);
        (r.reports ??= {})[qid] = reason;
      }, '#next');
    };
  });
}

function revealSummary() {
  const r = round!;
  const res = r.outcome!.result;
  return `<section class="reveal" aria-labelledby="revealTitle">
      <h2 id="revealTitle" tabindex="-1">${res.total >= 0 ? 'You scored' : 'You lost'} <span class="points">${pts(res.total)}</span></h2>
      <p class="lead">${esc(r.outcome!.reveal)}</p>
      ${res.streakBonus ? `<p>Perfect episode, streak ${res.streak}: bonus ${pts(res.streakBonus)}.</p>` : res.perfect ? `<p>Perfect episode. Streak ${res.streak}.</p>` : ''}
      <p><small>Total ${plain(session!.total)}</small></p>
    </section>`;
}

function next() {
  const s = session!;
  s.index++;
  if (s.seats) {
    for (const seat of s.seats) delete seat.pending;
    // Each episode starts with the first player; the intro shows their score.
    Object.assign(s.seats[s.turn!]!, seatState(s));
    s.turn = 0;
    Object.assign(s, seatState(s.seats[0]!));
  }
  if (s.index < s.game.episodes.length) intro();
  else finish();
}

// ---------- Summary ----------

function finish() {
  const s = session!;
  if (s.seats) { finishSeats(); return; }
  const best = s.results
    .flatMap(({ episode, result }) => result.questions.filter(q => q.correct).map(q => episode.questions.find(x => x.id === q.questionId)!))
    .sort((a, b) => b.difficulty - a.difficulty)[0];
  const max = s.game.episodes.reduce((sum, ep) => sum + maxEpisodePoints(ep), 0);
  app.innerHTML = `<h1 tabindex="-1">Final whistle</h1>
    <section><h2 id="player"></h2>
      <div class="points">${plain(s.total)}</div>
      <p>out of ${plain(max)} without bonuses · best streak ${s.bestStreak}</p>
      ${best ? `<p>Hardest question you got right: “${esc(best.prompt)}” (${DIFFICULTY_LABELS[best.difficulty]}, ${plain(BASE_POINTS[best.difficulty])})</p>` : ''}
      <ol class="episodes">${s.results.map(({ episode, result, reveal }) => `<li><span>${esc(EVENT_NAMES[episode.eventType])}: ${esc(reveal)}</span><b>${pts(result.total)}</b></li>`).join('')}</ol>
      <div class="row"><button id="again">Play again</button><button class="secondary" id="packsBack">Other packs</button></div>
      <p id="homeStatus" role="status"></p>
    </section>`;
  $('#player').textContent = s.player;
  focusHeading();
  $('#again').onclick = () => void start(s.summary, s.player, s.preview ? { episode: previewEpisode() } : undefined).catch(() => {});
  $('#packsBack').onclick = () => void home();
}

/** Pass and play: the final table for everyone who took turns. */
function finishSeats() {
  const s = session!;
  const seats = s.seats!;
  const ranked = [...seats].sort((a, b) => b.total - a.total);
  const top = ranked.filter(x => x.total === ranked[0]!.total);
  app.innerHTML = `<h1 tabindex="-1">Final whistle</h1>
    <section><h2 id="winner"></h2>
      <table class="results"><thead><tr><th>#</th><th>Player</th><th>Points</th><th>Best streak</th></tr></thead><tbody>
        ${ranked.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.player)}</td><td>${plain(x.total)}</td><td>${x.bestStreak}</td></tr>`).join('')}
      </tbody></table>
      <div class="row"><button id="again">Play again</button><button class="secondary" id="packsBack">Other packs</button></div>
      <p id="homeStatus" role="status"></p>
    </section>`;
  $('#winner').textContent = top.length > 1 ? `A draw: ${top.map(x => x.player).join(' and ')}` : `${top[0]!.player} wins`;
  focusHeading();
  $('#again').onclick = () => void start(s.summary, seats[0]!.player, s.preview ? { episode: previewEpisode() } : undefined, seats.slice(1).map(x => x.player)).catch(() => {});
  $('#packsBack').onclick = () => void home();
}

// ---------- Updates and install ----------

/** A game counts as unsaved once a pack is open and not finished. */
const previewEpisode = () => new URLSearchParams(location.search).get('episode') || undefined;

/**
 * Clip Studio's "Preview as player" opens /quiz/?pack=<id>[&episode=<id>]: the saved local pack
 * starts at once, limited to one episode when given. Cloud packs are never previewed.
 */
async function openPreview(packId: string) {
  await home();
  const response = await fetch('/quiz/packs.json', { cache: 'no-store' }).catch(() => undefined);
  const packs = response?.ok ? ((await response.json()) as { packs: PackSummary[] }).packs : [];
  const summary = packs.find(p => p.id === packId && p.mode !== 'server');
  if (!summary) { $('#homeStatus').textContent = `The pack "${packId}" is not saved on this computer.`; return; }
  await start(summary, 'Preview', { episode: previewEpisode() });
}

wireShell(() => !!session && session.index < session.game.episodes.length, 'Reloading ends the current game and its score.');
const previewPack = new URLSearchParams(location.search).get('pack');
void (previewPack ? openPreview(previewPack) : home());
