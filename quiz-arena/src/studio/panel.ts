// Clip Studio's quiz panel: facts, questions, options and masks for the active
// timeline episode, saved into a local pack by the service. Loaded by the editor
// (clip-studio/index.html) as a module; talks to the editor through window.clipStudio.

import {
  FACT_LABELS, NO_QUESTIONS, TEMPLATES, draftProblems, emptyDraft, factKindsFor, fillSuggestions, fromEpisode,
  addQuestion, applyAiFacts, applyAiIntro, givesAway, factNeed, revealFollows, revealFromFacts, syncReveal, isUntouched, makeCorrect, answerPadding, answerProblem, answerRange, generateQuestions, leakWarnings, newQuestionKinds, removeQuestion, restoreQuestion, skippedKinds, slug, suggest, toEpisode, isOnline, waitingClips, type Problem, type ProblemPlace, type UploadRecord, type AiFact, type EpisodeDraft, type OptionDraft, type QuestionDraft, type AnswerPart,
} from '../authoring.js';
import {
  Catalog, ENTITY_KINDS, PLAYER_KINDS, estimateDifficulty, splitTeams, suggestEntities,
  type Entity, type Pick, type RuleSet,
} from '../distractors.js';
import { EVENT_TYPES, OPTIONS_PER_QUESTION, type Difficulty, type EventType, type FactKind, type Pack } from '../pack.js';
import { BASE_POINTS, DIFFICULTY_LABELS, calibratedDifficulty } from '../scoring.js';
import { REPORT_REASONS, type ReportReason } from '../protocol.js';
import {
  clipOutcome, failRun, finishUpload, keepRun, packClipStatus, parseLog, runOutcome, setClip, startSending,
  type ClipOrigin, type Run, type RunClip,
} from './history.js';

interface Active { id: string; index: number; name: string; start: number; end: number }
interface EditorState {
  source: string | null; duration: number; fps: number; busy: boolean; sourceTitle: string;
  crop: number[]; filter: string; hideCaptions: boolean; resolution: string | number; active: Active | null; clipIds: string[]; clips: (Active & { selected: boolean })[];
}
interface Bridge {
  state(): EditorState;
  call(path: string, body: unknown): Promise<Record<string, unknown>>;
  setBusy(value: boolean): void;
  seek(seconds: number): void;
  /** JPEG frames of a source that exists only in the browser, or null when the service has it. */
  frames?(start: number, end: number): Promise<{ t: number; data: string }[] | null>;
  /** Set by this panel: the masks of the episodes with these source ranges, for exports and the preview. */
  masksFor?(ranges: Range[]): Mask[];
  /** Set by this panel, for exports: the answer video of each of these clips, and why it cannot be made yet. */
  answersFor?(clips: Range[]): (AnswerPart & { chosen: boolean; problem: string | null })[];
  /** Set by this panel, for the answer preview: the active clip's answer video. */
  answer?: { chosen(): AnswerPart | null; range(): AnswerPart; problem(): string | null; choose(part: AnswerPart | null): void };
  /** Shows a clip of the open video on the timeline, adding it when it is not there. Returns why it cannot, or null. look: used when the timeline is empty. */
  openClip(clip: Range, look?: Look): string | null;
  /** Goes to Import and asks for this video, with its YouTube link when it had one. */
  askForVideo(title: string, why: string): void;
  /** A line above the timeline. */
  tell(text: string, error?: boolean): void;
  /** The opened video file an answer names, or null after a reload. */
  answerFile(name: string): { id: string; duration: number } | null;
}
interface Range { id?: string; start: number; end: number }
/** A rectangle in percent of the source frame, shown between two source times. */
export interface Mask { x: number; y: number; w: number; h: number; start: number; end: number; questionId?: string }
/** answer: the part of the source or of another file to show at the reveal; missing means the clip with its padding. */
interface Entry {
  draft: EpisodeDraft; masks: Mask[]; answer?: AnswerPart | null;
  /** The AI helper has had its turn at this clip's facts, so it does not start by itself again. */
  aiAsked?: boolean;
  /** The designer chose the event type, so the AI does not change it. */
  eventChosen?: boolean;
  /** The last save from this page: what was rendered, and the save it became. */
  saved?: { content: string; at: string };
}
/** A stored draft: under its clip's id, with the video and range it was last seen at. */
interface Stored extends Entry { touched: number; title?: string; start?: number; end?: number }
interface PackInfo { id: string; title: string; episodes: number }
/** The picture settings a clip was saved with. */
interface Look { crop?: number[]; filter?: string; hideCaptions?: boolean; resolution?: string | number }
interface StudioEpisode extends Look { savedAt?: string; sourceTitle?: string; start?: number; end?: number; masks?: Mask[]; answer?: AnswerPart | null }

const bridge = (window as unknown as { clipStudio: Bridge }).clipStudio;
/** The online studio (/studio/ on the quiz Worker): packs are cloud drafts, and the designer signs in. */
const CLOUD = document.documentElement.dataset.host === 'cloud';
const SERVER = CLOUD ? 'The quiz server' : 'The local service';
/** Online only: whether this browser holds a studio session. */
let session: { configured: boolean; signedIn: boolean; error?: string } = { configured: true, signedIn: !CLOUD };
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const body = $('quizBody');
const layer = $('maskLayer');
const panel = $('quizPanel');
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;

const STORE = 'clip-studio-quiz-drafts';
const NEW = '__new__';
let packs: PackInfo[] = [];
let packId = localStorage.getItem('clip-studio-quiz-pack') || NEW;
let newTitle = '';
/** New titles for saved packs, by id; the next save writes them. */
const renamed = new Map<string, string>();
let renaming = false;
/** The question on screen; the others are one step away. */
let current = 0;
/** Which sections below the question the designer opened or closed. */
const sections = new Map<string, boolean>();
let loaded: { pack: Pack; studio: UploadRecord & { episodes: Record<string, StudioEpisode> } } | null = null;
let drawing = false;
/** Saving or uploading a clip, for the status beside the button. */
let working = '';
/** Why the last save or upload failed. It stays beside the button, which is always in view, until the next edit or try. */
let failed = '';
let message: { text: string; error: boolean; links?: [string, string][]; undo?: () => void; /** About a save or an upload, so Export shows it too. */ job?: boolean } | null = null;
let lastKey = '';
let lastRange = '';

// Wrong-option engine state: the catalog and rules come from the service.
let catalog: Catalog | null = null;
let rules: RuleSet | null = null;
/** Per question kind: a problem from the last suggestion, or a difficulty hint. */
const notes = new Map<string, { problem?: string; hint?: { difficulty: Difficulty; reasons: string[] } }>();
const busyKinds = new Set<string>();

/** A wrong option the AI suggested, with why players would believe it. inPool is false for its own ideas. */
interface AiOption { label: string; why: string; inPool: boolean }
interface AiResult {
  eventType?: EventType;
  facts: AiFact[]; intro: string; reveal: string; prompts: { kind: FactKind; prompt: string }[];
  picks: { kind: FactKind; options: AiOption[] }[]; notes: string; model: string;
}
/** "Ask AI" on one question: ranked options and concerns about the current ones. */
type AiOptionsState = { state: 'running'; controller: AbortController } | { state: 'failed'; error: string }
  | { state: 'done'; options: AiOption[]; concerns: { label: string; why: string }[]; model: string; asked: string };
const aiOptions = new Map<FactKind, AiOptionsState>();
/** The AI helper's states, as the ui-ai skill lists them. */
type AiState = { state: 'idle' } | { state: 'running'; controller: AbortController } | { state: 'done'; result: AiResult; at: Date }
  | { state: 'cancelled' } | { state: 'failed'; error: string; retry: boolean };
let ai: AiState = { state: 'idle' };
/** Clips whose automatic request failed on this page; they wait for the designer to ask. */
const autoFailed = new Set<string>();
/** The key or the model is refused: asking for every clip would fail the same way. */
let autoOff = false;
let autoTimer: { key: string; id: number } | null = null;
let aiAvailable: { available: boolean; reason?: string; model?: string; label?: string } = { available: false };
let cloud: { configured: boolean; url?: string; error?: string } = { configured: false };

// ---------- Drafts, kept in localStorage so a reload or an update never loses them ----------

function readStore(): Record<string, Stored> {
  try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return {}; }
}
function keyOf(s: EditorState) {
  return s.active?.id ?? '';
}
const rangeKey = (title: string, r: { start: number; end: number }) => `${title}|${r.start.toFixed(3)}|${r.end.toFixed(3)}`;
/**
 * A clip without a draft takes the one written for exactly this range: stored under the range
 * by editors before 0.18, or left by a clip that is no longer on the timeline.
 */
function adopt(store: Record<string, Stored>, s: EditorState): Stored | null {
  const range = rangeKey(s.sourceTitle, s.active!);
  const found = Object.keys(store).find(k => k === range)
    ?? Object.keys(store).find(k => {
      const e = store[k]!;
      return e.title !== undefined && !s.clipIds.includes(k) && rangeKey(e.title, { start: e.start!, end: e.end! }) === range;
    });
  if (!found) return null;
  const e = store[found]!;
  delete store[found];
  return e;
}
function entry(): Entry | null {
  const s = bridge.state();
  const key = keyOf(s);
  if (!key) return null;
  const store = readStore();
  if (!store[key]) {
    store[key] = adopt(store, s)
      ?? { draft: emptyDraft('goal', `${slug(s.sourceTitle || 'episode').slice(0, 40)}-${String(s.active!.index + 1).padStart(2, '0')}`), masks: [], touched: Date.now() };
  }
  const e = store[key]!, { start, end } = s.active!;
  if (e.title !== s.sourceTitle || e.start !== start || e.end !== end) {
    Object.assign(e, { title: s.sourceTitle, start, end });
    save(store);
  }
  if (syncReveal(e.draft)) save(store);
  return e;
}
const isBlank = ({ draft: d, masks, answer }: Entry) => !masks.length && !answer && !d.questions.length && !d.intro && !d.reveal && !d.facts.some(f => f.value || f.source);
function save(store: Record<string, Stored>) {
  // Clips nobody wrote anything for go first, so they never push out real work.
  const keys = Object.keys(store).sort((a, b) => Number(isBlank(store[a]!)) - Number(isBlank(store[b]!)) || store[b]!.touched - store[a]!.touched);
  for (const k of keys.slice(60)) delete store[k];
  localStorage.setItem(STORE, JSON.stringify(store));
}
/** The stored drafts of these clips; undefined for a clip nobody has opened yet. */
function entriesOf(clips: Range[]): (Stored | undefined)[] {
  const title = bridge.state().sourceTitle, store = readStore();
  return clips.map(r => store[r.id ?? ''] ?? store[rangeKey(title, r)]);
}
bridge.masksFor = ranges => entriesOf(ranges).flatMap(e => e?.masks ?? []);
bridge.answersFor = clips => {
  const { duration } = bridge.state(), entries = entriesOf(clips);
  return clips.map((clip, i) => {
    const chosen = entries[i]?.answer;
    return { ...answerRange(clip, chosen, duration), chosen: !!chosen, problem: issueOf(clip, chosen) };
  });
};
bridge.answer = {
  chosen: () => entry()?.answer ?? null,
  range: () => answerOf(entry()!),
  problem: () => answerIssue(entry()!),
  choose: part => update(e => { e.answer = part; }),
};
document.dispatchEvent(new CustomEvent('clipstudio:masks'));
/** The active clip's answer video. */
function answerOf(e: Entry) {
  const s = bridge.state();
  return answerRange(s.active!, e.answer, s.duration);
}
/** Why the answer video cannot be made yet, or null. */
function answerIssue(e: Entry): string | null {
  return issueOf(bridge.state().active!, e.answer);
}
function issueOf(clip: Range, chosen: AnswerPart | null | undefined): string | null {
  const { duration } = bridge.state(), part = answerRange(clip, chosen, duration);
  if (!chosen?.file) return answerProblem(part, duration);
  const name = chosen.file, file = bridge.answerFile(name);
  return file ? answerProblem(part, file.duration) : `Choose the answer video "${name}" again: this page cannot reopen a file by itself. Press "Choose file" in the Answer video box, or switch to "Same clip".`;
}
function update(change: (e: Entry) => void, rerender = false) {
  const s = bridge.state();
  const key = keyOf(s);
  const store = readStore();
  const e = store[key];
  if (!e) return;
  change(e);
  syncReveal(e.draft);
  failed = '';
  e.touched = Date.now();
  save(store);
  document.dispatchEvent(new CustomEvent('clipstudio:masks'));
  if (rerender) render(); else { renderProblems(); drawMasks(); summary(); }
}

// ---------- Packs ----------

async function loadSession() {
  if (!CLOUD) return;
  try {
    session = await (await fetch('/quiz/studio/session', { cache: 'no-store' })).json();
  } catch { session = { configured: true, signedIn: false, error: 'The quiz server could not be reached. Check the connection and reload.' }; }
}

async function signIn(token: string) {
  setCodeLogin(null);
  try {
    const r = await fetch('/quiz/studio/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    const d = await r.json();
    session = r.ok ? { configured: true, signedIn: true } : { configured: r.status !== 503, signedIn: false, error: d.error || 'Sign-in failed.' };
  } catch { session = { configured: true, signedIn: false, error: 'The quiz server could not be reached.' }; }
  if (session.signedIn) { await loadCatalog(); await loadPacks(); } else render();
}

async function signOut() {
  try { await fetch('/quiz/studio/session', { method: 'DELETE' }); } catch { /* the cookie expires anyway */ }
  session = { configured: true, signedIn: false };
  setCodeLogin(null);
  catalog = null; rules = null; packs = []; loaded = null;
  render();
}

// Signing in with a code: this browser shows it, and the author's computer, which holds the studio
// token, approves it. The secret proves to the server that this is the browser that asked. It is
// kept for this tab, because a phone may drop the page while the author is in another app.
interface CodeLogin { code: string; secret: string; until: number }
const CODE_KEY = 'clip-studio-code-login';
let codeLogin: CodeLogin | null = null;
let codeTimer = 0;

function setCodeLogin(value: CodeLogin | null) {
  codeLogin = value;
  clearTimeout(codeTimer);
  try {
    if (value) sessionStorage.setItem(CODE_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(CODE_KEY);
  } catch { /* private browsing: the code still works while the page stays open */ }
}

async function askForCode() {
  try {
    const r = await fetch('/quiz/studio/session/code', { method: 'POST' });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'No code could be made. Try again, or sign in with the studio token.');
    setCodeLogin({ code: d.code, secret: d.secret, until: Date.now() + d.expiresIn * 1000 });
    session = { configured: true, signedIn: false };
    codeTimer = window.setTimeout(checkCode, 3000);
  } catch (e) {
    session = { configured: true, signedIn: false, error: e instanceof TypeError ? 'The quiz server could not be reached. Check the connection and try again.' : (e as Error).message };
  }
  render();
}

async function checkCode() {
  clearTimeout(codeTimer);
  const login = codeLogin;
  if (!login || document.hidden) return;
  try {
    const r = await fetch('/quiz/studio/session/code/finish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: login.secret }) });
    const d = await r.json();
    if (codeLogin !== login) return;
    if (r.ok && d.signedIn) {
      setCodeLogin(null);
      session = { configured: true, signedIn: true };
      await loadCatalog();
      await loadPacks();
      return;
    }
    if (r.status === 404) {
      setCodeLogin(null);
      session = { configured: true, signedIn: false, error: d.error };
      render();
      return;
    }
  } catch { /* offline for a moment: ask again */ }
  if (codeLogin === login) codeTimer = window.setTimeout(checkCode, 3000);
}

if (CLOUD) {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void checkCode(); });
  try {
    const kept = JSON.parse(sessionStorage.getItem(CODE_KEY) ?? 'null') as CodeLogin | null;
    if (kept && kept.until > Date.now()) codeLogin = kept;
  } catch { /* nothing kept */ }
}

