// Clip Studio's quiz panel: facts, questions, options and masks for the active
// timeline episode, saved into a local pack by the service. Loaded by the editor
// (clip-studio/index.html) as a module; talks to the editor through window.clipStudio.

import {
  FACT_LABELS, TEMPLATES, draftProblems, emptyDraft, factKindsFor, fillSuggestions, fromEpisode,
  generateQuestions, slug, toEpisode, type EpisodeDraft, type QuestionDraft,
} from '../authoring.js';
import { EVENT_TYPES, OPTIONS_PER_QUESTION, type Difficulty, type EventType, type FactKind, type Pack } from '../pack.js';
import { BASE_POINTS, DIFFICULTY_LABELS } from '../scoring.js';

interface Active { index: number; name: string; start: number; end: number }
interface EditorState {
  source: string | null; duration: number; fps: number; busy: boolean; sourceTitle: string;
  crop: number[]; filter: string; hideCaptions: boolean; resolution: string | number; active: Active | null;
}
interface Bridge {
  state(): EditorState;
  call(path: string, body: unknown): Promise<Record<string, unknown>>;
  setBusy(value: boolean): void;
  seek(seconds: number): void;
}
/** A rectangle in percent of the source frame, shown between two source times. */
export interface Mask { x: number; y: number; w: number; h: number; start: number; end: number; questionId?: string }
interface Entry { draft: EpisodeDraft; masks: Mask[] }
interface PackInfo { id: string; title: string; episodes: number }
interface StudioEpisode { sourceTitle?: string; start?: number; end?: number; masks?: Mask[] }

const bridge = (window as unknown as { clipStudio: Bridge }).clipStudio;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const body = $('quizBody');
const layer = $('maskLayer');
const panel = $<HTMLDetailsElement>('quizPanel');
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;

const STORE = 'clip-studio-quiz-drafts';
const NEW = '__new__';
let packs: PackInfo[] = [];
let packId = localStorage.getItem('clip-studio-quiz-pack') || NEW;
let newTitle = '';
let loaded: { pack: Pack; studio: { episodes: Record<string, StudioEpisode> } } | null = null;
let drawing = false;
let message: { text: string; error: boolean; links?: [string, string][] } | null = null;
let lastKey = '';

// ---------- Drafts, kept in localStorage so a reload or an update never loses them ----------

function readStore(): Record<string, Entry & { touched: number }> {
  try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return {}; }
}
function keyOf(s: EditorState) {
  return s.active ? `${s.sourceTitle}|${s.active.start.toFixed(3)}|${s.active.end.toFixed(3)}` : '';
}
function entry(): Entry | null {
  const s = bridge.state();
  const key = keyOf(s);
  if (!key) return null;
  const store = readStore();
  if (!store[key]) {
    store[key] = { draft: emptyDraft('goal', `${slug(s.sourceTitle || 'episode').slice(0, 40)}-${String(s.active!.index + 1).padStart(2, '0')}`), masks: [], touched: Date.now() };
    save(store);
  }
  return store[key]!;
}
function save(store: Record<string, Entry & { touched: number }>) {
  const keys = Object.keys(store).sort((a, b) => store[b]!.touched - store[a]!.touched);
  for (const k of keys.slice(60)) delete store[k];
  localStorage.setItem(STORE, JSON.stringify(store));
}
function update(change: (e: Entry) => void, rerender = false) {
  const s = bridge.state();
  const key = keyOf(s);
  const store = readStore();
  const e = store[key];
  if (!e) return;
  change(e);
  e.touched = Date.now();
  save(store);
  if (rerender) render(); else { renderProblems(); drawMasks(); summary(); }
}

// ---------- Packs ----------

async function loadPacks() {
  try {
    const r = await fetch('/quiz/studio/packs', { cache: 'no-store' });
    const d = (await r.json()) as { packs: PackInfo[] };
    packs = d.packs;
  } catch { packs = []; }
  if (packId !== NEW && !packs.some(p => p.id === packId)) packId = NEW;
  await loadPack();
}
async function loadPack() {
  loaded = null;
  if (packId !== NEW) {
    try {
      const r = await fetch(`/quiz/studio/packs/${encodeURIComponent(packId)}`, { cache: 'no-store' });
      if (r.ok) loaded = await r.json();
    } catch { /* service stopped; the form still works */ }
  }
  render();
}
function packMeta() {
  if (packId === NEW) return { id: slug(newTitle), title: newTitle.trim() };
  const p = packs.find(x => x.id === packId);
  return { id: packId, title: loaded?.pack.title ?? p?.title ?? packId };
}

// ---------- Rendering ----------

function summary() {
  const s = bridge.state();
  const e = s.active ? entry() : null;
  $('quizSummary').textContent = !s.source ? 'Import footage first'
    : !s.active ? 'Select an episode'
    : `${s.active.name} · ${e!.draft.questions.length} questions · ${draftProblems(e!.draft).length ? 'draft' : 'ready to save'}`;
}

