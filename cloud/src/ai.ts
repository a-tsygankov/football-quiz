// The online studio's AI helper: Gemini, called from the Worker so the key never reaches
// the browser. It asks exactly what the local service asks (quiz-arena/rules/ai-helper.json)
// and checks the answer the same way (clip-studio/ai_helper.py), so both studios behave alike.

import SPEC from '../../quiz-arena/rules/ai-helper.json';
import { type Env, HttpError } from './lib.js';

export const DEFAULT_MODEL = 'gemini-3.8-flash';
const GEMINI_URL = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
const NO_KEY = 'The online AI helper is not set up: add the GEMINI_API_KEY secret to the Worker (scripts/set-cloud-secrets).';
const FACT_KINDS: string[] = SPEC.factKinds;
const EVENT_TYPES: string[] = SPEC.eventTypes;
const MAX_OPTIONS = 5;

/** A failure the designer can act on: 503 means a retry will not help, 502 that it may. */
export class AiError extends HttpError {
  constructor(status: 502 | 503, message: string) { super(status, message); }
}

function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== 'object') return node;
  const ref = (node as { $ref?: string }).$ref;
  if (ref === '#/$defs/kind') return { type: 'string', enum: FACT_KINDS };
  if (ref?.startsWith('#/$defs/')) return expand((SPEC.defs as Record<string, unknown>)[ref.slice('#/$defs/'.length)]);
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, expand(v)]));
}

export const SUGGEST_SCHEMA = expand(SPEC.suggest.schema);
export const OPTIONS_SCHEMA = expand(SPEC.options.schema);
export const SUGGEST_SYSTEM = [...SPEC.suggest.system, '', ...SPEC.optionGuide].join('\n');
export const OPTIONS_SYSTEM = [...SPEC.options.system, '', ...SPEC.optionGuide].join('\n');

export function aiStatus(env: Env) {
  const base = { provider: 'gemini', label: 'Gemini' };
  return env.GEMINI_API_KEY ? { ...base, available: true, model: env.GEMINI_MODEL || DEFAULT_MODEL } : { ...base, available: false, reason: NO_KEY };
}

// ---------- Requests ----------

interface Candidate { label: string; about: string }
interface Pool { open: boolean; candidates: Candidate[] }
interface Fact { kind: string; value: unknown }
interface QuestionIn { kind: string; prompt?: string; options?: unknown[] }
export interface SuggestRequest {
  sourceTitle?: string; eventType?: string; eventChosen?: boolean; intro?: string; start?: number; end?: number;
  facts?: Fact[]; questions?: QuestionIn[]; pools?: Record<string, unknown>; frames?: { t: number; data: string }[];
}
export interface OptionsRequest extends SuggestRequest { kind?: string; pool?: unknown; keep?: unknown[]; count?: number }

const str = (v: unknown) => String(v ?? '').trim();

export function poolOf(value: unknown): Pool {
  const v = Array.isArray(value) ? { open: false, candidates: value } : value;
  if (!v || typeof v !== 'object') return { open: false, candidates: [] };
  const raw = (v as { candidates?: unknown }).candidates;
  const candidates: Candidate[] = [];
  for (const c of (Array.isArray(raw) ? raw : []).slice(0, 20)) {
    const o = typeof c === 'string' ? { label: c } : (c as { label?: unknown; about?: unknown } | null) ?? {};
    const label = str(o.label).slice(0, 80);
    if (label) candidates.push({ label, about: str(o.about).slice(0, 200) });
  }
  return { open: !!(v as { open?: unknown }).open, candidates };
}

const factValue = (d: SuggestRequest, kind: string) => str((d.facts ?? []).find(f => f?.kind === kind)?.value);

function poolLines(kind: string, pool: Pool) {
  const mode = pool.open ? 'open: pick from these or write your own' : 'closed: copy labels from this list only';
  return [`- ${kind} (${mode})`, ...pool.candidates.map(c => `    ${c.label}${c.about ? ` (${c.about})` : ''}`)];
}