/** Online sign-in: the studio token is exchanged for a session cookie and never stored by the page. */
function renderSignIn() {
  $('quizPack').innerHTML = '';
  body.innerHTML = `<form class="quiz-signin" id="qSignIn">
      <p>${session.configured ? 'Sign in to import YouTube links, save clips into online packs, use the AI helper and upload. Cutting and exporting work without signing in.' : 'The online studio is not set up: the Worker has no STUDIO_TOKEN.'}</p>
      ${session.configured ? `<label>Studio token<input id="qToken" type="password" autocomplete="current-password" required></label>
      <div class="buttons"><button class="accent" type="submit">Sign in</button>${codeLogin ? '' : '<button id="qCode" type="button">Sign in with a code</button>'}</div>` : ''}
      ${codeLogin ? `<div class="quiz-code" role="status"><p>Your code, good for 10 minutes:</p><strong>${esc(codeLogin.code)}</strong>
        <p>Approve it on your computer, in the football-quiz folder: <code>python clip-studio/approve_login.py ${esc(codeLogin.code)}</code>. This page then signs in by itself.</p>
        <button id="qCodeCancel" type="button">Cancel code</button></div>` : ''}
      ${session.error ? `<p class="quiz-ai-status" role="alert" data-error="true">${esc(session.error)}</p>` : ''}
    </form>`;
  const form = document.getElementById('qSignIn') as HTMLFormElement;
  form.onsubmit = ev => {
    ev.preventDefault();
    const token = (document.getElementById('qToken') as HTMLInputElement | null)?.value ?? '';
    if (token) void signIn(token);
  };
  const ask = document.getElementById('qCode');
  if (ask) ask.onclick = () => void askForCode();
  const cancel = document.getElementById('qCodeCancel');
  if (cancel) cancel.onclick = () => { setCodeLogin(null); render(); };
}

async function loadCatalog() {
  if (!session.signedIn) return;
  try {
    const r = await fetch('/quiz/studio/catalog', { cache: 'no-store' });
    const d = (await r.json()) as { entities: Entity[]; rules: RuleSet };
    catalog = new Catalog(d.entities);
    rules = d.rules;
  } catch { catalog = null; rules = null; }
  try {
    aiAvailable = await (await fetch('/quiz/studio/ai', { cache: 'no-store' })).json();
  } catch { aiAvailable = { available: false, reason: `${SERVER} could not be reached. ${CLOUD ? 'Check the connection' : 'Check that Clip Studio is running'}, then reload the page.` }; }
  try {
    cloud = await (await fetch('/quiz/studio/cloud', { cache: 'no-store' })).json();
  } catch { cloud = { configured: false, error: `${SERVER} could not be reached. ${CLOUD ? 'Check the connection' : 'Check that Clip Studio is running'}, then reload the page.` }; }
}

async function loadPacks() {
  if (!session.signedIn) { render(); return; }
  try {
    const r = await fetch('/quiz/studio/packs', { cache: 'no-store' });
    const d = (await r.json()) as { packs: PackInfo[] };
    packs = d.packs;
  } catch { packs = []; }
  if (packId !== NEW && !packs.some(p => p.id === packId)) packId = NEW;
  await loadPack();
}
/** Answer counts from online play, by episode and question id, for the selected pack. */
let calibration: Record<string, { questions: Record<string, { answered: number; correct: number; reports?: Partial<Record<ReportReason, number>>; review?: { pulled: boolean } }> }> = {};

async function loadCalibration(id: string) {
  calibration = {};
  if (id === NEW) return; // the service answers 503 when publishing is not set up
  try {
    const r = await fetch(`/quiz/studio/packs/${encodeURIComponent(id)}/stats`, { cache: 'no-store' });
    if (r.ok && id === packId) { calibration = (await r.json()).episodes ?? {}; renderInPlace(); }
  } catch { /* offline: no suggestions */ }
}

async function loadPack() {
  loaded = null;
  void loadCalibration(packId);
  if (packId !== NEW) {
    try {
      const r = await fetch(`/quiz/studio/packs/${encodeURIComponent(packId)}`, { cache: 'no-store' });
      if (r.ok) loaded = await r.json();
    } catch { /* service stopped; the form still works */ }
  }
  renderInPlace(); // the designer may already be typing
  autoFill();
}
function packMeta() {
  if (packId === NEW) return { id: slug(newTitle), title: newTitle.trim() };
  const p = packs.find(x => x.id === packId);
  return { id: packId, title: renamed.get(packId) ?? loaded?.pack.title ?? p?.title ?? packId };
}

// ---------- Rendering ----------

function summary() {
  renderBadges();
  const s = bridge.state();
  const e = s.active ? entry() : null;
  $('quizSummary').textContent = !s.source ? 'Import footage, or upload a saved pack in Export'
    : !s.active ? 'Select a clip'
    : `${s.active.name} · ${e!.draft.questions.length} question${e!.draft.questions.length === 1 ? '' : 's'} · ${{ missing: 'draft', ready: 'ready to upload', online: 'uploaded' }[clipState(e!)]}`;
}

/** A clip on the timeline with its draft; no draft when nobody has opened it under Quiz questions. */
interface Slot { clip: Active & { selected: boolean }; e: Entry | undefined }
function slots(): Slot[] {
  const { clips } = bridge.state(), entries = entriesOf(clips);
  return clips.map((clip, i) => { const e = entries[i]; if (e) syncReveal(e.draft); return { clip, e }; });
}
/** What still keeps the clip from being saved or uploaded, apart from the pack's title. */
function contentProblems(e: Entry, clip: Active, all: Slot[]): Problem[] {
  const answer = issueOf(clip, e.answer);
  // Two clips with one id would replace each other in the pack.
  const twin = all.find(o => o.clip.id !== clip.id && o.e && !isBlank(o.e) && o.e.draft.id === e.draft.id);
  const length = clip.end - clip.start;
  return [
    ...draftProblems(e.draft),
    ...(length > MAX_CLIP_SECONDS + 0.01 ? [{ at: 'trim' as const, text: `The clip is ${length.toFixed(1)} s long, and a quiz clip can be up to ${MAX_CLIP_SECONDS} s. Trim it in Cut clips.` }] : []),
    ...(answer ? [{ at: 'answer' as const, text: answer }] : []),
    ...e.masks.flatMap((m, mask) => (m.start >= 0 && m.start < m.end ? [] : [{ at: 'mask' as const, mask, text: `Mask ${mask + 1} ends before it starts. Under Masks, set To later than From, or remove the mask.` }])),
    ...(twin ? [{ at: 'id' as const, text: `Change the clip id: ${twin.clip.name} uses "${e.draft.id}" too. Under "Clip details and facts", type another one, such as "${freeId(e.draft.id, all)}".` }] : []),
  ];
}
const MAX_CLIP_SECONDS = 60;
function freeId(id: string, all: Slot[]) {
  const used = new Set([...all.map(o => o.e?.draft.id), ...(loaded?.pack.episodes ?? []).map(x => x.id)]);
  let n = 2;
  while (used.has(`${id.slice(0, 60)}-${n}`)) n++;
  return `${id.slice(0, 60)}-${n}`;
}
/** Why the pack cannot be saved under its title, or null. */
function titleProblem(): string | null {
  return packMeta().title ? null
    : packId === NEW ? 'The new pack has no title. Type one at the top, beside Pack, or choose a saved pack there.'
    : 'The pack has no title. Press the pencil beside Pack in Quiz questions and type one.';
}
function clipProblems(e: Entry, clip = bridge.state().active!): Problem[] {
  const title = titleProblem();
  return [...(title ? [{ at: 'pack-title' as const, text: title }] : []), ...contentProblems(e, clip, slots())];
}

/** Goes to the field that a problem is about. */
function showProblem(p: Problem) {
  if (p.at === 'trim') $('tabCut').click(); else if (panel.hidden) $('tabQuiz').click();
  const open = { id: 'facts', reveal: 'facts', mask: 'masks' }[p.at as string];
  if (open) sections.set(open, true);
  if (p.at === 'pack-title' && packId !== NEW) renaming = true;
  if (p.question !== undefined) current = p.question;
  render();
  const find: Record<ProblemPlace, string> = {
    trim: '#end', id: '#qId', reveal: '#qReveal', 'new-question': '#qNew', optional: '[data-key="optional"]', prompt: '#qPrompt', correct: '[data-correct]',
    wrong: `[data-wrong="${p.option}"]`, mask: `[data-mask="${p.mask}"][data-key="end"]`,
    answer: $('answerFileRow').hidden ? '#answerEnd' : '#answerPick', 'pack-title': packId === NEW ? '#qPackTitle' : '#qRename',
  };
  const field = document.querySelector<HTMLElement>(find[p.at]);
  if (!field) return;
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: 'center' });
  // A checkbox shows little by itself, and a script's focus has no ring after a tap.
  const mark = field.closest<HTMLElement>('label.check') ?? field;
  mark.classList.add('pointed');
  field.addEventListener('blur', () => mark.classList.remove('pointed'), { once: true });
}
/** Everything that a save renders or stores, so an unchanged clip is not rendered twice. */
function contentOf(e: Entry, clip: Active): string {
  const s = bridge.state();
  return JSON.stringify([packMeta(), toEpisode(e.draft), masksOf(e), e.answer ?? null, s.sourceTitle, clip.start, clip.end, s.crop, s.filter, s.hideCaptions, s.resolution]);
}
/** The clip as it is on this page is the one saved in the pack. */
function isSaved(e: Entry, clip: Active): boolean {
  const at = loaded?.studio.episodes[e.draft.id]?.savedAt;
  return !!at && e.saved?.at === at && e.saved.content === contentOf(e, clip);
}
function clipState(e: Entry, clip = bridge.state().active!, problems: unknown[] = clipProblems(e, clip)): 'missing' | 'ready' | 'online' {
  return problems.length ? 'missing' : isSaved(e, clip) && isOnline(loaded?.studio, e.draft.id) ? 'online' : 'ready';
}
function stateText(e: Entry): string {
  if (working) return working;
  if (failed) return failed;
  const state = clipState(e), n = clipProblems(e).length;
  if (state === 'missing') return `Not ready to upload: ${n} thing${n === 1 ? '' : 's'} to fix`;
  if (state === 'online') return 'Uploaded: players get this version';
  if (!cloud.configured) return notSetUp();
  return `Ready to upload in Export${replaces(e)}`;
}
const notSetUp = () => `Ready, but uploading is not set up. ${cloud.error ?? 'Reload the page to check again.'}`;
function replaces(e: Entry) {
  return loaded?.pack.episodes.some(x => x.id === e.draft.id) ? `: replaces ${e.draft.id} in this pack` : '';
}