function render() {
  summary();
  const s = bridge.state();
  const meta = packMeta();
  const packRow = `<div class="quiz-row">
      <label>Pack<select id="qPack">
        ${packs.map(p => `<option value="${esc(p.id)}" ${p.id === packId ? 'selected' : ''}>${esc(p.title)} (${p.episodes})</option>`).join('')}
        <option value="${NEW}" ${packId === NEW ? 'selected' : ''}>New pack…</option>
      </select></label>
      ${packId === NEW ? `<label>New pack title<input id="qPackTitle" value="${esc(newTitle)}" maxlength="80" placeholder="World Cup goals"></label>
        <small>Folder: quiz-packs/${esc(meta.id || '…')}</small>` : ''}
      <a href="/quiz/" target="_blank" rel="noopener">Play packs in Quiz Arena</a>
    </div>`;
  if (!s.source || !s.active) {
    body.innerHTML = `${packRow}<p class="quiz-empty">${s.source ? 'Select an episode on the timeline to write its questions.' : 'Import footage and keep an episode to write its questions.'}</p>`;
    wirePack();
    drawMasks();
    return;
  }
  const { draft, masks } = entry()!;
  const savedEpisodes = loaded?.pack.episodes ?? [];
  body.innerHTML = `${packRow}
    <div class="quiz-grid">
      <fieldset class="quiz-episode"><legend>${esc(s.active.name)} · ${clock(s.active.start)}–${clock(s.active.end)}</legend>
        ${savedEpisodes.length ? `<label>Edit a saved episode<select id="qLoad"><option value="">Choose…</option>${savedEpisodes.map(e => `<option value="${esc(e.id)}">${esc(e.id)}</option>`).join('')}</select></label>` : ''}
        <label>Episode id<input id="qId" value="${esc(draft.id)}" maxlength="64" spellcheck="false"></label>
        <label>Event<select id="qEvent">${EVENT_TYPES.map(t => `<option value="${t}" ${t === draft.eventType ? 'selected' : ''}>${t[0]!.toUpperCase() + t.slice(1)}</option>`).join('')}</select></label>
        <label>Intro (no spoilers)<input id="qIntro" value="${esc(draft.intro)}" maxlength="160" placeholder="A late winner from outside the box."></label>
        <label>Reveal line<textarea id="qReveal" rows="2" maxlength="300" placeholder="Scorer, minute, match and competition.">${esc(draft.reveal)}</textarea></label>
      </fieldset>
      <fieldset class="quiz-facts"><legend>Facts</legend>
        <table><thead><tr><th>Fact</th><th>Value</th><th>Source link</th><th>Verified</th></tr></thead><tbody>
        ${draft.facts.map((f, i) => `<tr>
          <th scope="row">${esc(FACT_LABELS[f.kind])}</th>
          <td><input data-fact="${i}" data-key="value" value="${esc(f.value)}" aria-label="${esc(FACT_LABELS[f.kind])}"></td>
          <td><input data-fact="${i}" data-key="source" value="${esc(f.source)}" type="url" placeholder="https://…" aria-label="Source for ${esc(FACT_LABELS[f.kind])}"></td>
          <td><input data-fact="${i}" data-key="verified" type="checkbox" ${f.verified ? 'checked' : ''} aria-label="${esc(FACT_LABELS[f.kind])} verified"></td>
        </tr>`).join('')}
        </tbody></table>
        <label class="inline">Add a fact<select id="qAddFact"><option value="">Choose…</option>${factKindsFor(draft.eventType).filter(k => !draft.facts.some(f => f.kind === k)).map(k => `<option value="${k}">${esc(FACT_LABELS[k])}</option>`).join('')}</select></label>
      </fieldset>
    </div>
    <fieldset class="quiz-questions"><legend>Questions</legend>
      <div class="buttons"><button id="qBuild" class="accent">Build questions from facts</button><small>Each filled fact with a template becomes a question. Your edits are kept.</small></div>
      ${draft.questions.map((q, i) => questionCard(draft, q, i)).join('')}
    </fieldset>
    <fieldset class="quiz-masks"><legend>Masks</legend>
      <p><small>Hide only what gives an answer away, such as a name caption. Draw on the picture while the clip shows it.</small></p>
      ${masks.map((m, i) => `<div class="quiz-mask">
        <strong>Mask ${i + 1}</strong>
        <label>From<input type="number" step="0.04" min="0" data-mask="${i}" data-key="start" value="${m.start.toFixed(2)}"></label>
        <label>To<input type="number" step="0.04" min="0" data-mask="${i}" data-key="end" value="${m.end.toFixed(2)}"></label>
        <label>Protects<select data-mask="${i}" data-key="questionId"><option value="">Any question</option>${draft.questions.map(q => `<option value="${q.kind}" ${m.questionId === q.kind ? 'selected' : ''}>${esc(q.prompt)}</option>`).join('')}</select></label>
        <button data-remove-mask="${i}" aria-label="Remove mask ${i + 1}">Remove</button>
      </div>`).join('')}
      <button id="qDraw" aria-pressed="${drawing}">${drawing ? 'Drag on the picture… (Esc cancels)' : 'Draw a mask'}</button>
    </fieldset>
    <div class="quiz-save">
      <ul id="qProblems" aria-live="polite"></ul>
      <button id="qSave" class="accent">Render and save episode</button>
      <p id="qMessage" role="status"></p>
    </div>`;
  wirePack();
  wireEpisode();
  renderProblems();
  drawMasks();
}