function contextLines(d: SuggestRequest) {
  const known = (d.facts ?? []).filter(f => str(f?.value)).map(f => `- ${f.kind}: ${str(f.value)}`);
  const questions = (d.questions ?? []).map(q => {
    const options = (q.options ?? []).map(str).filter(Boolean);
    return `- ${q.kind}: ${str(q.prompt)}${options.length ? ` Options now: ${options.join(' | ')}` : ''}`;
  });
  return {
    head: [`Source video title: ${str(d.sourceTitle) || '(none)'}`, `Event type: ${str(d.eventType) || 'goal'}${d.eventChosen === false ? ' (the form\'s default, not chosen by the designer)' : ''}`],
    rest: [
      ...(str(d.intro) ? [`Intro players see: ${str(d.intro)}`] : []),
      'Facts the designer entered (correct answers):', ...(known.length ? known : ['- none']),
      'Questions players see together:', ...(questions.length ? questions : ['- none yet']),
    ],
  };
}

export function suggestText(d: SuggestRequest, times: number[]) {
  const pools: string[] = [];
  for (const [k, v] of Object.entries(d.pools ?? {})) {
    const pool = poolOf(v);
    if (pool.candidates.length || pool.open) pools.push(...poolLines(k, pool));
  }
  const c = contextLines(d);
  return [
    ...c.head,
    `Episode: ${Number(d.start ?? 0).toFixed(1)}s to ${Number(d.end ?? 0).toFixed(1)}s of the source; frames at ${times.map(t => `${t}s`).join(', ')}`,
    ...c.rest,
    'Wrong options:', ...(pools.length ? pools : ['- none']),
  ].join('\n');
}

export function optionsText(d: OptionsRequest) {
  const kind = str(d.kind);
  const keep = (d.keep ?? []).map(str).filter(Boolean);
  const count = Math.max(1, Math.min(3, Math.floor(Number(d.count) || 3)));
  const c = contextLines(d);
  return [
    ...c.head, ...c.rest,
    `Work on the ${kind} question. The correct answer is: ${factValue(d, kind)}`,
    `Suggest at least ${count} wrong option${count > 1 ? 's' : ''}.${keep.length ? ` The designer keeps: ${keep.join(', ')}.` : ''}`,
    'Candidates:', ...poolLines(kind, poolOf(d.pool)),
  ].join('\n');
}

// ---------- Checking answers ----------

export const fold = (s: unknown) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/–/g, '-').split(/\s+/).filter(Boolean).join(' ');

/** An option the AI wrote itself, in the correct answer's style, or null when it does not fit. */
export function openValue(kind: string, label: string, correct: string): string | null {
  if (!(label.length > 1 && label.length <= 60) || /[<>{}[\]|\n]/.test(label)) return null;
  if (kind === 'year') return /^\d{4}$/.test(label) && Number(label) >= 1860 && Number(label) <= new Date().getUTCFullYear() ? label : null;
  if (kind === 'final-score') {
    const m = label.match(/^(\d{1,2})\s*[-–]\s*(\d{1,2})$/);
    return m ? `${m[1]}${correct.includes('–') ? '–' : '-'}${m[2]}` : null;
  }
  if (kind === 'minute') {
    const m = label.match(/^(\d{1,3})(\+\d{1,2})?'?$/);
    return m && Number(m[1]) > 0 && Number(m[1]) <= 130 ? label : null;
  }
  if (kind === 'teams') return /\s(v|vs\.?|–|-)\s/.test(label) ? label : null;
  return label;
}

export interface AiOption { label: string; why: string; inPool: boolean }

function cleanOptions(items: unknown, kind: string, pool: Pool, correct: string, taken: string[], limit: number): AiOption[] {
  const byLabel = new Map(pool.candidates.map(c => [fold(c.label), c.label]));
  const seen = new Set([fold(correct), ...taken.map(fold)]);
  const out: AiOption[] = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const item = (typeof raw === 'string' ? { label: raw } : raw ?? {}) as { label?: unknown; why?: unknown; reason?: unknown };
    const key = fold(str(item.label));
    if (!key || seen.has(key)) continue;
    let label: string | null;
    let inPool = false;
    if (byLabel.has(key)) { label = byLabel.get(key)!; inPool = true; }
    else if (pool.open) {
      label = openValue(kind, str(item.label).split(/\s+/).join(' '), correct);
      if (!label || seen.has(fold(label))) continue;
    } else continue;
    seen.add(fold(label));
    out.push({ label, why: str(item.why ?? item.reason).slice(0, 200), inPool });
    if (out.length >= limit) break;
  }
  return out;
}