function render() {
  summary();
  // Online, the header's account menu signs out; the local studio has no account.
  $('account').hidden = !CLOUD || !session.signedIn;
  $('accountText').textContent = 'Signed in to the online studio';
  $('qSignOut').onclick = () => void signOut();
  if (!session.signedIn) { renderSignIn(); renderCloud(); drawMasks(); return; }
  const s = bridge.state();
  const meta = packMeta();
  const renameable = packId !== NEW;
  $('quizPack').innerHTML = `<label class="pack-name">Pack <select id="qPack">
        ${packs.map(p => `<option value="${esc(p.id)}" ${p.id === packId ? 'selected' : ''}>${esc(renamed.get(p.id) ?? p.title)} (${p.episodes})</option>`).join('')}
        <option value="${NEW}" ${packId === NEW ? 'selected' : ''}>New pack…</option>
      </select></label>
      ${packId === NEW ? `<label>New pack title <input id="qPackTitle" value="${esc(newTitle)}" maxlength="80" placeholder="World Cup goals"></label>
        <small>${folderLabel(meta.id)}</small>` : ''}
      ${renameable && renaming ? `<label>Pack title <input id="qRename" value="${esc(meta.title)}" maxlength="80"></label><small>Saving or uploading in Export saves the new title.</small>` : ''}
      ${renameable ? `<button id="qRenameToggle" class="bare" aria-label="Rename pack" title="Rename pack" aria-pressed="${renaming}">${icon('pencil')}</button>` : ''}`;
  if (!s.source || !s.active) {
    body.innerHTML = `<p class="quiz-empty">${s.source ? 'Select a clip on the timeline to write its questions.' : 'Import footage and keep a clip to write its questions.'}</p>
      <div class="quiz-save"><div class="buttons">${packPreview()}</div><p id="qMessage" role="status"></p></div>`;
    wirePack();
    renderMessages();
    renderCloud();
    drawMasks();
    return;
  }
  const { draft, masks } = entry()!;
  const savedEpisodes = loaded?.pack.episodes ?? [];
  current = Math.max(0, Math.min(current, draft.questions.length - 1));
  const q = draft.questions[current], count = draft.questions.length, kinds = newQuestionKinds(draft);
  const saved = savedEpisodes.some(e => e.id === draft.id);
  body.innerHTML = `
    <div class="card quiz-questions">${q ? questionCard(draft, q, current) : `<div class="quiz-start"><h3>No questions yet</h3>
      <p>Fill in the facts below, then build the questions from them. Or start with one question about a fact you choose.</p></div>`}</div>
    <div class="quiz-footer">
      <button id="qPrev" aria-label="Previous question" ${current > 0 ? '' : 'disabled'}>${icon('prev')}</button>
      <select id="qGo" aria-label="Question" ${count ? '' : 'disabled'}>${draft.questions.map((x, i) => `<option value="${i}" ${i === current ? 'selected' : ''}>Question ${i + 1} of ${count} · ${esc(FACT_LABELS[x.kind])}</option>`).join('') || '<option>No questions</option>'}</select>
      <button id="qNext" aria-label="Next question" ${current < count - 1 ? '' : 'disabled'}>${icon('next')}</button>
      ${q ? `<button id="qRemove" aria-label="Remove question ${current + 1}">${icon('trash')}Remove question</button>` : ''}
      <button id="qNew" class="outline" ${kinds.length ? '' : 'disabled'}>${icon('plus')}New question</button>
      <label>about <select id="qNewKind">${kinds.map(k => `<option value="${k}">${esc(FACT_LABELS[k])}</option>`).join('')}</select></label>
      <span class="gap"></span>
      <button id="qDiscard" ${saved ? '' : 'disabled'} title="${saved ? 'Goes back to the saved version of this clip' : 'This clip is not saved in the pack yet'}">Discard changes</button>
      <output id="qState"></output>
    </div>
    <div class="quiz-save">
      <p id="qMessage" role="status"></p>
      <p id="qProblemsHead"></p>
      <ul id="qProblems" aria-live="polite"></ul>
      <ul id="qLeaks" aria-live="polite"></ul>
    </div>
    ${section('facts', 'Clip details and facts', true, `<div class="quiz-grid">
      <fieldset class="quiz-episode"><legend>${esc(s.active.name)} · ${clock(s.active.start)}–${clock(s.active.end)}</legend>
        ${savedEpisodes.length ? `<label>Edit a saved clip<select id="qLoad"><option value="">Choose…</option>${savedEpisodes.map(e => `<option value="${esc(e.id)}">${esc(e.id)}</option>`).join('')}</select></label>` : ''}
        <label>Clip id<input id="qId" value="${esc(draft.id)}" maxlength="64" spellcheck="false"></label>
        <label>Event<select id="qEvent">${EVENT_TYPES.map(t => `<option value="${t}" ${t === draft.eventType ? 'selected' : ''}>${t[0]!.toUpperCase() + t.slice(1)}</option>`).join('')}</select></label>
        <label>Intro (no spoilers)<input id="qIntro" value="${esc(draft.intro)}" maxlength="160" placeholder="A late winner from outside the box."></label>
        <p class="reveal-note"><small id="qIntroNote"></small></p>
        <label>Reveal line<textarea id="qReveal" rows="2" maxlength="300" placeholder="Scorer, minute, match and competition.">${esc(draft.reveal)}</textarea></label>
        <p class="reveal-note"><small id="qRevealNote"></small> <button id="qRevealBuild" hidden>Build it from the facts</button></p>
      </fieldset>
      <fieldset class="quiz-facts"><legend>Facts</legend>
        ${factsStatus(draft)}
        <p id="qFactsNeed" role="status"></p>
        <table><thead><tr><th>Fact</th><th>Value</th><th>Source link</th><th>Verified</th></tr></thead><tbody>
        ${draft.facts.map((f, i) => `<tr data-fact-row="${i}">
          <th scope="row">${esc(FACT_LABELS[f.kind])}</th>
          <td><input data-fact="${i}" data-key="value" value="${esc(f.value)}" aria-label="${esc(FACT_LABELS[f.kind])}">${f.ai ? `<small class="fact-ai" data-fact-ai="${i}" data-confidence="${f.ai.confidence}">AI, ${f.ai.confidence} confidence${f.ai.evidence ? `: ${esc(f.ai.evidence)}` : ''}</small>` : ''}</td>
          <td><input data-fact="${i}" data-key="source" value="${esc(f.source)}" type="url" placeholder="https://…" aria-label="Source for ${esc(FACT_LABELS[f.kind])}"></td>
          <td><input data-fact="${i}" data-key="verified" type="checkbox" ${f.verified ? 'checked' : ''} aria-label="${esc(FACT_LABELS[f.kind])} verified" aria-describedby="qNeed${i}"><small class="fact-need" id="qNeed${i}"></small></td>
        </tr>`).join('')}
        </tbody></table>
        <label class="inline">Add a fact<select id="qAddFact"><option value="">Choose…</option>${factKindsFor(draft.eventType).filter(k => !draft.facts.some(f => f.kind === k)).map(k => `<option value="${k}">${esc(FACT_LABELS[k])}</option>`).join('')}</select></label>
        <div class="buttons"><button id="qBuild" class="outline">Build questions from facts</button><small>Each filled fact with a template becomes a question. Your edits are kept.</small></div>
      </fieldset>
    </div>`)}
    ${section('ai', 'AI helper', false, aiSection())}
    ${section('masks', `Masks (${masks.length})`, masks.length > 0, `<div class="quiz-masks">
      <p><small>Hide only what gives an answer away, such as a name caption. Draw on the picture while the clip shows it.</small></p>
      ${masks.map((m, i) => `<div class="quiz-mask">
        <strong>Mask ${i + 1}</strong>
        <label>From<input type="number" step="0.04" min="0" data-mask="${i}" data-key="start" value="${m.start.toFixed(2)}"></label>
        <label>To<input type="number" step="0.04" min="0" data-mask="${i}" data-key="end" value="${m.end.toFixed(2)}"></label>
        <label>Protects<select data-mask="${i}" data-key="questionId"><option value="">Any question</option>${draft.questions.map(x => `<option value="${x.kind}" ${m.questionId === x.kind ? 'selected' : ''}>${esc(x.prompt)}</option>`).join('')}</select></label>
        <button data-remove-mask="${i}" aria-label="Remove mask ${i + 1}">${icon('trash')}</button>
      </div>`).join('')}
      <button id="qDraw" class="outline" aria-pressed="${drawing}">${drawing ? 'Drag on the picture… (Esc cancels)' : 'Draw a mask'}</button>
    </div>`)}
    ${section('preview', 'Preview', false, `<div class="buttons">
      ${!CLOUD && packId !== NEW && saved ? `<a id="qPreview" href="${previewUrl(packId, draft.id)}" target="_blank" rel="noopener" title="Plays the saved version of this clip. Save again in Export to preview your latest edits.">Preview as player</a>` : ''}
      ${packPreview() || '<small>Upload the pack to play it.</small>'}
    </div>`)}`;
  wirePack();
  wireEpisode();
  renderCloud();
  renderProblems();
  drawMasks();
}

const icon = (name: string) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

/** A part of the form that opens and closes, and stays that way when the form is drawn again. */
function section(id: string, title: string, open: boolean, content: string) {
  return `<details class="card quiz-section" data-section="${id}" ${sections.get(id) ?? open ? 'open' : ''}><summary>${icon('next')}${esc(title)}</summary>${content}</details>`;
}

const PROMPT_LENGTH = 200;