function questionCard(draft: EpisodeDraft, q: QuestionDraft, i: number) {
  const correct = draft.facts.find(f => f.kind === q.kind)?.value ?? '';
  const wrong = [...q.wrong];
  while (wrong.length < OPTIONS_PER_QUESTION - 1) wrong.push({ label: '', source: 'designer' });
  return `<div class="quiz-question" data-q="${i}">
    <div class="quiz-row">
      <label class="grow">Question<input data-q="${i}" data-key="prompt" value="${esc(q.prompt)}"></label>
      <label>Difficulty<select data-q="${i}" data-key="difficulty">${([1, 2, 3, 4, 5] as Difficulty[]).map(d => `<option value="${d}" ${d === q.difficulty ? 'selected' : ''}>${DIFFICULTY_LABELS[d]} · ${BASE_POINTS[d]}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" data-q="${i}" data-key="optional" ${q.optional ? 'checked' : ''}> Optional</label>
      <button data-remove-q="${i}" aria-label="Remove question ${i + 1}">Remove</button>
    </div>
    <ol class="quiz-options">
      <li class="correct"><span>✓ ${esc(correct || `fill in ${FACT_LABELS[q.kind]}`)}</span><small>from the ${esc(FACT_LABELS[q.kind].toLowerCase())} fact</small></li>
      ${wrong.map((o, j) => `<li>
        <input data-q="${i}" data-wrong="${j}" value="${esc(o.label)}" aria-label="Wrong option ${j + 1} for ${esc(q.prompt)}" placeholder="Wrong option ${j + 1}">
        <small class="badge">${o.label ? esc(o.source === 'studio' ? `suggested: ${(o.rules ?? []).join(', ')}` : o.source) : ''}</small>
        <label class="check"><input type="checkbox" data-q="${i}" data-lock="${j}" ${o.locked ? 'checked' : ''}> Lock</label>
      </li>`).join('')}
    </ol>
    <button data-suggest="${i}">Suggest missing options</button>
  </div>`;
}

function renderProblems() {
  const list = document.getElementById('qProblems');
  const saveButton = document.getElementById('qSave') as HTMLButtonElement | null;
  const e = entry();
  if (!list || !saveButton || !e) return;
  const problems = [...draftProblems(e.draft)];
  const meta = packMeta();
  if (!meta.title) problems.unshift('Give the new pack a title.');
  list.innerHTML = problems.map(p => `<li>${esc(p)}</li>`).join('');
  const s = bridge.state();
  saveButton.disabled = s.busy || problems.length > 0;
  const status = document.getElementById('qMessage')!;
  if (message) {
    status.dataset.error = String(message.error);
    status.innerHTML = esc(message.text) + (message.links ?? []).map(([href, label]) => ` <a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}</a>`).join(' ·');
  }
}

// ---------- Events ----------

function wirePack() {
  const select = document.getElementById('qPack') as HTMLSelectElement | null;
  if (select) select.onchange = () => {
    packId = select.value;
    localStorage.setItem('clip-studio-quiz-pack', packId);
    message = null;
    void loadPack();
  };
  const title = document.getElementById('qPackTitle') as HTMLInputElement | null;
  if (title) title.oninput = () => {
    newTitle = title.value;
    const folder = title.parentElement?.nextElementSibling;
    if (folder) folder.textContent = `Folder: quiz-packs/${slug(newTitle) || '…'}`;
    renderProblems();
  };
}

function wireEpisode() {
  const field = (id: string, set: (d: EpisodeDraft, v: string) => void) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.oninput = () => update(e => set(e.draft, el.value));
  };
  field('qId', (d, v) => { d.id = v.trim(); });
  field('qIntro', (d, v) => { d.intro = v; });
  field('qReveal', (d, v) => { d.reveal = v; });
  $<HTMLSelectElement>('qEvent').onchange = ev => update(e => {
    const type = (ev.target as HTMLSelectElement).value as EventType;
    e.draft.eventType = type;
    for (const t of TEMPLATES[type]) {
      if (!t.optional && !e.draft.facts.some(f => f.kind === t.kind)) e.draft.facts.push({ kind: t.kind, value: '', source: '', verified: false });
    }
  }, true);
  const loadSelect = document.getElementById('qLoad') as HTMLSelectElement | null;
  if (loadSelect) loadSelect.onchange = () => {
    const ep = loaded?.pack.episodes.find(x => x.id === loadSelect.value);
    if (!ep) return;
    const studio = loaded?.studio.episodes[ep.id];
    const s = bridge.state();
    update(e => { e.draft = fromEpisode(ep); e.masks = studio?.masks ?? []; }, true);
    message = studio && (studio.sourceTitle !== s.sourceTitle || Math.abs((studio.start ?? 0) - s.active!.start) > 0.05)
      ? { text: `Loaded ${ep.id}. It was cut from "${studio.sourceTitle}" at ${clock(studio.start ?? 0)}–${clock(studio.end ?? 0)}; saving re-renders it from this episode.`, error: true }
      : { text: `Loaded ${ep.id}.`, error: false };
    renderProblems();
  };
  const add = document.getElementById('qAddFact') as HTMLSelectElement | null;
  if (add) add.onchange = () => update(e => { e.draft.facts.push({ kind: add.value as FactKind, value: '', source: '', verified: false }); }, true);

  body.querySelectorAll<HTMLInputElement>('[data-fact]').forEach(el => {
    const handler = () => update(e => {
      const f = e.draft.facts[Number(el.dataset.fact)]!;
      if (el.dataset.key === 'verified') f.verified = el.checked;
      else if (el.dataset.key === 'source') f.source = el.value;
      else f.value = el.value;
    });
    el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', handler);
  });
  $('qBuild').onclick = () => update(e => { e.draft = generateQuestions(e.draft); }, true);

  body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-q][data-key]').forEach(el => {
    const handler = () => update(e => {
      const q = e.draft.questions[Number(el.dataset.q)]!;
      if (el.dataset.key === 'prompt') q.prompt = el.value;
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
    b.onclick = () => update(e => {
      const i = Number(b.dataset.suggest);
      e.draft.questions[i] = fillSuggestions(e.draft, e.draft.questions[i]!);
    }, true);
  });
  body.querySelectorAll<HTMLButtonElement>('[data-remove-q]').forEach(b => {
    b.onclick = () => update(e => { e.draft.questions.splice(Number(b.dataset.removeQ), 1); }, true);
  });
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
  $('qDraw').onclick = () => { drawing = !drawing; render(); };
  $('qSave').onclick = () => void saveEpisode();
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
  const s = bridge.state();
  const e = s.active ? entry() : null;
  const box = pictureBox();
  layer.hidden = !panel.open || !e || !box || (!e.masks.length && !drawing);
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
$<HTMLVideoElement>('video').addEventListener('timeupdate', drawMasks);
new ResizeObserver(drawMasks).observe($('video'));

// ---------- Save ----------

async function saveEpisode() {
  const s = bridge.state();
  const e = entry();
  if (!e || !s.source || !s.active || s.busy) return;
  const problems = draftProblems(e.draft);
  const meta = packMeta();
  if (problems.length || !meta.title || !meta.id) { renderProblems(); return; }
  bridge.setBusy(true);
  message = { text: 'Rendering the redacted and original clips…', error: false };
  renderProblems();
  try {
    const d = await bridge.call('/quiz/studio/episodes', {
      pack: meta,
      episode: toEpisode(e.draft),
      sourceTitle: s.sourceTitle,
      render: { id: s.source, start: s.active.start, end: s.active.end, crop: s.crop, filter: s.filter, hideCaptions: s.hideCaptions, resolution: s.resolution },
      masks: e.masks,
      originalPadding: 2,
    });
    message = {
      text: `Saved ${e.draft.id} to ${meta.title} (${String(d.episodes)} episodes).`, error: false,
      links: [[String(d.redacted), 'Redacted clip'], [String(d.original), 'Original clip'], ['/quiz/', 'Play in Quiz Arena']],
    };
    if (packId === NEW) { packId = meta.id; localStorage.setItem('clip-studio-quiz-pack', packId); newTitle = ''; }
    bridge.setBusy(false);
    await loadPacks();
  } catch (err) {
    message = { text: (err as Error).message, error: true };
    bridge.setBusy(false);
    renderProblems();
  }
}

// ---------- Follow the editor ----------

document.addEventListener('clipstudio:change', () => {
  const key = keyOf(bridge.state());
  if (key !== lastKey) { lastKey = key; message = null; drawing = false; render(); }
  else { renderProblems(); summary(); }
});
panel.addEventListener('toggle', drawMasks);
void loadPacks();