export function sanitizeSuggest(raw: Record<string, unknown>, d: SuggestRequest) {
  const pools = Object.fromEntries(Object.entries(d.pools ?? {}).map(([k, v]) => [k, poolOf(v)]));
  const facts = (Array.isArray(raw.facts) ? raw.facts : []).flatMap((f: Record<string, unknown>) => {
    const value = str(f?.value);
    return FACT_KINDS.includes(String(f?.kind)) && value
      ? [{ kind: f.kind, value: value.slice(0, 120), confidence: ['low', 'medium', 'high'].includes(String(f.confidence)) ? f.confidence : 'low', evidence: str(f.evidence).slice(0, 300) }]
      : [];
  });
  const picks: { kind: string; options: AiOption[]; labels: string[] }[] = [];
  for (const p of Array.isArray(raw.picks) ? raw.picks as Record<string, unknown>[] : []) {
    const kind = String(p?.kind);
    if (!pools[kind] || picks.some(x => x.kind === kind)) continue;
    const items = 'options' in p ? p.options : (Array.isArray(p.labels) ? p.labels : []).map(l => ({ label: l, why: p.reason }));
    const options = cleanOptions(items, kind, pools[kind]!, factValue(d, kind), [], 3);
    if (options.length) picks.push({ kind, options, labels: options.map(o => o.label) });
  }
  const asked = new Set((d.questions ?? []).map(q => q.kind));
  const prompts = (Array.isArray(raw.prompts) ? raw.prompts as Record<string, unknown>[] : [])
    .filter(p => asked.has(String(p?.kind)) && str(p.prompt)).map(p => ({ kind: p.kind, prompt: str(p.prompt).slice(0, 80) }));
  const event = EVENT_TYPES.includes(String(raw.eventType)) ? { eventType: String(raw.eventType) } : {};
  return { ...event, facts, intro: str(raw.intro).slice(0, 160), reveal: str(raw.reveal).slice(0, 300), prompts, picks, notes: str(raw.notes).slice(0, 400) };
}

export function sanitizeOptions(raw: Record<string, unknown>, d: OptionsRequest) {
  const kind = str(d.kind);
  const correct = factValue(d, kind);
  const options = cleanOptions(raw.options, kind, poolOf(d.pool), correct, (d.keep ?? []).map(str), MAX_OPTIONS);
  const current = (d.questions ?? []).find(q => q.kind === kind)?.options ?? [];
  const wrong = new Map(current.map(str).filter(o => fold(o) !== fold(correct)).map(o => [fold(o), o]));
  const concerns: { label: string; why: string }[] = [];
  for (const c of Array.isArray(raw.concerns) ? raw.concerns as Record<string, unknown>[] : []) {
    const key = fold(c?.label);
    if (wrong.has(key) && !concerns.some(x => fold(x.label) === key)) concerns.push({ label: wrong.get(key)!, why: str(c.why).slice(0, 200) });
  }
  return { kind, options, concerns };
}

// ---------- Gemini ----------

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