function questionCard(draft: EpisodeDraft, q: QuestionDraft, i: number) {
  const fact = draft.facts.find(f => f.kind === q.kind);
  const correct = fact?.value ?? '';
  const wrong = [...q.wrong];
  while (wrong.length < OPTIONS_PER_QUESTION - 1) wrong.push({ label: '', source: 'designer' });
  const asking = aiOptions.get(q.kind)?.state;
  return `<div class="quiz-question" data-q="${i}">
    <div class="quiz-prompt">
      <h3><label for="qPrompt">Question</label></h3>
      <div class="counted"><textarea id="qPrompt" rows="3" maxlength="${Math.max(PROMPT_LENGTH, q.prompt.length)}" data-q="${i}" data-key="prompt">${esc(q.prompt)}</textarea><output id="qPromptCount">${q.prompt.length} / ${PROMPT_LENGTH}</output></div>
      <div class="buttons">
        <label class="inline">Difficulty<select data-q="${i}" data-key="difficulty">${([1, 2, 3, 4, 5] as Difficulty[]).map(d => `<option value="${d}" ${d === q.difficulty ? 'selected' : ''}>${DIFFICULTY_LABELS[d]} · ${BASE_POINTS[d]}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" data-q="${i}" data-key="optional" ${q.optional ? 'checked' : ''}> Optional</label>
      </div>
      ${hintLine(q, i)}
      ${calibrationLine(draft, q, i)}
    </div>
    <div class="quiz-answers">
      <div class="quiz-answers-head"><h3>Answers</h3><small>(select the correct answer)</small>
        ${aiAvailable.available ? `<button class="outline" data-ai-options="${i}" ${asking === 'running' || !correct.trim() ? 'disabled' : ''} title="${esc(aiAvailable.label ?? 'The AI')} ranks believable wrong options for this question. It gets the facts, wording and options as they are on this page, saved or not, and no video.">${icon('spark')}${asking === 'done' ? 'Regenerate AI answer suggestions' : 'Suggest answers with AI'}</button>` : ''}
      </div>
      <ol class="quiz-options" role="radiogroup" aria-label="Correct answer">
        <li class="correct"><input type="radio" name="qCorrect" checked aria-label="Correct answer">
          <input data-correct value="${esc(correct)}" aria-label="Correct answer for ${esc(q.prompt)}" placeholder="${esc(FACT_LABELS[q.kind])}">
          <label class="check" title="Optional: tick once you have checked it. This is the ${esc(FACT_LABELS[q.kind].toLowerCase())} fact."><input type="checkbox" data-correct-verified ${fact?.verified ? 'checked' : ''}> Verified</label></li>
        ${wrong.map((o, j) => `<li>
          <input type="radio" name="qCorrect" data-make-correct="${j}" aria-label="Make option ${j + 1} the correct answer" ${o.label.trim() ? '' : 'disabled'}>
          <input data-q="${i}" data-wrong="${j}" value="${esc(o.label)}" aria-label="Wrong option ${j + 1} for ${esc(q.prompt)}" placeholder="Wrong option ${j + 1}">
          <small class="badge" title="${esc([badge(o, q.kind), ruleTitles(o, q.kind)].filter(Boolean).join('. '))}">${o.label ? esc(badge(o, q.kind)) : ''}</small>
          <label class="check"><input type="checkbox" data-q="${i}" data-lock="${j}" ${o.locked ? 'checked' : ''}> Lock</label>
          <button class="bare" data-clear="${j}" aria-label="Clear wrong option ${j + 1}" title="Clear">${icon('trash')}</button>
        </li>`).join('')}
      </ol>
      <div class="buttons">
        <button data-suggest="${i}" ${busyKinds.has(q.kind) ? 'disabled' : ''}>${busyKinds.has(q.kind) ? 'Looking up…' : 'Suggest missing options'}</button>
        ${PLAYER_KINDS.includes(q.kind) ? `<button data-expand="${i}" ${busyKinds.has(q.kind) ? 'disabled' : ''}>Find more on Wikidata</button>` : ''}
        ${notes.get(q.kind)?.problem ? `<small class="quiz-note">${esc(notes.get(q.kind)!.problem)}</small>` : ''}
      </div>
      ${aiOptionsBlock(q, i)}
    </div>
  </div>`;
}

/** Labels for the rules authoring.ts applies to years, winners and scores. */
const BUILT_IN_RULES: Record<string, string> = {
  'ai-pick': 'AI pick', 'ai-idea': 'AI idea, not in the catalog', 'tournament-cycle': 'Tournament cycle', 'same-era': 'Nearby year', 'match-teams': 'From this match', 'near-score': 'Close score',
};
/** Badge text: who made the option, and for suggestions the rules it matched. */
function badge(o: OptionDraft, kind: FactKind) {
  if (o.source !== 'studio') return o.source;
  const engine = ENTITY_KINDS.includes(kind);
  const labels = (o.rules ?? []).map(id => (engine ? rules?.rules.find(r => r.id === id)?.label : undefined) ?? BUILT_IN_RULES[id] ?? id);
  return labels.length ? `suggested: ${labels.join(' · ')}` : 'suggested';
}
function ruleTitles(o: OptionDraft, kind: FactKind) {
  const why = o.why ? [o.why] : [];
  if (!ENTITY_KINDS.includes(kind)) return why.join(' ');
  return [...why, ...(o.rules ?? []).map(id => (id === 'ai-pick' ? 'Picked by the AI helper from the catalog candidates.' : id === 'ai-idea' ? 'Suggested by the AI helper; it is not in the catalog, so check that it fits.' : rules?.rules.find(r => r.id === id)?.description ?? ''))].filter(Boolean).join(' ');
}

function hintLine(q: QuestionDraft, i: number) {
  const hint = notes.get(q.kind)?.hint;
  if (!hint || hint.difficulty === q.difficulty) return '';
  return `<p class="quiz-hint">Suggested difficulty: <strong>${DIFFICULTY_LABELS[hint.difficulty]} · ${BASE_POINTS[hint.difficulty]}</strong>${hint.reasons.length ? ` (${esc(hint.reasons.join('; '))})` : ''}
    <button data-apply-hint="${i}">Use it</button></p>`;
}

/** How players did online, and the difficulty that matches, once enough answers are in. */
function calibrationLine(draft: EpisodeDraft, q: QuestionDraft, i: number) {
  const stats = calibration[draft.id]?.questions[q.kind];
  const reports = (stats?.review?.pulled
    ? '<p class="quiz-note" data-pulled>Pulled from online play: enough players say the answer is wrong. Check the facts, fix the question and upload again; the new version goes back into play.</p>'
    : '') + reportLine(stats?.reports);
  if (!stats?.answered) return reports;
  const rate = Math.round((100 * stats.correct) / stats.answered);
  const suggested = calibratedDifficulty(stats.answered, stats.correct);
  return `<p class="quiz-hint">Played ${stats.answered} time${stats.answered === 1 ? '' : 's'} online, ${rate}% right.${suggested && suggested !== q.difficulty
    ? ` Calibrated difficulty: <strong>${DIFFICULTY_LABELS[suggested]} · ${BASE_POINTS[suggested]}</strong> <button data-apply-calibration="${i}" data-difficulty="${suggested}">Use it</button>`
    : suggested ? ' The difficulty fits.' : ' More answers are needed for a suggestion.'}</p>${reports}`;
}

const REPORT_TEXT: Record<ReportReason, [string, string]> = {
  wrong: ['says the answer is wrong', 'say the answer is wrong'],
  unclear: ['finds the question unclear', 'find the question unclear'],
  easy: ['says the clip gives it away', 'say the clip gives it away'],
};
/** Player reports from online games, for example "2 players say the answer is wrong". */
function reportLine(reports: Partial<Record<ReportReason, number>> | undefined) {
  const parts = REPORT_REASONS.filter(r => reports?.[r]).map(r => {
    const n = reports![r]!;
    return `${n} player${n === 1 ? '' : 's'} ${REPORT_TEXT[r][n === 1 ? 0 : 1]}`;
  });
  return parts.length ? `<p class="quiz-note" data-reports>Reported: ${esc(parts.join('; '))}.</p>` : '';
}

/** Where a pack is saved: a folder locally, a draft online. */
function folderLabel(id: string) {
  return CLOUD ? `Saved online as draft "${id || '…'}" until you upload it` : `Folder: quiz-packs/${id || '…'}`;
}

/** Quiz Arena opened straight into a saved local pack, or one episode of it. */
function previewUrl(pack: string, episode?: string) {
  return `/quiz/?pack=${encodeURIComponent(pack)}${episode ? `&episode=${encodeURIComponent(episode)}` : ''}`;
}

function packPreview() {
  return !CLOUD && packId !== NEW && packs.some(p => p.id === packId && p.episodes > 0) ? `<a id="qPreviewPack" href="${previewUrl(packId)}" target="_blank" rel="noopener">Preview pack as player</a>` : '';
}

/** The last message, under the questions and, when it is about a save or an upload, in Export. */
function renderMessages() {
  const text = message && esc(message.text) + (message.links ?? []).map(([href, label]) => ` <a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}</a>`).join(' ·');
  const there = document.getElementById('uMessage');
  if (there) {
    there.dataset.error = String(!!message?.job && message.error);
    // The line beside the button already says why it failed.
    const html = message?.job && message.text !== failed ? text! : '';
    if (there.innerHTML !== html) there.innerHTML = html;
  }
  const status = document.getElementById('qMessage');
  if (status && message) {
    status.dataset.error = String(message.error);
    status.innerHTML = text + (message.undo ? ' <button id="qUndoLoad">Undo</button>' : '');
    const undo = document.getElementById('qUndoLoad');
    if (undo) undo.onclick = message.undo!;
  }
}

// ---------- Upload, in the Export tab ----------

const exportTab = $('finish');
// Fix beside a clip: the list has opened its questions by now; this goes on to the first thing to fix.
$('exportParts').addEventListener('click', ev => {
  if (!(ev.target as HTMLElement).closest('.export-cloud button')) return;
  const e = entry(), first = e && contentProblems(e, bridge.state().active!, slots())[0];
  if (first) showProblem(first);
});
/** The upload card: which pack, the buttons for all selected clips, and what an upload would do now. */
function renderCloud() {
  const card = $('cloudUpload');
  if (!session.signedIn) {
    card.innerHTML = '<legend>Quiz app</legend><p>Sign in to upload clips to the quiz app.</p><div class="buttons"><button id="uSignIn">Sign in</button></div>';
    $('uSignIn').onclick = () => $('tabQuiz').click();
    renderUpload();
    renderLog();
    return;
  }
  card.innerHTML = `<legend>Quiz app</legend>
    <div class="cloud-pack">
      <label>Pack <select id="uPack">
        ${packs.map(p => `<option value="${esc(p.id)}" ${p.id === packId ? 'selected' : ''}>${esc(renamed.get(p.id) ?? p.title)} (${p.episodes})</option>`).join('')}
        <option value="${NEW}" ${packId === NEW ? 'selected' : ''}>New pack…</option>
      </select></label>
      ${packId === NEW ? `<label>Title of the new pack <input id="uPackTitle" value="${esc(newTitle)}" maxlength="80" placeholder="World Cup goals"></label>` : ''}
    </div>
    <div class="buttons">
      <button id="uUpload" class="accent" aria-keyshortcuts="Control+Enter Meta+Enter" aria-describedby="uState" title="Saves the selected clips with their questions and puts them online for players">${icon('export')}Upload to cloud<kbd aria-hidden="true">${/Mac|iP/.test(navigator.platform) ? '⌘' : 'Ctrl'} Enter</kbd></button>
      <button id="uSave" title="Optional: renders the selected clips and saves them with their questions in the pack, without uploading. An upload saves them too.">Save without uploading</button>
      <button id="uPublish" title="${esc(cloud.configured ? `Uploads every saved clip of this pack to ${cloud.url}, without the clips on the timeline` : cloud.error ?? '')}">Upload saved pack</button>
    </div>
    <output id="uState" class="cloud-state"></output>
    <p id="uMessage" role="status"></p>`;
  const select = $<HTMLSelectElement>('uPack');
  select.onchange = () => choosePack(select.value);
  const title = document.getElementById('uPackTitle') as HTMLInputElement | null;
  if (title) title.oninput = () => { newTitle = title.value; failed = ''; renderUpload(); };
  $('uUpload').onclick = () => void uploadSelected();
  $('uSave').onclick = () => void saveSelected();
  $('uPublish').onclick = () => void publishPack();
  renderMessages();
  renderUpload();
  renderLog();
}

/** Each clip's status in the list of clips, and what the button does with the selected ones. */
function renderUpload() {
  if (exportTab.hidden) return;
  const s = bridge.state(), all = slots(), rows = [...document.querySelectorAll<HTMLElement>('#exportParts .export-cloud')];
  let selected = 0, online = 0;
  const ready: Slot[] = [];
  all.forEach((slot, i) => {
    const { clip, e } = slot, problems = e ? contentProblems(e, clip, all).map(p => p.text) : [NO_QUESTIONS];
    const state = e ? clipState(e, clip, problems) : 'missing', row = rows[i];
    if (clip.selected) { selected++; if (state === 'ready') ready.push(slot); if (state === 'online') online++; }
    if (!row) return;
    row.hidden = !session.signedIn;
    const go = row.querySelector('button')!, name = problems.length ? 'Fix' : 'Open questions';
    if (go.textContent !== name) { go.textContent = name; go.setAttribute('aria-label', problems.length ? `Fix ${clip.name}` : `Open the questions of ${clip.name}`); }
    const running = live?.clips.find(c => c.clip === clip.id), last = runs[0]?.clips.find(c => c.clip === clip.id);
    if (running && running.state !== 'left-out') {
      row.dataset.state = running.state === 'failed' ? 'failed' : 'working';
      row.firstElementChild!.textContent = `Quiz app: ${clipOutcome(live!, running, true)}`;
      return;
    }
    if (state === 'ready' && last?.state === 'failed') {
      row.dataset.state = 'failed';
      row.firstElementChild!.textContent = `Quiz app: the last try failed. ${last.reason ?? ''}`;
      return;
    }
    row.dataset.state = state;
    const more = problems.length - 1;
    row.firstElementChild!.textContent = state === 'online' ? `Quiz app: uploaded, players get this version (version ${loaded!.studio.published!.episodes![e!.draft.id]}${loaded!.studio.published!.at ? `, ${when(loaded!.studio.published!.at)}` : ''})`
      : state === 'ready' ? `Quiz app: ${isSaved(e!, clip) ? 'saved, ready to upload' : `ready to upload${replaces(e!)}`}`
      : `Quiz app: not ready. ${problems[0]}${more > 0 ? ` And ${more} more.` : ''}`;
  });
  const status = document.getElementById('uState');
  if (!status) return;
  const title = titleProblem(), missing = selected - ready.length - online;
  const clips = (n: number) => `${n} clip${n === 1 ? '' : 's'}`;
  const others = ready.length ? waitingClips(loaded?.studio, ready.map(x => x.e!.draft.id)) : [];
  status.dataset.state = working ? 'working' : failed ? 'failed' : !ready.length && online && !missing ? 'online' : ready.length && !title && cloud.configured ? 'ready' : 'missing';
  status.textContent = working || failed
    || (!s.source || !all.length ? 'No clips on the timeline. A pack that is already saved can be uploaded.'
      : !selected ? 'No clip is selected. Select the clips to upload in the list: tick the box beside each.'
      : !ready.length ? (missing ? `Not ready to upload: ${missing === 1 ? 'the selected clip needs' : 'the selected clips need'} more in Quiz questions. Press Fix beside ${missing === 1 ? 'it' : 'each'} to go to what is missing${online ? `. ${clips(online)} already uploaded` : ''}` : 'Uploaded: players get this version')
      : title ? title
      : !cloud.configured ? notSetUp()
      : `Uploads ${clips(ready.length)}${missing ? `. ${missing} selected ${missing === 1 ? 'is' : 'are'} not ready and will be left out; press Fix beside ${missing === 1 ? 'it' : 'each'} to include ${missing === 1 ? 'it' : 'them'}` : ''}`
        + (others.length ? `. Also uploads ${others.length === 1 ? `the saved clip ${others[0]}` : `${others.length} other saved clips of this pack`}` : ''));
  $<HTMLButtonElement>('uUpload').disabled = s.busy || !ready.length || !!title;
  $<HTMLButtonElement>('uSave').disabled = s.busy || !!title || ready.every(({ clip, e }) => isSaved(e!, clip));
  $<HTMLButtonElement>('uPublish').disabled = s.busy || packId === NEW || !packs.some(p => p.id === packId && p.episodes > 0);
  $<HTMLSelectElement>('uPack').disabled = s.busy;
}

// ---------- The upload log, and opening earlier clips ----------

const LOG = 'clip-studio-upload-log';
let runs: Run[] = parseLog(readLog());
/** The run this page is working on now. */
let live: Run | null = null;
function readLog() { try { return localStorage.getItem(LOG); } catch { return null; } }

function when(at: number | string) {
  const d = new Date(at), today = d.toDateString() === new Date().toDateString();
  return `${today ? 'today' : d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

/** Changes the live run, stores it and shows it. */
function track(change: (run: Run) => void) {
  if (!live) return;
  change(live);
  // Another tab may have logged something meanwhile.
  runs = keepRun(parseLog(readLog()), live);
  try { localStorage.setItem(LOG, JSON.stringify(runs)); } catch { /* storage is full or blocked: the log lasts as long as the page */ }
  renderLog();
  renderUpload();
}

function newRun(kind: Run['kind'], clips: RunClip[]): Run {
  return { id: crypto.randomUUID(), at: Date.now(), kind, pack: packMeta(), state: 'running', clips };
}
/** The selected clips as a run starts: ready ones wait, the others are left out with the reason. */
function runOf(kind: Run['kind'], list: Ready[]): Run {
  const { sourceTitle } = bridge.state(), all = slots();
  return newRun(kind, all.flatMap(({ clip, e }): RunClip[] => {
    if (!clip.selected) return [];
    const row = { id: e?.draft.id ?? clip.name, clip: clip.id, name: clip.name, title: sourceTitle, start: clip.start, end: clip.end };
    if (e && list.some(x => x.clip.id === clip.id)) return [{ ...row, state: isSaved(e, clip) ? 'saved' : 'waiting' }];
    const reasons = e ? contentProblems(e, clip, all).map(p => p.text) : [NO_QUESTIONS];
    return reasons.length ? [{ ...row, state: 'left-out', reason: reasons.slice(0, 2).join(' ') }] : []; // already uploaded as it is
  }));
}
/** The saved clips of the selected pack, with where each was cut from. */
function packClips(): ClipOrigin[] {
  return (loaded?.pack.episodes ?? []).map(({ id }) => {
    const { sourceTitle: title, start, end } = loaded!.studio.episodes[id] ?? {};
    return { id, ...(title ? { title, start, end } : {}) };
  });
}

const canOpen = (c: ClipOrigin) => !!c.title && Number.isFinite(c.start) && Number.isFinite(c.end);
function logRow(c: ClipOrigin, state: string, text: string, open: string) {
  const from = canOpen(c) ? `${c.title} · ${clock(c.start!)}–${clock(c.end!)}` : 'Its video is not recorded';
  return `<li data-state="${state}"><div><strong>${esc(c.id)}</strong> <span>${esc(text)}</span><small>${esc(from)}</small></div>
    ${canOpen(c) ? `<button data-open="${open}" aria-label="Open clip ${esc(c.id)}" title="Goes to this clip and its questions" ${bridge.state().busy ? 'disabled' : ''}>Open clip</button>` : ''}</li>`;
}
function runBlock(run: Run, latest: boolean) {
  const mine = run === live, { outcome, text } = runOutcome(run, mine);
  // Only the upload is left to do, so it can be repeated without the video.
  const retry = latest && !mine && run.kind === 'upload' && run.state !== 'done' && run.clips.length > 0 && !run.clips.some(c => ['waiting', 'rendering', 'failed'].includes(c.state))
    && cloud.configured && packs.some(p => p.id === run.pack.id);
  return `<div class="log-run" data-state="${outcome}">
    <p class="log-head"><strong>${esc(text)}</strong> <time datetime="${new Date(run.at).toISOString()}">${esc(when(run.at))}</time></p>
    ${run.error && !run.clips.some(c => c.state === 'failed') ? `<p class="log-error">${esc(run.error)}</p>` : ''}
    <ul>${run.clips.map((c, i) => logRow(c, c.state, clipOutcome(run, c, mine), `run:${esc(run.id)}:${i}`)).join('')}</ul>
    ${run.state === 'done' && run.online !== undefined ? `<p>${run.online} clip${run.online === 1 ? '' : 's'} of this pack online after the upload. <a href="${esc(run.url)}" target="_blank" rel="noopener">Play online</a></p>` : ''}
    ${retry ? `<button id="logRetry" ${bridge.state().busy ? 'disabled' : ''}>Upload again</button>` : ''}
  </div>`;
}
const PACK_CLIP_TEXT = { online: 'Uploaded', changed: 'Saved changes not uploaded yet', saved: 'Saved, not uploaded yet', unknown: CLOUD ? 'Uploaded from another studio' : 'Saved in this pack' };
const openParts = new Set<string>();

/** Below the upload card: the last save or upload, the clips of the pack, and everything before. */
function renderLog() {
  if (exportTab.hidden) return;
  const box = $('cloudLog'), saved = session.signedIn ? packClips() : [];
  const rows = saved.map((c, i) => {
    const { state, version } = packClipStatus(loaded!.studio, c.id);
    return { state, html: logRow(c, state, PACK_CLIP_TEXT[state] + (version === undefined ? '' : state === 'online' ? `, version ${version}` : `, players get version ${version}`), `pack:${i}`) };
  });
  const waiting = rows.filter(r => r.state === 'saved' || r.state === 'changed').length;
  const part = (id: string, title: string, content: string) => `<details data-part="${id}" ${openParts.has(id) ? 'open' : ''}><summary>${icon('next')}${esc(title)}</summary>${content}</details>`;
  const html = `${runs[0] ? `<h2>Last ${runs[0].kind}</h2>${runBlock(runs[0], true)}` : ''}
    ${rows.length ? part('pack', `Clips in ${packMeta().title} (${rows.length})${waiting ? ` · ${waiting} not uploaded` : ''}`, `<ul>${rows.map(r => r.html).join('')}</ul>`) : ''}
    ${runs.length > 1 ? part('log', `Upload log (${runs.length - 1} earlier)`, runs.slice(1).map(r => runBlock(r, false)).join('')) : ''}`;
  box.hidden = !runs.length && !rows.length;
  if (box.dataset.shown === html) return;
  box.dataset.shown = html;
  const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.open : undefined;
  box.innerHTML = html;
  box.querySelectorAll<HTMLDetailsElement>('details').forEach(d => {
    d.ontoggle = () => { if (d.open) openParts.add(d.dataset.part!); else openParts.delete(d.dataset.part!); };
  });
  box.querySelectorAll<HTMLButtonElement>('[data-open]').forEach(b => { b.onclick = () => openLogged(b.dataset.open!); });
  if (focused) box.querySelector<HTMLElement>(`[data-open="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  const retry = document.getElementById('logRetry');
  if (retry) retry.onclick = () => void retryUpload(runs[0]!);
}

async function retryUpload(run: Run) {
  if (bridge.state().busy) return;
  if (packId !== run.pack.id) { choosePackId(run.pack.id); await loadPack(); }
  await publishPack();
}

/** An earlier clip to open, in the pack it belongs to. */
interface Pickup extends ClipOrigin { pack: string }
/** The clip that waits for its video, and the video that was open when it was asked for. */
let wanted: { clip: Pickup; source: string | null } | null = null;

function openLogged(ref: string) {
  const [kind, id, at] = ref.split(':');
  const run = kind === 'run' ? runs.find(r => r.id === id) : undefined;
  const c = run ? run.clips[Number(at)] : packClips()[Number(id)];
  if (c) void openEarlier({ id: c.id, clip: c.clip, title: c.title, start: c.start, end: c.end, pack: run?.pack.id ?? packId });
}
async function openEarlier(clip: Pickup) {
  const s = bridge.state();
  if (s.busy) return;
  if (s.source && s.sourceTitle === clip.title) return bringBack(clip);
  wanted = { clip, source: s.source };
  bridge.askForVideo(clip.title!, `to continue with ${clip.id}`);
}
/** The video is open: puts the clip on the timeline with its questions, from this browser or else from the pack. */
async function bringBack(clip: Pickup) {
  wanted = null;
  if (packId !== clip.pack && packs.some(p => p.id === clip.pack)) { choosePackId(clip.pack); await loadPack(); }
  const store = readStore();
  const key = clip.clip && store[clip.clip] ? clip.clip : Object.keys(store).find(k => store[k]!.title === clip.title && store[k]!.draft.id === clip.id);
  // The draft in this browser may be newer than the log, and so may its range.
  const draft = key && store[key]!.title === clip.title && !isBlank(store[key]!) ? store[key]! : null;
  const refused = bridge.openClip({ id: draft ? key : clip.clip, start: draft?.start ?? clip.start!, end: draft?.end ?? clip.end! }, loaded?.studio.episodes[clip.id]);
  if (refused) { $('tabCut').click(); bridge.tell(`${clip.id} was not opened. ${refused}`, true); return; }
  $('tabQuiz').click();
  if (!draft) {
    if (loaded?.pack.episodes.some(e => e.id === clip.id)) loadSaved(clip.id, `Opened ${clip.id} as it is saved in the pack.`);
    else { message = { text: `${clip.id} is back on the timeline, but its questions are neither in this browser nor in the pack.`, error: true }; renderProblems(); }
  } else { message = { text: `Opened ${clip.id}.`, error: false }; renderProblems(); }
  $('clipPick').focus();
}

/** Where each clip stands, in the list beside the picture. */
function renderBadges() {
  const all = slots();
  document.querySelectorAll<HTMLElement>('#segments .cloud-pill').forEach((pill, i) => {
    const slot = all[i], e = slot?.e;
    const state = slot && e && !isBlank(e) ? clipState(e, slot.clip, contentProblems(e, slot.clip, all)) : null;
    pill.hidden = !state || !session.signedIn;
    pill.dataset.state = state ?? '';
    pill.textContent = state === 'online' ? 'Uploaded' : state === 'ready' ? 'Ready to upload' : 'Draft';
  });
}

/** Above the facts: the ones a question still waits for, and how many nobody confirmed, which blocks nothing. */
function needLine(d: EpisodeDraft) {
  const needs = d.facts.map(f => factNeed(d, f.kind));
  const confirm = needs.filter(n => n === 'confirm').length, fill = needs.filter(n => n === 'value').length;
  const facts = (n: number) => `${n} fact${n === 1 ? '' : 's'}`;
  return [
    fill && `Before you can upload this clip: fill in ${facts(fill)} that a question asks for, marked Fill in below.`,
    confirm ? `${facts(confirm)} not verified. You can upload anyway; the clip keeps a note of it.` : d.facts.some(f => f.value.trim()) && 'All filled facts are verified.',
  ].filter(Boolean).join(' ');
}

function renderProblems() {
  const list = document.getElementById('qProblems');
  const e = entry();
  renderUpload();
  if (!list || !e) { renderMessages(); return; }
  const problems = clipProblems(e);
  $('qProblemsHead').textContent = problems.length ? 'Before you can upload this clip:' : '';
  const shown = problems.map((p, i) => `<li><span id="qProblem${i}">${esc(p.text)}</span> <button data-problem="${i}" aria-describedby="qProblem${i}">Show me</button></li>`).join('');
  // Only a changed list is announced again, and its buttons keep the focus.
  if (list.dataset.shown !== shown) { list.dataset.shown = shown; list.innerHTML = shown; }
  list.onclick = ev => {
    const at = (ev.target as HTMLElement).closest<HTMLElement>('[data-problem]')?.dataset.problem, now = entry();
    const p = at !== undefined && now ? clipProblems(now)[Number(at)] : undefined;
    if (p) showProblem(p);
  };
  const leaks = document.getElementById('qLeaks');
  if (leaks) leaks.innerHTML = leakWarnings(e.draft).map(w => `<li>Possible giveaway: ${esc(w)}</li>`).join('');
  const s = bridge.state();
  // The correct answer and the facts table show the same values.
  const show = (el: HTMLInputElement | null, value: string) => { if (el && el !== document.activeElement) el.value = value; };
  e.draft.facts.forEach((f, i) => {
    show(body.querySelector(`[data-fact="${i}"][data-key="value"]`), f.value);
    const box = body.querySelector<HTMLInputElement>(`[data-fact="${i}"][data-key="verified"]`);
    if (box) box.checked = f.verified;
    const note = body.querySelector<HTMLElement>(`[data-fact-ai="${i}"]`);
    if (note) note.hidden = !f.ai;
    const need = factNeed(e.draft, f.kind), row = body.querySelector<HTMLElement>(`[data-fact-row="${i}"]`);
    if (row) {
      row.dataset.need = need ?? '';
      row.querySelector('.fact-need')!.textContent = need === 'confirm' ? 'Not verified' : need === 'value' ? 'Fill in' : '';
    }
  });
  const needText = needLine(e.draft), needEl = $('qFactsNeed');
  if (needEl.textContent !== needText) needEl.textContent = needText;
  needEl.dataset.blocked = String(e.draft.facts.some(f => factNeed(e.draft, f.kind) === 'value'));
  const follows = revealFollows(e.draft), built = revealFromFacts(e.draft);
  show(body.querySelector('#qReveal'), e.draft.reveal);
  $('qIntroNote').textContent = e.draft.introAi ? 'Written by the AI. Players read it before they answer, so check that it gives nothing away.' : '';
  $('qRevealNote').textContent = follows ? 'Built from the facts and follows them until you edit it. Players see it after locking their answers.' : 'Your own text: it does not change with the facts.';
  $('qRevealBuild').hidden = follows || !built || built === e.draft.reveal;
  const q = e.draft.questions[current];
  if (q) {
    const fact = e.draft.facts.find(f => f.kind === q.kind);
    show(body.querySelector('[data-correct]'), fact?.value ?? '');
    const box = body.querySelector<HTMLInputElement>('[data-correct-verified]');
    if (box) box.checked = !!fact?.verified;
    const ask = body.querySelector<HTMLButtonElement>('[data-ai-options]');
    if (ask) ask.disabled = !fact?.value.trim() || aiOptions.get(q.kind)?.state === 'running';
    body.querySelectorAll<HTMLInputElement>('[data-make-correct]').forEach(el => { el.disabled = !q.wrong[Number(el.dataset.makeCorrect)]?.label.trim(); });
  }
  // Suggestions asked for before a fact or the wording changed may no longer fit.
  body.querySelectorAll<HTMLElement>('[data-ai-stale]').forEach(el => {
    const q = e.draft.questions[Number(el.dataset.aiStale)];
    const st = q && aiOptions.get(q.kind);
    el.hidden = !(st?.state === 'done' && st.asked !== askedWith(e.draft));
  });
  const state = clipState(e), status = $('qState');
  status.dataset.state = working ? 'working' : failed ? 'failed' : state === 'ready' && !cloud.configured ? 'blocked' : state;
  const text = stateText(e);
  if (status.textContent !== text) status.textContent = text;
  renderMessages();
}

// ---------- Events ----------

function choosePackId(id: string) {
  packId = id;
  failed = '';
  renaming = false;
  localStorage.setItem('clip-studio-quiz-pack', packId);
  message = null;
}
function choosePack(id: string) {
  choosePackId(id);
  void loadPack();
}
function wirePack() {
  const rename = document.getElementById('qRenameToggle');
  if (rename) rename.onclick = () => { renaming = !renaming; render(); document.getElementById('qRename')?.focus(); };
  const newName = document.getElementById('qRename') as HTMLInputElement | null;
  if (newName) newName.oninput = () => { renamed.set(packId, newName.value.trim()); renderProblems(); };
  const select = document.getElementById('qPack') as HTMLSelectElement | null;
  if (select) select.onchange = () => choosePack(select.value);
  const title = document.getElementById('qPackTitle') as HTMLInputElement | null;
  if (title) title.oninput = () => {
    newTitle = title.value;
    const folder = title.parentElement?.nextElementSibling;
    if (folder) folder.textContent = folderLabel(slug(newTitle));
    renderProblems();
  };
}

function goToQuestion(i: number, focus = false) {
  current = i;
  render();
  if (focus) body.querySelector<HTMLTextAreaElement>('#qPrompt')?.focus();
}

/** Takes the question on screen out of the list; Undo puts it back with its wording and options. */
function removeCurrent() {
  const e = entry(), at = current, q = e?.draft.questions[at];
  if (!e || !q) return;
  const key = keyOf(bridge.state());
  const asked = aiOptions.get(q.kind);
  if (asked?.state === 'running') asked.controller.abort();
  aiOptions.delete(q.kind);
  notes.delete(q.kind);
  message = {
    text: `Removed "${q.prompt || FACT_LABELS[q.kind]}".`,
    error: false,
    undo: () => {
      if (keyOf(bridge.state()) !== key) return;
      message = null;
      update(x => { x.draft = restoreQuestion(x.draft, q, at); });
      goToQuestion(at);
      document.getElementById('qGo')?.focus();
    },
  };
  update(x => { x.draft = removeQuestion(x.draft, q.kind); }, true);
  // The button is drawn again, so the keyboard would lose its place.
  document.getElementById(entry()?.draft.questions.length ? 'qGo' : 'qNew')?.focus();
}

/** Puts a saved episode into this clip's draft; the draft it replaces comes back with Undo. */
function loadSaved(id: string, text: string) {
  const ep = loaded?.pack.episodes.find(x => x.id === id);
  const e = entry();
  if (!ep || !e) return;
  const studio = loaded?.studio.episodes[ep.id];
  const s = bridge.state();
  const before = structuredClone({ draft: e.draft, masks: e.masks, answer: e.answer ?? null, aiAsked: e.aiAsked, eventChosen: e.eventChosen });
  const key = keyOf(s);
  const sameVideo = studio?.sourceTitle === s.sourceTitle;
  // A part of the source only means something in that source; another file has its own times.
  const keepAnswer = sameVideo || !!studio?.answer?.file;
  current = 0;
  dropAi();
  update(x => { x.draft = fromEpisode(ep); x.aiAsked = true; x.eventChosen = true; x.masks = studio?.masks ?? []; x.answer = keepAnswer ? studio?.answer : null; }, true);
  const moved = studio && (!sameVideo || Math.abs((studio.start ?? 0) - s.active!.start) > 0.05);
  message = {
    text: moved
      ? `${text} It was cut from "${studio.sourceTitle}" at ${clock(studio.start ?? 0)}–${clock(studio.end ?? 0)}; saving re-renders it from this clip.${studio.answer && !keepAnswer ? ' Its answer video was a part of that video, so choose one again.' : ''}`
      : text,
    error: !!moved,
    undo: () => { if (keyOf(bridge.state()) !== key) return; message = null; update(x => { Object.assign(x, before); }, true); },
  };
  renderProblems();
}

function wireEpisode() {
  const field = (id: string, set: (d: EpisodeDraft, v: string) => void) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.oninput = () => update(e => set(e.draft, el.value));
  };
  field('qId', (d, v) => { d.id = v.trim(); });
  field('qIntro', (d, v) => { d.intro = v; d.introAi = false; });
  field('qReveal', (d, v) => { d.reveal = v; d.revealAuto = false; });
  $('qRevealBuild').onclick = () => { update(e => { e.draft.revealAuto = true; }); $('qReveal').focus(); };
  $<HTMLSelectElement>('qEvent').onchange = ev => {
    const running = ai.state === 'running';
    update(e => {
      const type = (ev.target as HTMLSelectElement).value as EventType;
      e.draft.eventType = type;
      e.eventChosen = true;
      const added = TEMPLATES[type].filter(t => !t.optional && !e.draft.facts.some(f => f.kind === t.kind)).map(t => t.kind);
      for (const kind of added) e.draft.facts.push({ kind, value: '', source: '', verified: false });
      if (ai.state === 'done') e.draft = applyAiFacts(e.draft, ai.result, { only: added });
    }, true);
    // The AI was looking for another event's facts.
    if (running) { dropAi(); void askAi(); }
  };
  const loadSelect = document.getElementById('qLoad') as HTMLSelectElement | null;
  if (loadSelect) loadSelect.onchange = () => loadSaved(loadSelect.value, `Loaded ${loadSelect.value}.`);
  $('qDiscard').onclick = () => { const id = entry()?.draft.id; if (id) loadSaved(id, `Went back to the saved version of ${id}.`); };
  body.querySelectorAll<HTMLDetailsElement>('[data-section]').forEach(el => {
    el.querySelector('summary')!.onclick = () => { sections.set(el.dataset.section!, !el.open); };
  });
  const add = document.getElementById('qAddFact') as HTMLSelectElement | null;
  if (add) add.onchange = () => update(e => { e.draft.facts.push({ kind: add.value as FactKind, value: '', source: '', verified: false }); }, true);

  body.querySelectorAll<HTMLInputElement>('[data-fact]').forEach(el => {
    const handler = () => update(e => {
      const f = e.draft.facts[Number(el.dataset.fact)]!;
      if (el.dataset.key === 'verified') f.verified = el.checked;
      else if (el.dataset.key === 'source') f.source = el.value;
      else { f.value = el.value; delete f.ai; }
    });
    el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', handler);
  });
  $('qBuild').onclick = () => {
    update(e => { e.draft = generateQuestions(e.draft); }, true);
    const e = entry();
    const skipped = e ? skippedKinds(e.draft).map(k => FACT_LABELS[k]) : [];
    message = skipped.length ? { text: `Left out, because you removed ${skipped.length === 1 ? 'it' : 'them'}: ${skipped.join(', ')}. New question adds ${skipped.length === 1 ? 'it' : 'them'} back.`, error: false } : null;
    render();
    e?.draft.questions.forEach((q, i) => { if (usesEngine(e.draft, q.kind)) void suggestOptions(i, false); });
  };

  $('qNew').onclick = () => {
    const kind = $<HTMLSelectElement>('qNewKind').value as FactKind;
    message = null;
    update(e => { e.draft = addQuestion(e.draft, kind); }, true);
    const i = entry()?.draft.questions.findIndex(q => q.kind === kind) ?? -1;
    if (i < 0) return;
    goToQuestion(i, true);
    if (usesEngine(entry()!.draft, kind) && factOf(entry()!.draft, kind)) void suggestOptions(i, false);
  };
  const remove = document.getElementById('qRemove');
  if (remove) remove.onclick = removeCurrent;
  $('qPrev').onclick = () => goToQuestion(current - 1);
  $('qNext').onclick = () => goToQuestion(current + 1);
  $('qGo').onchange = () => goToQuestion(Number($<HTMLSelectElement>('qGo').value));
  // The correct answer is the question's fact, so editing it edits the fact.
  const answerFact = (change: (f: EpisodeDraft['facts'][number]) => void) => update(e => {
    const kind = e.draft.questions[current]!.kind;
    let fact = e.draft.facts.find(f => f.kind === kind);
    if (!fact) { fact = { kind, value: '', source: '', verified: false }; e.draft.facts.push(fact); }
    change(fact);
  });
  const correct = body.querySelector<HTMLInputElement>('[data-correct]');
  if (correct) correct.oninput = () => answerFact(f => { f.value = correct.value; delete f.ai; });
  const verified = body.querySelector<HTMLInputElement>('[data-correct-verified]');
  if (verified) verified.onchange = () => answerFact(f => { f.verified = verified.checked; });
  body.querySelectorAll<HTMLInputElement>('[data-make-correct]').forEach(el => {
    el.onchange = () => update(e => { e.draft = makeCorrect(e.draft, current, Number(el.dataset.makeCorrect)); }, true);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-clear]').forEach(b => {
    b.onclick = () => update(e => { e.draft.questions[current]!.wrong[Number(b.dataset.clear)] = { label: '', source: 'designer' }; }, true);
  });
  body.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[data-q][data-key]').forEach(el => {
    const handler = () => update(e => {
      const q = e.draft.questions[Number(el.dataset.q)]!;
      if (el.dataset.key === 'prompt') { q.prompt = el.value; $('qPromptCount').textContent = `${el.value.length} / ${PROMPT_LENGTH}`; }
      if (el.dataset.key === 'difficulty') q.difficulty = Number(el.value) as Difficulty;
      if (el.dataset.key === 'optional') q.optional = (el as HTMLInputElement).checked;
    });
    el.addEventListener(el instanceof HTMLInputElement && el.type === 'checkbox' || el instanceof HTMLSelectElement ? 'change' : 'input', handler);
  });
  body.querySelectorAll<HTMLInputElement>('[data-wrong]').forEach(el => {
    el.oninput = () => update(e => {
      const q = e.draft.questions[Number(el.dataset.q)]!;
      const j = Number(el.dataset.wrong);
      while (q.wrong.length <= j) q.wrong.push({ label: '', source: 'designer' });
      q.wrong[j] = { ...q.wrong[j]!, label: el.value, source: 'designer', rules: undefined };
      const badge = el.nextElementSibling;
      if (badge) badge.textContent = el.value ? 'designer' : '';
    });
  });
  body.querySelectorAll<HTMLInputElement>('[data-lock]').forEach(el => {
    el.onchange = () => update(e => {
      const q = e.draft.questions[Number(el.dataset.q)]!;
      const j = Number(el.dataset.lock);
      while (q.wrong.length <= j) q.wrong.push({ label: '', source: 'designer' });
      q.wrong[j] = { ...q.wrong[j]!, locked: el.checked };
    });
  });
  body.querySelectorAll<HTMLButtonElement>('[data-suggest]').forEach(b => {
    b.onclick = () => void suggestOptions(Number(b.dataset.suggest), false);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-expand]').forEach(b => {
    b.onclick = () => void suggestOptions(Number(b.dataset.expand), true);
  });
  wireAiOptions();
  body.querySelectorAll<HTMLButtonElement>('[data-apply-calibration]').forEach(b => {
    b.onclick = () => update(e => {
      const q = e.draft.questions[Number(b.dataset.applyCalibration)];
      if (q) q.difficulty = Number(b.dataset.difficulty) as Difficulty;
    }, true);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-apply-hint]').forEach(b => {
    b.onclick = () => update(e => {
      const q = e.draft.questions[Number(b.dataset.applyHint)]!;
      const hint = notes.get(q.kind)?.hint;
      if (hint) q.difficulty = hint.difficulty;
    }, true);
  });
  wireAi();
  body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-mask]').forEach(el => {
    el.onchange = () => update(e => {
      const m = e.masks[Number(el.dataset.mask)]!;
      if (el.dataset.key === 'questionId') m.questionId = el.value || undefined;
      else if (Number.isFinite(Number(el.value))) m[el.dataset.key as 'start' | 'end'] = Number(el.value);
    });
  });
  body.querySelectorAll<HTMLButtonElement>('[data-remove-mask]').forEach(b => {
    b.onclick = () => update(e => { e.masks.splice(Number(b.dataset.removeMask), 1); }, true);
  });
  $('qDraw').onclick = () => { drawing = !drawing; render(); if (drawing) $('video').scrollIntoView({ block: 'nearest' }); };
}

// ---------- Masks on the picture ----------

function pictureBox() {
  const v = $<HTMLVideoElement>('video');
  if (!v.videoWidth || !v.clientWidth) return null;
  const scale = Math.min(v.clientWidth / v.videoWidth, v.clientHeight / v.videoHeight);
  const w = v.videoWidth * scale, h = v.videoHeight * scale;
  return { left: (v.clientWidth - w) / 2, top: (v.clientHeight - h) / 2, w, h };
}

function drawMasks() {
  // The question clip gets the whole column while a mask is drawn on it.
  document.querySelector('main')!.classList.toggle('drawing', drawing);
  const s = bridge.state();
  const e = s.active ? entry() : null;
  const box = pictureBox();
  layer.hidden = panel.hidden || !e || !box || (!e.masks.length && !drawing);
  if (layer.hidden || !box || !e) return;
  Object.assign(layer.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.w}px`, height: `${box.h}px` });
  layer.classList.toggle('drawing', drawing);
  const now = $<HTMLVideoElement>('video').currentTime;
  layer.innerHTML = e.masks.map((m, i) => `<div class="mask-box${now >= m.start && now < m.end ? '' : ' idle'}" style="left:${m.x}%;top:${m.y}%;width:${m.w}%;height:${m.h}%"><span>${i + 1}</span></div>`).join('');
}

let origin: { x: number; y: number } | null = null;
const pct = (ev: PointerEvent) => {
  const r = layer.getBoundingClientRect();
  return { x: Math.min(100, Math.max(0, ((ev.clientX - r.left) / r.width) * 100)), y: Math.min(100, Math.max(0, ((ev.clientY - r.top) / r.height) * 100)) };
};
layer.addEventListener('pointerdown', ev => {
  if (!drawing) return;
  ev.preventDefault();
  layer.setPointerCapture(ev.pointerId);
  origin = pct(ev);
  const ghost = document.createElement('div');
  ghost.className = 'mask-box ghost';
  layer.append(ghost);
});
layer.addEventListener('pointermove', ev => {
  if (!origin) return;
  const p = pct(ev);
  const ghost = layer.querySelector<HTMLElement>('.ghost');
  if (ghost) Object.assign(ghost.style, { left: `${Math.min(origin.x, p.x)}%`, top: `${Math.min(origin.y, p.y)}%`, width: `${Math.abs(p.x - origin.x)}%`, height: `${Math.abs(p.y - origin.y)}%` });
});
layer.addEventListener('pointerup', ev => {
  if (!origin) return;
  const p = pct(ev);
  const rect = { x: Math.min(origin.x, p.x), y: Math.min(origin.y, p.y), w: Math.abs(p.x - origin.x), h: Math.abs(p.y - origin.y) };
  origin = null;
  drawing = false;
  const s = bridge.state();
  if (rect.w >= 1 && rect.h >= 1 && s.active) {
    const round = (n: number) => Math.round(n * 100) / 100;
    update(e => { e.masks.push({ x: round(rect.x), y: round(rect.y), w: round(rect.w), h: round(rect.h), start: s.active!.start, end: s.active!.end }); }, true);
  } else render();
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && drawing) { drawing = false; origin = null; render(); }
});
// Ctrl+Enter (Cmd+Enter on a Mac) uploads the selected clips. From Quiz questions it opens Export, which shows each clip's progress.
document.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey) || ev.repeat || !session.signedIn) return;
  if (exportTab.hidden && panel.hidden) return;
  ev.preventDefault();
  if (exportTab.hidden) $('tabExport').click();
  void uploadSelected();
});
$<HTMLVideoElement>('video').addEventListener('timeupdate', drawMasks);
new ResizeObserver(drawMasks).observe($('video'));