async function ask(env: Env, system: string, parts: Part[], schema: unknown, fetcher: typeof fetch = fetch): Promise<{ raw: Record<string, unknown>; model: string }> {
  if (!env.GEMINI_API_KEY) throw new AiError(503, NO_KEY);
  const model = env.GEMINI_MODEL || DEFAULT_MODEL;
  let r: Response;
  try {
    r = await fetcher(GEMINI_URL(model), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens: 8192 },
      }),
    });
  } catch {
    throw new AiError(502, 'Could not reach the Gemini API. Try again.');
  }
  const body = await r.json().catch(() => ({})) as {
    error?: { message?: string }; promptFeedback?: { blockReason?: string }; modelVersion?: string;
    candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  const message = String(body.error?.message ?? '').slice(0, 200);
  if ([400, 401, 403].includes(r.status) && (/API.?KEY/i.test(message) || r.status !== 400)) throw new AiError(503, 'Gemini refused the API key. Check the GEMINI_API_KEY secret on the Worker.');
  if (r.status === 404) throw new AiError(503, `Gemini has no model "${model}" for this key. Set the GEMINI_MODEL secret, or remove it for the default.`);
  if (r.status === 429) throw new AiError(502, 'Gemini is rate limiting this key, or its quota is used up. Try again in a minute.');
  if (r.status !== 200) throw new AiError(502, `The Gemini API returned an error (${r.status})${message ? `: ${message}` : ''}. Try again.`);
  if (body.promptFeedback?.blockReason) throw new AiError(502, 'Gemini declined this request. Fill the facts in yourself.');
  const candidate = body.candidates?.[0] ?? {};
  const reason = candidate.finishReason ?? 'STOP';
  if (reason === 'MAX_TOKENS') throw new AiError(502, 'The suggestion was cut off. Try again.');
  if (reason !== 'STOP' && reason !== 'FINISH_REASON_UNSPECIFIED') throw new AiError(502, 'Gemini declined this request. Fill the facts in yourself.');
  const text = (candidate.content?.parts ?? []).filter(p => !p.thought).map(p => p.text ?? '').join('');
  try {
    return { raw: JSON.parse(text), model: body.modelVersion || model };
  } catch {
    throw new AiError(502, 'The suggestion could not be read. Try again.');
  }
}

const JPEG = /^\/9j\//; // base64 of FF D8 FF

export async function suggest(env: Env, d: SuggestRequest, fetcher?: typeof fetch) {
  const frames = Array.isArray(d.frames) ? d.frames : [];
  if (frames.length < 1 || frames.length > 8) throw new HttpError(400, 'Send 1–8 frames');
  const times: number[] = [];
  const parts: Part[] = [];
  for (const f of frames) {
    const t = Math.round(Number(f?.t) * 100) / 100;
    const data = String(f?.data ?? '');
    if (!Number.isFinite(t) || !JPEG.test(data) || data.length > 2.8 * 1024 * 1024) throw new HttpError(400, 'Frames must be JPEG images under 2 MB');
    times.push(t);
    parts.push({ inlineData: { mimeType: 'image/jpeg', data } });
  }
  parts.push({ text: suggestText(d, times) });
  const { raw, model } = await ask(env, SUGGEST_SYSTEM, parts, SUGGEST_SCHEMA, fetcher);
  return { ...sanitizeSuggest(raw, d), model, frames: times };
}

export async function suggestOptions(env: Env, d: OptionsRequest, fetcher?: typeof fetch) {
  if (!FACT_KINDS.includes(str(d.kind))) throw new HttpError(400, 'Unknown question kind');
  if (!factValue(d, str(d.kind))) throw new HttpError(400, 'Fill in the fact for this question first');
  const { raw, model } = await ask(env, OPTIONS_SYSTEM, [{ text: optionsText(d) }], OPTIONS_SCHEMA, fetcher);
  return { ...sanitizeOptions(raw, d), model };
}