// ---------- Save ----------

/** A mask made for a removed question still hides its spot, for any question. */
function masksOf(e: Entry): Mask[] {
  return e.masks.map(m => (e.draft.questions.some(q => q.kind === m.questionId) ? m : { ...m, questionId: undefined }));
}

/** Marks the panel busy for the whole job, so nothing else starts between its steps. */
async function work(run: Run, job: () => Promise<void>) {
  bridge.setBusy(true);
  live = run;
  track(() => {});
  try {
    await job();
    track(r => { if (r.state === 'running') r.state = 'done'; });
  } catch (err) {
    const { message: text, cause } = err as Error;
    failed = text;
    message = { text, error: true, job: true };
    track(r => failRun(r, cause instanceof Error ? cause.message : text));
    // The sign-in ended meanwhile: ask for it again here, so that nothing on the page is lost to a reload.
    if (CLOUD && ((cause ?? err) as { status?: number }).status === 401) {
      session = { configured: true, signedIn: false, error: 'Your sign-in has ended. Sign in again, then upload again in Export; your clips and questions are still here.' };
      failed = '';
      message = null;
    }
  }
  live = null;
  working = '';
  bridge.setBusy(false);
  renderInPlace();
}
function step(status: string, text: string) {
  working = status;
  failed = '';
  message = { text, error: false, job: true };
  renderProblems();
}

/** The selected clips that are ready; the others stay on the timeline and say what they need. */
function readyClips(): Ready[] {
  const all = slots();
  return all.flatMap(({ clip, e }) => (clip.selected && e && clipState(e, clip, contentProblems(e, clip, all)) === 'ready' ? [{ clip, e }] : []));
}
interface Ready { clip: Active; e: Entry }
/** Saves the clips that changed since their last save; the first failure stops it. */
async function saveClips(list: Ready[]) {
  const s = bridge.state(), changed = list.filter(({ clip, e }) => !isSaved(e, clip)), done: string[] = [];
  for (const { clip, e } of changed) {
    track(r => setClip(r, clip.id, { state: 'rendering' }));
    try { await saveEpisode(e, s, clip, changed.length > 1 ? `Saving clip ${done.length + 1} of ${changed.length}…` : undefined); } catch (err) {
      throw list.length === 1 ? err : new Error(`${clip.name} could not be saved: ${(err as Error).message}${done.length ? ` Saved before it: ${done.join(', ')}.` : ''}`, { cause: err });
    }
    track(r => setClip(r, clip.id, { state: 'saved' }));
    done.push(e.draft.id);
  }
  if (done.length > 1) message = { text: `Saved ${done.length} clips to ${packMeta().title}: ${done.join(', ')}.`, error: false, job: true };
}
async function saveSelected() {
  if (bridge.state().busy || titleProblem()) return;
  const list = readyClips();
  if (list.length) await work(runOf('save', list), () => saveClips(list));
}
/** The one command: saves the selected clips that changed, then uploads their pack. */
async function uploadSelected() {
  if (bridge.state().busy) return;
  const list = readyClips();
  if (!list.length || titleProblem()) { $('cloudUpload').scrollIntoView({ block: 'nearest' }); return; }
  // Without a cloud address nothing would leave this computer, so say that before a long render.
  if (!cloud.configured) { await publishPack(); return; }
  await work(runOf('upload', list), async () => {
    try { await saveClips(list); } catch (err) { throw new Error(`Nothing was uploaded. ${(err as Error).message}`, { cause: (err as Error).cause ?? err }); }
    try { await sendPack(); } catch (err) {
      throw new Error(`Saved ${list.map(x => x.e.draft.id).join(', ')}, but the upload failed: ${(err as Error).message} Upload again to retry; nothing is rendered twice.`, { cause: err });
    }
  });
}

/** Renders the clip and stores it in its pack; throws when that fails. */
async function saveEpisode(e: Entry, s: EditorState, clip: Active, status = 'Saving…') {
  const meta = packMeta(), content = contentOf(e, clip);
  step(status, `Rendering the question clip and the answer video of ${clip.name}…`);
  const d = await bridge.call('/quiz/studio/episodes', {
    pack: meta,
    episode: toEpisode(e.draft),
    sourceTitle: s.sourceTitle,
    render: { id: s.source, start: clip.start, end: clip.end, crop: s.crop, filter: s.filter, hideCaptions: s.hideCaptions, resolution: s.resolution },
    masks: masksOf(e),
    originalPadding: answerPadding(clip),
    ...(e.answer ? { answer: { start: e.answer.start, end: e.answer.end, ...(e.answer.file ? { file: e.answer.file, source: bridge.answerFile(e.answer.file)?.id } : {}) } } : {}),
  });
  message = {
    text: `Saved ${e.draft.id} to ${meta.title} (${String(d.episodes)} clips).`, error: false, job: true,
    links: [[String(d.redacted), 'Question clip'], [String(d.original), 'Answer video'], ...(CLOUD ? [] : [[previewUrl(meta.id, e.draft.id), 'Preview as player'] as [string, string]])],
  };
  renamed.delete(packId);
  renaming = false;
  if (packId === NEW) { packId = meta.id; localStorage.setItem('clip-studio-quiz-pack', packId); newTitle = ''; }
  await loadPacks();
  const at = loaded?.studio.episodes[e.draft.id]?.savedAt, store = readStore();
  const key = store[clip.id] ? clip.id : rangeKey(s.sourceTitle, clip);
  // The draft may have been edited meanwhile: what was saved is the content sent above.
  if (at && store[key]) { store[key]!.saved = { content, at }; save(store); }
}

/** Sends the saved pack to the cloud; only clips the cloud has not seen are uploaded. */
async function publishPack() {
  const s = bridge.state();
  if (s.busy || packId === NEW && cloud.configured) return;
  if (!cloud.configured) { message = { text: cloud.error ?? 'Uploading is not set up. Reload the page to check again.', error: true, job: true }; failed = message.text; renderProblems(); return; }
  await work(newRun('upload', packClips().map(c => ({ ...c, state: 'saved' }))), sendPack);
}
async function sendPack() {
  step('Uploading…', `Uploading ${packMeta().title} to ${cloud.url}…`);
  track(startSending);
  const d = await bridge.call(`/quiz/studio/packs/${encodeURIComponent(packId)}/publish`, {}) as {
    url: string; uploaded: number; reused: number; episodes: { id: string; version: number; changed: boolean }[];
  };
  track(r => finishUpload(r, d, packClips()));
  const changed = d.episodes.filter(e => e.changed).length;
  message = {
    text: `Uploaded ${packMeta().title}: ${d.episodes.length} clip${d.episodes.length === 1 ? '' : 's'} online, ${changed} new or changed. `
      + (CLOUD ? 'Players see the new versions in their next game.' : `Sent ${d.uploaded} video files, ${d.reused} were already there.`),
    error: false, job: true, links: [[d.url, 'Play online']],
  };
  await loadPacks();
}

// ---------- Smart wrong options ----------

const factOf = (d: EpisodeDraft, kind: FactKind) => d.facts.find(f => f.kind === kind)?.value.trim() ?? '';

/**
 * Players and teams come from the catalog engine. A winner question uses it only when
 * the episode also asks for the teams: offering both teams as options would give them away.
 */
function usesEngine(d: EpisodeDraft, kind: FactKind) {
  if (kind === 'winner') return d.questions.some(q => q.kind === 'teams');
  return ENTITY_KINDS.includes(kind);
}

function contextFor(d: EpisodeDraft, q: QuestionDraft, exclude: string[]) {
  const year = Number(factOf(d, 'year')) || Number(factOf(d, 'date').slice(0, 4)) || undefined;
  const teams = splitTeams(factOf(d, 'teams'));
  return { correct: factOf(d, q.kind), kind: q.kind, year, matchTeams: teams.length === 2 ? teams : undefined, exclude };
}

async function lookup(name: string, type: 'player' | 'team', expand: boolean) {
  const r = await fetch('/quiz/studio/catalog/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, type, expand }) });
  const d = await r.json() as { error?: string };
  if (!r.ok) throw new Error(d.error || 'The lookup failed. Try again, or type the options yourself.');
  await loadCatalog();
}

/** Fills the empty and unlocked suggested slots of one question from the engine. */
async function suggestOptions(i: number, expand: boolean) {
  const e = entry();
  const q = e?.draft.questions[i];
  if (!e || !q) return;
  if (!usesEngine(e.draft, q.kind)) { update(x => { x.draft.questions[i] = fillSuggestions(x.draft, x.draft.questions[i]!); }, true); return; }
  if (!catalog || !rules) await loadCatalog();
  if (!catalog || !rules) { notes.set(q.kind, { problem: `The catalog is not available. ${CLOUD ? 'Check the connection' : 'Check that Clip Studio is running'} and press the button again, or type the options yourself.` }); render(); return; }
  notes.set(q.kind, {});
  const correct = factOf(e.draft, q.kind);
  if (!correct) { notes.set(q.kind, { problem: `Suggestions need the correct answer (${FACT_LABELS[q.kind]}). Type it in the first line under Answers, then press the button again.` }); render(); return; }
  const names = q.kind === 'teams' ? splitTeams(correct) : [correct];
  const type = PLAYER_KINDS.includes(q.kind) ? 'player' : 'team';
  const missing = names.filter(n => !catalog!.find(n, type));
  if (missing.length || expand) {
    busyKinds.add(q.kind); render();
    try {
      for (const n of expand ? names : missing) await lookup(n, type, expand);
    } catch (err) {
      notes.set(q.kind, { problem: (err as Error).message });
    } finally { busyKinds.delete(q.kind); }
  }
  update(x => {
    const question = x.draft.questions[i];
    if (!question || question.kind !== q.kind) return;
    const keep = question.wrong.filter(o => o.label.trim() && (o.locked || o.source === 'designer'));
    const ctx = contextFor(x.draft, question, keep.map(o => o.label));
    const result = suggestEntities(catalog!, rules!, ctx, 3 - keep.length);
    const picks: OptionDraft[] = result.picks.map((p: Pick) => ({ label: p.label, source: 'studio', rules: p.rules }));
    question.wrong = [...keep, ...picks];
    const base = TEMPLATES[x.draft.eventType].find(t => t.kind === question.kind)?.difficulty ?? question.difficulty;
    const lookupProblem = notes.get(question.kind)?.problem;
    notes.set(question.kind, {
      problem: lookupProblem ?? result.problem ?? (picks.length < 3 - keep.length ? 'The catalog had too few close matches. Try "Find more on Wikidata" or type the rest.' : undefined),
      hint: estimateDifficulty(base, result.correct, result.picks, catalog!),
    });
  }, true);
}

// ---------- AI helper ----------

function aiSection() {
  const body = (() => {
    if (!aiAvailable.available) return `<p><small>${esc(aiAvailable.reason ?? 'The AI helper is not available.')}</small></p>`;
    switch (ai.state) {
      case 'running': return `<p class="quiz-ai-status" role="status"><span class="spinner" aria-hidden="true"></span>Looking at four frames and the title… This usually takes under a minute.</p><div class="buttons"><button data-ai-cancel>Cancel</button></div>`;
      case 'failed': return `<p class="quiz-ai-status" role="alert" data-error="true">${esc(ai.error)}</p>${ai.retry ? '<div class="buttons"><button data-ai-ask>Try again</button></div>' : ''}`;
      case 'cancelled': return `<p class="quiz-ai-status" role="status">Cancelled. Nothing was changed.</p><div class="buttons"><button data-ai-ask>Suggest facts and wording</button></div>`;
      case 'done': return aiReview(ai.result, ai.at);
      default: return `<div class="buttons"><button data-ai-ask>Suggest facts and wording</button></div>`;
    }
  })();
  return `<div class="quiz-ai">
    <p><small>${esc(aiAvailable.label ?? 'The AI')} looks at frames from this clip and the video title, then suggests facts, wording and the strongest wrong options from the catalog candidates. Empty facts are filled in by themselves, unverified, and never replace what you typed. An empty intro is filled in too, unless the AI's names a fact. The reveal line is built from the facts. Everything else changes only when you choose "Use".</small></p>
    ${body}
  </div>`;
}

function aiReview(r: AiResult, at: Date) {
  const e = entry()!;
  const row = (label: string, value: string, detail: string, attr: string, used = false) =>
    `<li><span><strong>${esc(label)}</strong> ${esc(value)}${detail ? ` <small>${esc(detail)}</small>` : ''}</span>${used ? '<small>Filled in</small>' : `<button ${attr}>Use</button>`}</li>`;
  const items = [
    ...r.facts.map((f, j) => row(FACT_LABELS[f.kind], f.value, `${f.confidence} confidence · ${f.evidence}${factOf(e.draft, f.kind) && factOf(e.draft, f.kind) !== f.value ? ` · you have ${factOf(e.draft, f.kind)}` : ''}`, `data-ai-fact="${j}"`, factOf(e.draft, f.kind) === f.value.trim())),
    ...(r.intro ? [row('Intro', r.intro, givesAway(r.intro, [...e.draft.facts, ...r.facts]) ? 'names a fact, so it was not filled in' : '', 'data-ai-text="intro"', e.draft.intro === r.intro)] : []),
    ...(r.reveal ? [row('Reveal', r.reveal, '', 'data-ai-text="reveal"')] : []),
    ...r.prompts.map((p, j) => row(`Question (${FACT_LABELS[p.kind]})`, p.prompt, '', `data-ai-prompt="${j}"`)),
    ...r.picks.map((p, j) => row(`Wrong options (${FACT_LABELS[p.kind]})`, p.options.map(o => o.label + (o.inPool ? '' : ' (not in the catalog)')).join(', '),
      p.options.map(o => `${o.label}: ${o.why}`).filter(t => !t.endsWith(': ')).join(' · '), `data-ai-pick="${j}"`)),
  ];
  return `<p class="quiz-ai-status" role="status">Suggestions from ${esc(r.model)} at ${at.toLocaleTimeString()}. Check each one before you use it.</p>
    ${items.length ? `<ul class="quiz-ai-list">${items.join('')}</ul>` : '<p>No suggestions for this clip.</p>'}
    ${r.notes ? `<p><small>${esc(r.notes)}</small></p>` : ''}
    <div class="buttons"><button data-ai-ask>Ask again</button></div>`;
}

/** Above the facts: what the AI helper is doing with them, and the way to stop or repeat it. */
function factsStatus(d: EpisodeDraft) {
  const again = '<button data-ai-ask>Ask AI again</button>';
  switch (ai.state) {
    case 'running': return `<p class="quiz-ai-status" id="qFactsStatus" role="status"><span class="spinner" aria-hidden="true"></span>${esc(aiAvailable.label ?? 'The AI')} is looking at the clip to fill in the empty facts… <button data-ai-cancel>Stop</button></p>`;
    case 'failed': return `<p class="quiz-ai-status" id="qFactsStatus" role="alert" data-error="true">The facts were not filled in. ${esc(ai.error)} ${ai.retry ? again : ''}</p>`;
    case 'cancelled': return `<p class="quiz-ai-status" id="qFactsStatus" role="status">Stopped. ${again}</p>`;
    case 'done': {
      const n = d.facts.filter(f => f.ai).length;
      const more = [ai.result.intro && ai.result.intro !== d.intro && 'an intro', ai.result.reveal && 'another reveal line'].filter(Boolean).join(' and ');
      return `<p class="quiz-ai-status" id="qFactsStatus" role="status">${n ? `AI filled in ${n} fact${n === 1 ? '' : 's'}.` : 'The AI found nothing to fill in.'}${more ? ` It also suggests ${more} under AI helper.` : ''} ${again}</p>`;
    }
    default: return '';
  }
}

/** What the catalog knows about a candidate, so the AI can judge how believable it is. */
function describe(p: Pick) {
  const parts: string[] = [];
  const byId = new Map(catalog?.entities.map(e => [e.id, e]));
  const entities = p.entityIds.map(id => byId.get(id)).filter((e): e is Entity => !!e);
  if (entities.length === 1) {
    const e = entities[0]!;
    if (e.type === 'player') {
      if (e.position) parts.push(e.position);
      if (e.nationality) parts.push(e.nationality);
      if (e.active) parts.push(`active ${e.active[0]}-${e.active[1] ?? 'now'}`);
      const teams = (e.teams ?? []).slice(0, 6).map(t => (typeof t === 'string' ? t : `${t.name}${t.from ? ` ${t.from}-${t.to ?? 'now'}` : ''}`));
      if (teams.length) parts.push(`teams: ${teams.join(', ')}`);
      parts.push(`fame ${e.fame ?? 2}/5`);
    } else {
      parts.push(e.kind === 'national' ? `national team${e.confederation ? `, ${e.confederation}` : ''}` : `club${e.country ? `, ${e.country}` : ''}`);
      if (catalog) parts.push(`fame ${catalog.teamFameOf(e)}/5`);
    }
  }
  const fits = p.rules.map(id => rules?.rules.find(r => r.id === id)?.label ?? id);
  if (fits.length) parts.push(`fits: ${fits.join(', ').toLowerCase()}`);
  return parts.join('; ');
}

interface Pool { open: boolean; candidates: { label: string; about?: string }[] }

/**
 * Candidates the AI chooses wrong options from. Players and teams: the engine's best
 * fifteen with what the catalog knows about each. Years, scores and the rest: the rule
 * suggestions. Every pool is open: the AI may add its own ideas, which the panel marks.
 */
function poolFor(d: EpisodeDraft, q: QuestionDraft): Pool | null {
  if (!factOf(d, q.kind)) return null;
  if (usesEngine(d, q.kind)) {
    if (!catalog || !rules) return { open: true, candidates: [] };
    const picks = suggestEntities(catalog, { ...rules, rules: rules.rules.map(r => ({ ...r, maxPicks: undefined })) }, contextFor(d, q, []), 15).picks;
    return { open: true, candidates: picks.map(p => ({ label: p.label, about: describe(p) })) };
  }
  return { open: true, candidates: suggest(d, q.kind).map(o => ({ label: o.label, about: (o.rules ?? []).map(r => BUILT_IN_RULES[r] ?? r).join(', ') })) };
}

function pools(d: EpisodeDraft) {
  const out: Record<string, Pool> = {};
  for (const q of d.questions) {
    const pool = poolFor(d, q);
    if (pool) out[q.kind] = pool;
  }
  return out;
}

/** Every question with all of its options, as players see them together. */
function questionsFor(d: EpisodeDraft) {
  return d.questions.map(q => ({ kind: q.kind, prompt: q.prompt, options: [factOf(d, q.kind), ...q.wrong.map(o => o.label.trim())].filter(Boolean) }));
}

/** Puts AI options into the empty or replaceable slots; locked and typed options stay. */
function applyAiOptions(q: QuestionDraft, d: EpisodeDraft, options: AiOption[]) {
  const keep = q.wrong.filter(o => o.label.trim() && (o.locked || o.source === 'designer'));
  const taken = new Set([factOf(d, q.kind), ...keep.map(o => o.label)].map(l => l.toLowerCase()));
  const picks: OptionDraft[] = options.filter(o => !taken.has(o.label.toLowerCase())).slice(0, OPTIONS_PER_QUESTION - 1 - keep.length)
    .map(o => ({ label: o.label, source: 'studio', rules: [o.inPool ? 'ai-pick' : 'ai-idea'], ...(o.why ? { why: o.why } : {}) }));
  q.wrong = [...keep, ...picks];
}

function aiOptionsBlock(q: QuestionDraft, i: number) {
  const st = aiOptions.get(q.kind);
  if (!st) return '';
  if (st.state === 'running') return `<div class="quiz-ai-options"><p class="quiz-ai-status" role="status"><span class="spinner" aria-hidden="true"></span>Asking for wrong options… <button data-ai-options-cancel="${i}">Cancel</button></p></div>`;
  if (st.state === 'failed') return `<div class="quiz-ai-options"><p class="quiz-ai-status" role="alert" data-error="true">${esc(st.error)}</p></div>`;
  const rows = st.options.map((o, j) => `<li><span><strong>${esc(o.label)}</strong>${o.inPool ? '' : ' <small class="badge">not in the catalog</small>'} <small>${esc(o.why)}</small></span><button data-ai-option="${i}" data-index="${j}">Use</button></li>`);
  return `<div class="quiz-ai-options" data-ai-result="${i}">
    <p class="quiz-stale" data-ai-stale="${i}" role="status" hidden>Outdated: a fact or the wording changed after these were made. Regenerate them, or check each one before you use it.</p>
    ${rows.length ? `<ul class="quiz-ai-list">${rows.join('')}</ul>` : '<p><small>No new wrong options fit.</small></p>'}
    ${st.concerns.map(c => `<p class="quiz-note">Easy to rule out: <strong>${esc(c.label)}</strong>. ${esc(c.why)}</p>`).join('')}
    <div class="buttons">${rows.length ? `<button data-ai-options-use="${i}">Use the top ${Math.min(rows.length, OPTIONS_PER_QUESTION - 1)}</button>` : ''}<small>From ${esc(st.model)}. Locked and typed options stay.</small></div>
  </div>`;
}

/** What an answer suggestion depends on; a change makes shown suggestions outdated. */
const askedWith = (d: EpisodeDraft) => JSON.stringify([d.eventType, d.intro, d.facts.filter(f => f.value.trim()).map(f => [f.kind, f.value.trim()]), d.questions.map(q => [q.kind, q.prompt])]);

async function askAiOptions(i: number) {
  const e = entry();
  const q = e?.draft.questions[i];
  if (!e || !q) return;
  if (!catalog || !rules) await loadCatalog();
  const kind = q.kind;
  aiOptions.get(kind)?.state === 'running' && (aiOptions.get(kind) as { controller: AbortController }).controller.abort();
  const controller = new AbortController();
  aiOptions.set(kind, { state: 'running', controller });
  const asked = askedWith(e.draft);
  render();
  const keep = q.wrong.filter(o => o.label.trim() && (o.locked || o.source === 'designer')).map(o => o.label.trim());
  try {
    const r = await fetch('/quiz/studio/ai/options', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({
        kind, sourceTitle: bridge.state().sourceTitle, eventType: e.draft.eventType, intro: e.draft.intro,
        facts: e.draft.facts.filter(f => f.value.trim()).map(f => ({ kind: f.kind, value: f.value })),
        questions: questionsFor(e.draft), pool: poolFor(e.draft, q), keep, count: OPTIONS_PER_QUESTION - 1 - keep.length || 1,
      }),
    });
    const d = await r.json();
    if (aiOptions.get(kind) && (aiOptions.get(kind) as { controller?: AbortController }).controller !== controller) return;
    aiOptions.set(kind, r.ok ? { state: 'done', options: d.options ?? [], concerns: d.concerns ?? [], model: d.model ?? '', asked } : { state: 'failed', error: d.error || 'The AI helper failed.' });
  } catch (err) {
    if ((aiOptions.get(kind) as { controller?: AbortController } | undefined)?.controller !== controller) return;
    if ((err as Error).name === 'AbortError') aiOptions.delete(kind);
    else aiOptions.set(kind, { state: 'failed', error: 'The AI helper could not be reached.' });
  }
  render();
}

function wireAiOptions() {
  body.querySelectorAll<HTMLButtonElement>('[data-ai-options]').forEach(b => { b.onclick = () => void askAiOptions(Number(b.dataset.aiOptions)); });
  body.querySelectorAll<HTMLButtonElement>('[data-ai-options-cancel]').forEach(b => {
    b.onclick = () => {
      const q = entry()?.draft.questions[Number(b.dataset.aiOptionsCancel)];
      const st = q && aiOptions.get(q.kind);
      if (st?.state === 'running') st.controller.abort();
    };
  });
  body.querySelectorAll<HTMLButtonElement>('[data-ai-options-use]').forEach(b => {
    b.onclick = () => update(e => {
      const q = e.draft.questions[Number(b.dataset.aiOptionsUse)];
      const st = q && aiOptions.get(q.kind);
      if (q && st?.state === 'done') applyAiOptions(q, e.draft, st.options);
    }, true);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-ai-option]').forEach(b => {
    b.onclick = () => update(e => {
      const q = e.draft.questions[Number(b.dataset.aiOption)];
      const st = q && aiOptions.get(q.kind);
      const o = st?.state === 'done' ? st.options[Number(b.dataset.index)] : undefined;
      if (!q || !o || q.wrong.some(w => w.label.trim().toLowerCase() === o.label.toLowerCase())) return;
      const option: OptionDraft = { label: o.label, source: 'studio', rules: [o.inPool ? 'ai-pick' : 'ai-idea'], ...(o.why ? { why: o.why } : {}) };
      // Fill an empty slot first, then replace the last suggestion that is not locked.
      const slots = [...q.wrong];
      while (slots.length < OPTIONS_PER_QUESTION - 1) slots.push({ label: '', source: 'designer' });
      let j = slots.findIndex(w => !w.label.trim());
      if (j < 0) j = slots.map((w, k) => (!w.locked && w.source !== 'designer' ? k : -1)).filter(k => k >= 0).at(-1) ?? -1;
      if (j < 0) return;
      slots[j] = option;
      q.wrong = slots.filter(w => w.label.trim());
    }, true);
  });
}

/** Forgets the current request and its answer; a late reply is ignored. */
function dropAi() {
  const old = ai;
  ai = { state: 'idle' };
  if (old.state === 'running') old.controller.abort();
}

/** Whether the AI should fill in this clip's facts without being asked: once per clip, on an empty form. */
function autoWanted(): string | null {
  const s = bridge.state();
  if (panel.hidden || s.busy || !s.source || !s.active || !session.signedIn || !aiAvailable.available || autoOff || ai.state !== 'idle' || autoFailed.has(s.active.id)) return null;
  const e = entry();
  return e && !e.aiAsked && isUntouched(e.draft) ? s.active.id : null;
}

/** Asks shortly after a clip opens, so stepping through clips does not send a request for each. */
function autoFill() {
  const key = autoWanted();
  if (autoTimer && autoTimer.key === key) return;
  if (autoTimer) clearTimeout(autoTimer.id);
  autoTimer = key ? { key, id: window.setTimeout(() => { autoTimer = null; if (autoWanted() === key) void askAi(true); }, 800) } : null;
}

/** Draws the form again under someone who may be typing: the field, its text cursor and the scroll stay. */
function renderInPlace() {
  const el = document.activeElement as HTMLInputElement | null;
  const mine = el && panel.contains(el) ? el : null;
  const label = mine?.getAttribute('aria-label');
  const find = mine ? (mine.id ? `#${CSS.escape(mine.id)}` : label ? `${mine.tagName}[aria-label="${CSS.escape(label)}"]` : '') : '';
  let caret: [number | null, number | null] = [null, null];
  try { caret = [mine!.selectionStart, mine!.selectionEnd]; } catch { /* not a text field */ }
  render();
  const next = find ? panel.querySelector<HTMLInputElement>(find) : null;
  if (!next) return;
  next.focus({ preventScroll: true });
  try { if (caret[0] !== null) next.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ }
}

async function askAi(auto = false) {
  const s = bridge.state();
  const e = entry();
  if (!e || !s.source || !s.active || ai.state === 'running') return;
  const controller = new AbortController();
  const key = s.active.id;
  // Its own unchecked facts are not evidence for the next answer.
  const known = e.draft.facts.filter(f => f.value.trim() && (!f.ai || f.verified));
  const fresh = isUntouched({ ...e.draft, facts: known });
  const eventChosen = !!e.eventChosen || !fresh;
  ai = { state: 'running', controller };
  renderInPlace();
  try {
    const frames = bridge.frames ? await bridge.frames(s.active.start, s.active.end) : null;
    if (ai.state !== 'running' || ai.controller !== controller) return;
    const r = await fetch('/quiz/studio/ai/suggest', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({
        id: s.source, start: s.active.start, end: s.active.end, sourceTitle: s.sourceTitle, eventType: e.draft.eventType,
        eventChosen, intro: e.draft.introAi ? '' : e.draft.intro,
        facts: known.map(f => ({ kind: f.kind, value: f.value })),
        questions: questionsFor(e.draft),
        pools: pools(e.draft),
        ...(frames ? { frames } : {}),
      }),
    });
    const d = await r.json();
    if (ai.state !== 'running' || ai.controller !== controller) return;
    if (r.ok) {
      const result = d as AiResult;
      ai = { state: 'done', result, at: new Date() };
      update(x => { x.aiAsked = true; x.draft = applyAiIntro(applyAiFacts(x.draft, result, { fresh, eventChosen: eventChosen || !!x.eventChosen }), result); });
    } else {
      ai = { state: 'failed', error: d.error || 'The AI helper failed.', retry: d.retry !== false };
      if (r.status === 503) autoOff = true;
    }
  } catch (err) {
    if (ai.state !== 'running' || ai.controller !== controller) return;
    ai = (err as Error).name === 'AbortError' ? { state: 'cancelled' } : { state: 'failed', error: `${SERVER} could not be reached.`, retry: true };
    if (ai.state === 'cancelled') update(x => { x.aiAsked = true; });
  }
  if (auto && ai.state === 'failed') autoFailed.add(key);
  renderInPlace();
}

function wireAi() {
  body.querySelectorAll<HTMLButtonElement>('[data-ai-ask]').forEach(b => { b.onclick = () => void askAi(); });
  body.querySelectorAll<HTMLButtonElement>('[data-ai-cancel]').forEach(b => { b.onclick = () => { if (ai.state === 'running') ai.controller.abort(); }; });
  if (ai.state !== 'done') return;
  const r = ai.result;
  body.querySelectorAll<HTMLButtonElement>('[data-ai-fact]').forEach(b => {
    b.onclick = () => update(e => {
      const f = r.facts[Number(b.dataset.aiFact)]!;
      const fact = e.draft.facts.find(x => x.kind === f.kind);
      // Suggested facts are never verified: the designer checks a source first.
      const suggested = { value: f.value, verified: false, ai: { confidence: f.confidence, evidence: f.evidence } };
      if (fact) Object.assign(fact, suggested);
      else e.draft.facts.push({ kind: f.kind, source: '', ...suggested });
    }, true);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-ai-text]').forEach(b => {
    b.onclick = () => update(e => { if (b.dataset.aiText === 'intro') { e.draft.intro = r.intro; e.draft.introAi = true; } else { e.draft.reveal = r.reveal; e.draft.revealAuto = false; } }, true);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-ai-prompt]').forEach(b => {
    b.onclick = () => update(e => {
      const p = r.prompts[Number(b.dataset.aiPrompt)]!;
      const q = e.draft.questions.find(x => x.kind === p.kind);
      if (q) q.prompt = p.prompt;
    }, true);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-ai-pick]').forEach(b => {
    b.onclick = () => update(e => {
      const p = r.picks[Number(b.dataset.aiPick)]!;
      const q = e.draft.questions.find(x => x.kind === p.kind);
      if (q) applyAiOptions(q, e.draft, p.options);
    }, true);
  });
}

// ---------- Follow the editor ----------

document.addEventListener('clipstudio:change', () => {
  const s = bridge.state();
  const key = keyOf(s);
  const range = s.active ? rangeKey(s.sourceTitle, s.active) : '';
  const trimmed = range !== lastRange;
  lastRange = range;
  if (key !== lastKey) {
    lastKey = key; current = 0; message = null; failed = ''; drawing = false; notes.clear();
    for (const st of aiOptions.values()) if (st.state === 'running') st.controller.abort();
    aiOptions.clear();
    if (ai.state === 'running') ai.controller.abort();
    ai = { state: 'idle' };
    render();
  }
  else if (trimmed) render(); // same clip, new times in the heading
  else { renderProblems(); summary(); }
  renderLog();
  // An earlier clip was waiting for its video. The editor finishes opening it first.
  if (wanted && s.source && !s.busy && s.source !== wanted.source) {
    const { clip } = wanted;
    wanted = null;
    if (s.sourceTitle === clip.title) setTimeout(() => void bringBack(clip));
    else setTimeout(() => bridge.tell(`This is “${s.sourceTitle}”, not “${clip.title}”, so ${clip.id} was not opened.`, true));
  }
  autoFill();
});
let lastSelection = '';
document.addEventListener('clipstudio:selection', () => {
  const now = bridge.state().clips.filter(c => c.selected).map(c => c.id).join();
  // Another choice of clips is a new try, so an old failure no longer hides what it would do.
  if (now !== lastSelection) failed = '';
  lastSelection = now;
  renderUpload();
});
document.addEventListener('clipstudio:stage', ev => {
  // The pack and its title can be set in both tabs.
  const stage = (ev as CustomEvent<string>).detail;
  if (stage === 'export') renderCloud(); else if (stage === 'quiz' && session.signedIn) render();
  if (panel.hidden && drawing) { drawing = false; origin = null; render(); } else drawMasks();
  autoFill();
});
void loadSession().then(() => { if (session.signedIn) setCodeLogin(null); else void checkCode(); }).then(loadCatalog).then(loadPacks);
