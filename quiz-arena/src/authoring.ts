// Turns what a question designer enters in Clip Studio into pack format 1.
// Facts come first; questions are built from facts by event-type templates and
// stay editable. Rule-based suggestions here cover years, winners and scores; players
// and teams come from the distractor engine (distractors.ts).

import {
  PACK_FORMAT, PACK_FORMAT_VERSION, OPTIONS_PER_QUESTION,
  type Difficulty, type Episode, type EventType, type Fact, type FactKind, type Option, type Pack, type Question,
} from './pack.js';

export interface Template {
  kind: FactKind;
  prompt: string;
  difficulty: Difficulty;
  optional?: boolean;
}

/** Default sub-questions per event type, in the order players see them. */
export const TEMPLATES: Record<EventType, Template[]> = {
  goal: [
    { kind: 'scorer', prompt: 'Who scored?', difficulty: 3 },
    { kind: 'teams', prompt: 'Which teams played?', difficulty: 2 },
    { kind: 'year', prompt: 'Which year?', difficulty: 2 },
    { kind: 'winner', prompt: 'Who won the match?', difficulty: 1 },
    { kind: 'assister', prompt: 'Who made the assist?', difficulty: 4, optional: true },
    { kind: 'final-score', prompt: 'What was the final score?', difficulty: 3, optional: true },
    { kind: 'competition', prompt: 'Which competition?', difficulty: 2, optional: true },
  ],
  save: [
    { kind: 'goalkeeper', prompt: 'Who is the goalkeeper?', difficulty: 2 },
    { kind: 'teams', prompt: 'Which teams played?', difficulty: 2 },
    { kind: 'year', prompt: 'Which year?', difficulty: 2 },
    { kind: 'shooter', prompt: 'Who took the shot?', difficulty: 3, optional: true },
    { kind: 'winner', prompt: 'Who won the match?', difficulty: 2, optional: true },
  ],
  penalty: [
    { kind: 'shooter', prompt: 'Who took the penalty?', difficulty: 2 },
    { kind: 'teams', prompt: 'Which teams played?', difficulty: 2 },
    { kind: 'year', prompt: 'Which year?', difficulty: 2 },
    { kind: 'competition', prompt: 'Which competition?', difficulty: 2, optional: true },
    { kind: 'goalkeeper', prompt: 'Who was in goal?', difficulty: 3, optional: true },
  ],
  miss: [
    { kind: 'player', prompt: 'Who missed?', difficulty: 3 },
    { kind: 'teams', prompt: 'Which teams played?', difficulty: 2 },
    { kind: 'year', prompt: 'Which year?', difficulty: 2 },
    { kind: 'winner', prompt: 'Who won the match?', difficulty: 2, optional: true },
  ],
  card: [
    { kind: 'player', prompt: 'Who was sent off?', difficulty: 3 },
    { kind: 'teams', prompt: 'Which teams played?', difficulty: 2 },
    { kind: 'year', prompt: 'Which year?', difficulty: 2 },
    { kind: 'final-score', prompt: 'What was the final score?', difficulty: 3, optional: true },
  ],
  skill: [
    { kind: 'player', prompt: 'Who is the player?', difficulty: 3 },
    { kind: 'teams', prompt: 'Which teams played?', difficulty: 2 },
    { kind: 'year', prompt: 'Which year?', difficulty: 2, optional: true },
  ],
};

/** Questions a designer can add by hand for facts outside the event's template. */
const EXTRA_QUESTIONS: Partial<Record<FactKind, { prompt: string; difficulty: Difficulty }>> = {
  'home-team': { prompt: 'Which team played at home?', difficulty: 2 },
  'away-team': { prompt: 'Which team played away?', difficulty: 2 },
  winner: { prompt: 'Who won the match?', difficulty: 2 },
  'final-score': { prompt: 'What was the final score?', difficulty: 3 },
  date: { prompt: 'On which date was it?', difficulty: 5 },
  year: { prompt: 'Which year?', difficulty: 2 },
  competition: { prompt: 'Which competition?', difficulty: 2 },
  stage: { prompt: 'Which stage of the competition?', difficulty: 3 },
  minute: { prompt: 'In which minute?', difficulty: 4 },
  venue: { prompt: 'Where was it played?', difficulty: 4 },
};

/** Facts that can still become a question: one question per fact. */
export function newQuestionKinds(draft: EpisodeDraft): FactKind[] {
  const kinds = [...factKindsFor(draft.eventType), ...draft.facts.map(f => f.kind)];
  return [...new Set(kinds)].filter(k => !draft.questions.some(q => q.kind === k));
}

/** A clip needs a required question: when none is, the easiest of these new ones becomes it. */
function requireEasiest(questions: QuestionDraft[], added: QuestionDraft[]): void {
  if (!added.length || questions.some(q => !q.optional)) return;
  added.reduce((a, b) => (b.difficulty < a.difficulty ? b : a)).optional = false;
}

/**
 * Adds one question at the end, and its fact when the draft has none yet. It is required when the
 * event's template says so, or when no other question is.
 */
export function addQuestion(draft: EpisodeDraft, kind: FactKind): EpisodeDraft {
  if (draft.questions.some(q => q.kind === kind)) return draft;
  const template = TEMPLATES[draft.eventType].find(x => x.kind === kind);
  const t = template ?? EXTRA_QUESTIONS[kind];
  const facts = draft.facts.some(f => f.kind === kind) ? draft.facts : [...draft.facts, { kind, value: '', source: '', verified: false }];
  const next = { ...draft, facts };
  const question: QuestionDraft = { kind, prompt: t?.prompt ?? `${FACT_LABELS[kind]}?`, difficulty: t?.difficulty ?? 3, optional: !template || !!template.optional, wrong: [] };
  requireEasiest([...draft.questions, question], [question]);
  return { ...next, questions: [...draft.questions, fillSuggestions(next, question)], removed: draft.removed?.filter(k => k !== kind) };
}

/** Takes one question out. Its fact stays in the form. */
export function removeQuestion(draft: EpisodeDraft, kind: FactKind): EpisodeDraft {
  return { ...draft, questions: draft.questions.filter(q => q.kind !== kind), removed: [...new Set([...draft.removed ?? [], kind])] };
}

/** Puts a removed question back where it was, unless it was added again meanwhile. */
export function restoreQuestion(draft: EpisodeDraft, question: QuestionDraft, at: number): EpisodeDraft {
  if (draft.questions.some(q => q.kind === question.kind)) return draft;
  return { ...draft, questions: [...draft.questions.slice(0, at), question, ...draft.questions.slice(at)], removed: draft.removed?.filter(k => k !== question.kind) };
}

/** Removed questions that building from facts would otherwise add. */
export function skippedKinds(draft: EpisodeDraft): FactKind[] {
  return TEMPLATES[draft.eventType].map(t => t.kind).filter(k => isRemoved(draft, k) && factValue(draft, k));
}

const isRemoved = (draft: EpisodeDraft, kind: FactKind) => !!draft.removed?.includes(kind) && !draft.questions.some(q => q.kind === kind);

/** A stretch of the source video, in seconds. */
export interface SourceRange { start: number; end: number }
/** Without a chosen range, the answer video is the clip with this much before and after it. */
export const ANSWER_PADDING = 2;
/** The longest clip Clip Studio renders. */
export const MAX_ANSWER_SECONDS = 60;

/** A chosen answer video: a part of the source, or of the video file named here. */
export interface AnswerPart extends SourceRange { file?: string }

/** The padding this clip gets: less than usual when the answer would pass the longest render. */
export function answerPadding(clip: SourceRange): number {
  const room = Math.floor((MAX_ANSWER_SECONDS - 0.1 - (clip.end - clip.start)) * 50) / 100;
  return Math.max(0, Math.min(ANSWER_PADDING, room));
}

/** The part of the source shown at the reveal: the chosen range, else the clip with its padding. */
export function answerRange(clip: SourceRange, chosen: AnswerPart | null | undefined, duration: number): AnswerPart {
  const pad = answerPadding(clip);
  return chosen ?? { start: Math.max(0, clip.start - pad), end: Math.min(duration, clip.end + pad) };
}

/** Why this range cannot be the answer video, or null. An emptied field is not a number. */
export function answerProblem({ start, end }: SourceRange, duration: number): string | null {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'The answer video has no start or end. Set the start and end in the Answer video box.';
  if (start < 0 || end > duration + 0.001) return `The answer video runs outside the video it is cut from. Keep its start and end between 0 and ${(Math.floor(duration * 100) / 100).toFixed(2)} s.`;
  if (end <= start) return 'The answer video ends before it starts. Set a later end, or an earlier start.';
  if (end - start > MAX_ANSWER_SECONDS + 0.001) return `The answer video is longer than ${MAX_ANSWER_SECONDS} seconds. Bring its start and end closer together.`;
  return null;
}

/**
 * Makes a wrong option the correct answer. The answer is the question's fact, so the fact takes
 * the option's text and must be checked again; the old answer becomes a wrong option.
 */
export function makeCorrect(draft: EpisodeDraft, question: number, option: number): EpisodeDraft {
  const q = draft.questions[question], label = q?.wrong[option]?.label.trim();
  if (!q || !label) return draft;
  const old = factValue(draft, q.kind);
  const wrong = q.wrong.map((o, i): OptionDraft => (i === option ? { label: old, source: 'designer' } : o));
  const fact = { kind: q.kind, value: label, source: '', verified: false };
  return {
    ...draft,
    facts: draft.facts.some(f => f.kind === q.kind) ? draft.facts.map(f => (f.kind === q.kind ? fact : f)) : [...draft.facts, fact],
    questions: draft.questions.map((x, i) => (i === question ? { ...q, wrong } : x)),
  };
}

export const FACT_LABELS: Record<FactKind, string> = {
  scorer: 'Scorer', assister: 'Assist', goalkeeper: 'Goalkeeper', shooter: 'Shot taken by', player: 'Player',
  'home-team': 'Home team', 'away-team': 'Away team', teams: 'Teams (A v B)', winner: 'Winner',
  'final-score': 'Final score', date: 'Date', year: 'Year', competition: 'Competition', stage: 'Stage',
  minute: 'Minute', venue: 'Venue',
};

/** Facts the form offers for an event type: its template kinds first, then useful extras. */
export function factKindsFor(eventType: EventType): FactKind[] {
  const kinds = TEMPLATES[eventType].map(t => t.kind);
  for (const extra of ['competition', 'stage', 'final-score', 'winner', 'minute', 'venue'] as FactKind[]) {
    if (!kinds.includes(extra)) kinds.push(extra);
  }
  return kinds;
}

export function slug(value: string): string {
  const s = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
  return s || 'item';
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = slug(base);
  for (let n = 2; taken.has(id); n++) id = `${slug(base).slice(0, 60)}-${n}`;
  taken.add(id);
  return id;
}

export interface OptionDraft {
  label: string;
  source: Option['source'];
  locked?: boolean;
  rules?: string[];
  /** Why the AI helper thinks players would believe this option; shown on the badge, not saved in the pack. */
  why?: string;
}

export interface QuestionDraft {
  kind: FactKind;
  prompt: string;
  difficulty: Difficulty;
  optional: boolean;
  /** The three wrong options; the correct one always comes from the fact. */
  wrong: OptionDraft[];
}

export type Confidence = 'low' | 'medium' | 'high';
/** Why the AI helper filled in a fact; gone once the designer edits it, and never saved in the pack. */
export interface AiNote { confidence: Confidence; evidence: string }
export interface AiFact extends AiNote { kind: FactKind; value: string }

export interface EpisodeDraft {
  id: string;
  eventType: EventType;
  intro: string;
  /** The AI helper wrote the intro and nobody edited it. */
  introAi?: boolean;
  reveal: string;
  /** The reveal line is built from the facts and follows them; false once the designer writes it. */
  revealAuto?: boolean;
  facts: { kind: FactKind; value: string; source: string; verified: boolean; ai?: AiNote }[];
  questions: QuestionDraft[];
  /** Questions the designer removed: building from facts leaves them out until New question adds them again. */
  removed?: FactKind[];
}

export function emptyDraft(eventType: EventType = 'goal', id = ''): EpisodeDraft {
  return { id, eventType, intro: '', reveal: '', facts: factKindsFor(eventType).slice(0, TEMPLATES[eventType].length).map(kind => ({ kind, value: '', source: '', verified: false })), questions: [] };
}

/** Nobody, designer or AI, has filled in a fact or written a question yet. */
export const isUntouched = (draft: EpisodeDraft) => !draft.questions.length && !draft.facts.some(f => f.value.trim() || f.source.trim());

const TWO_TEAMS = /\S\s+(?:v|vs\.?|–|-)\s+\S/i;
const SURENESS: Confidence[] = ['low', 'medium', 'high'];

/** The AI's facts in the form's terms: a home and an away team also make the "A v B" fact. */
function formFacts(facts: AiFact[]): AiFact[] {
  const usable = facts.filter(f => f.value.trim() && (f.kind !== 'year' || /^\d{4}$/.test(f.value.trim())) && (f.kind !== 'teams' || TWO_TEAMS.test(f.value)));
  const home = usable.find(f => f.kind === 'home-team'), away = usable.find(f => f.kind === 'away-team');
  if (!home || !away || usable.some(f => f.kind === 'teams')) return usable;
  const confidence = SURENESS[Math.min(SURENESS.indexOf(home.confidence), SURENESS.indexOf(away.confidence))] ?? 'low';
  return [...usable, { kind: 'teams', value: `${home.value.trim()} v ${away.value.trim()}`, confidence, evidence: [home.evidence, away.evidence].filter(Boolean).join(' ') }];
}

/**
 * Puts the AI's facts into the form, always unverified. Only empty facts are filled, and ones the
 * AI filled before that nobody edited or verified. With `fresh` (nothing was written when the AI
 * was asked) it also adds facts the form does not show yet, and follows the AI's event type unless
 * the designer chose one. `only` limits it to these facts.
 */
export function applyAiFacts(draft: EpisodeDraft, ai: { eventType?: EventType; facts: AiFact[] }, { fresh = false, eventChosen = true, only }: { fresh?: boolean; eventChosen?: boolean; only?: FactKind[] } = {}): EpisodeDraft {
  const eventType = fresh && !eventChosen && ai.eventType ? ai.eventType : draft.eventType;
  let rows = draft.facts;
  if (eventType !== draft.eventType) {
    const empty = emptyDraft(eventType).facts;
    rows = [...empty.map(f => rows.find(r => r.kind === f.kind) ?? f), ...rows.filter(r => (r.value.trim() || r.source.trim()) && !empty.some(f => f.kind === r.kind))];
  }
  const facts = rows.map(f => ({ ...f }));
  for (const f of formFacts(ai.facts)) {
    if (only && !only.includes(f.kind)) continue;
    let row = facts.find(r => r.kind === f.kind);
    if (!row) {
      if (!fresh || !factKindsFor(eventType).includes(f.kind)) continue;
      row = { kind: f.kind, value: '', source: '', verified: false };
      facts.push(row);
    }
    if (row.value.trim() && (!row.ai || row.verified)) continue;
    Object.assign(row, { value: f.value.trim(), verified: false, ai: { confidence: f.confidence, evidence: f.evidence } });
  }
  return { ...draft, eventType, facts };
}

const factValue = (draft: EpisodeDraft, kind: FactKind) => draft.facts.find(f => f.kind === kind)?.value.trim() ?? '';

/**
 * Adds a question for every template whose fact is filled in and that has no question yet,
 * except the ones the designer removed.
 * Existing questions keep the designer's edits. Missing wrong options are suggested where
 * a rule can do it without an entity database. At least one question ends up required if any were added.
 */
export function generateQuestions(draft: EpisodeDraft): EpisodeDraft {
  const questions = [...draft.questions], added: QuestionDraft[] = [];
  for (const t of TEMPLATES[draft.eventType]) {
    if (!factValue(draft, t.kind) || isRemoved(draft, t.kind) || questions.some(q => q.kind === t.kind)) continue;
    added.push({ kind: t.kind, prompt: t.prompt, difficulty: t.difficulty, optional: !!t.optional, wrong: [] });
  }
  questions.push(...added);
  requireEasiest(questions, added);
  const order = TEMPLATES[draft.eventType].map(t => t.kind);
  questions.sort((a, b) => rank(order, a.kind) - rank(order, b.kind));
  return { ...draft, questions: questions.map(q => fillSuggestions(draft, q)) };
}

const rank = (order: FactKind[], kind: FactKind) => (order.includes(kind) ? order.indexOf(kind) : order.length);

/** Tops a question up to three wrong options with rule-based suggestions; never replaces what is there. */
export function fillSuggestions(draft: EpisodeDraft, q: QuestionDraft): QuestionDraft {
  const correct = factValue(draft, q.kind);
  const wrong = q.wrong.filter(o => o.label.trim());
  const have = new Set([correct, ...wrong.map(o => o.label.trim())].map(s => s.toLowerCase()));
  for (const suggestion of suggest(draft, q.kind)) {
    if (wrong.length >= OPTIONS_PER_QUESTION - 1) break;
    if (have.has(suggestion.label.toLowerCase())) continue;
    have.add(suggestion.label.toLowerCase());
    wrong.push(suggestion);
  }
  return { ...q, wrong };
}

const TOURNAMENT = /world cup|euro|european championship|copa am[eé]rica|africa cup|asian cup|olympic/i;

/** Rule-based wrong options. Rule ids match the distractor catalog in the game plan. */
export function suggest(draft: EpisodeDraft, kind: FactKind): OptionDraft[] {
  const value = factValue(draft, kind);
  const studio = (label: string, rule: string): OptionDraft => ({ label, source: 'studio', rules: [rule] });
  if (kind === 'year' && /^\d{4}$/.test(value)) {
    const year = Number(value);
    const cycle = TOURNAMENT.test(factValue(draft, 'competition'));
    const steps = cycle ? [-4, 4, -8, 8] : [-1, 1, -2, 2, -3, 3];
    return steps.map(s => year + s).filter(y => y <= new Date().getFullYear()).map(y => studio(String(y), cycle ? 'tournament-cycle' : 'same-era'));
  }
  if (kind === 'winner') {
    const teams = factValue(draft, 'teams').split(/\s+(?:v|vs\.?|–|-)\s+/i).map(s => s.trim()).filter(Boolean);
    if (teams.length === 2) {
      const other = teams.find(t => t.toLowerCase() !== value.toLowerCase());
      const out = other ? [studio(other, 'match-teams')] : [];
      return [...out, studio('Draw', 'match-teams'), ...teams.map(t => studio(`${t}, on penalties`, 'match-teams'))];
    }
  }
  if (kind === 'final-score') {
    const m = value.match(/^(\d+)\s*[–-]\s*(\d+)$/);
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      const sep = value.includes('–') ? '–' : '-';
      const near: [number, number][] = [[b, a], [a + 1, b], [a, b + 1], [Math.max(a - 1, 0), b], [a + 1, b + 1]];
      return near.filter(([x, y]) => x !== a || y !== b).map(([x, y]) => studio(`${x}${sep}${y}`, 'near-score'));
    }
  }
  return [];
}

/**
 * What a fact lacks: a value that a question asks for, which blocks saving, or the designer's
 * confirmation, which does not. The pack records whether each fact was confirmed.
 */
export function factNeed(draft: EpisodeDraft, kind: FactKind): 'value' | 'confirm' | null {
  const fact = draft.facts.find(f => f.kind === kind);
  if (!fact?.value.trim()) return draft.questions.some(q => q.kind === kind) ? 'value' : null;
  return fact.verified ? null : 'confirm';
}

/** The reveal line the facts make, such as "Dennis Bergkamp, 90'. Netherlands v Argentina, 2-1. FIFA World Cup, 1998." */
export function revealFromFacts(draft: EpisodeDraft): string {
  const v = (kind: FactKind) => factValue(draft, kind);
  const list = (...parts: string[]) => parts.filter(Boolean).join(', ');
  const keeper = v('goalkeeper'), shooter = v('shooter');
  const who: Record<EventType, string> = {
    goal: list(v('scorer'), v('assister') && `assisted by ${v('assister')}`),
    save: keeper ? `Save by ${keeper}${shooter ? ` from ${shooter}` : ''}` : shooter && `Shot by ${shooter}`,
    penalty: shooter ? `Penalty by ${shooter}${keeper ? ` against ${keeper}` : ''}` : keeper && `${keeper} in goal`,
    miss: v('player') && `Missed by ${v('player')}`,
    card: v('player') && `${v('player')} sent off`,
    skill: v('player'),
  };
  const minute = v('minute').replace(/['’]$/, '');
  const teams = v('teams') || [v('home-team'), v('away-team')].filter(Boolean).join(' v ');
  const winner = v('winner');
  const competition = v('competition');
  // "1998 FIFA World Cup" already says the year.
  const when = v('date') || (competition.includes(v('year')) ? '' : v('year'));
  const sentences = [
    list(who[draft.eventType], minute && (/^\d+(\+\d+)?$/.test(minute) ? `${minute}'` : minute)),
    list(teams, v('final-score'), winner && (/^(a )?draw$/i.test(winner) ? 'a draw' : `won by ${winner}`)),
    list(competition, v('stage'), v('venue'), when),
  ].filter(Boolean);
  return sentences.length ? `${sentences.join('. ')}.`.slice(0, 300) : '';
}

/** Whether the reveal line follows the facts: until the designer writes one. */
export const revealFollows = (draft: EpisodeDraft) => draft.revealAuto ?? !draft.reveal.trim();

/** Brings a reveal line that follows the facts up to date. Returns whether it changed. */
export function syncReveal(draft: EpisodeDraft): boolean {
  if (!revealFollows(draft)) return false;
  const line = revealFromFacts(draft);
  if (line === draft.reveal && (draft.revealAuto || !line)) return false;
  Object.assign(draft, { reveal: line, revealAuto: true });
  return true;
}

/** Where a problem is fixed, so the editor can go there. question: the index of its question; option: of its wrong option. */
export type ProblemPlace = 'id' | 'reveal' | 'new-question' | 'optional' | 'prompt' | 'correct' | 'wrong' | 'answer' | 'mask' | 'trim' | 'pack-title';
export interface Problem {
  /** What is wrong and what to do about it, with the names the form uses. */
  text: string;
  at: ProblemPlace; question?: number; option?: number; mask?: number;
}
export const NO_QUESTIONS = 'The clip has no questions yet. Under Quiz questions, fill in the facts and press "Build questions from facts", or press "New question".';

/** What a designer must fix before saving, each with how and where to fix it. */
export function draftProblems(draft: EpisodeDraft): Problem[] {
  const problems: Problem[] = [];
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(draft.id)) problems.push({ at: 'id', text: `${draft.id ? `The clip id "${draft.id}" cannot be used` : 'The clip has no id'}. Under "Clip details and facts", type one with lowercase letters, digits and hyphens, such as "final-goal-1".` });
  if (!draft.questions.length) problems.push({ at: 'new-question', text: NO_QUESTIONS });
  else if (draft.questions.every(q => q.optional)) {
    const easiest = draft.questions.reduce((a, b, i) => (b.difficulty < draft.questions[a]!.difficulty ? i : a), 0);
    problems.push({ at: 'optional', question: easiest, text: 'Every question is optional, and players need at least one they must answer. Open a question and untick "Optional", next to Difficulty.' });
  }
  draft.questions.forEach((q, question) => {
    const prompt = q.prompt.trim(), name = prompt ? `"${prompt}"` : `Question ${question + 1} (${FACT_LABELS[q.kind]})`;
    if (!prompt) problems.push({ at: 'prompt', question, text: `${name} has no text. Type it in the Question field.` });
    const correct = factValue(draft, q.kind);
    if (!correct) problems.push({ at: 'correct', question, text: `${name} has no correct answer. Type it in the first line under Answers, or remove the question.` });
    const options = q.wrong.map((o, option) => ({ option, label: o.label.trim() })).filter(o => o.label);
    const missing = OPTIONS_PER_QUESTION - 1 - options.length;
    if (missing > 0) {
      const empty = q.wrong.findIndex(o => !o.label.trim());
      problems.push({ at: 'wrong', question, option: empty < 0 ? q.wrong.length : empty, text: `${name} needs ${missing} more wrong option${missing === 1 ? '' : 's'}. Type ${missing === 1 ? 'it' : 'them'} under Answers, or press "Suggest missing options".` });
    } else if (missing < 0) problems.push({ at: 'wrong', question, option: options.at(-1)!.option, text: `${name} has ${-missing} wrong option${missing === -1 ? '' : 's'} too many. Clear ${missing === -1 ? 'one' : 'them'} under Answers.` });
    const seen = new Set(correct ? [correct.toLowerCase()] : []);
    for (const { option, label } of options) {
      if (seen.has(label.toLowerCase())) { problems.push({ at: 'wrong', question, option, text: `${name} has the answer "${label}" twice. Change or clear one of the two under Answers.` }); break; }
      seen.add(label.toLowerCase());
    }
  });
  if (!draft.reveal.trim()) problems.push({ at: 'reveal', text: 'The reveal line, which players see after locking, is empty. Type it under "Clip details and facts", or fill in the facts and it can be built from them.' });
  return problems;
}

/** Builds the pack episode. Media paths follow the names the service writes. Every filled fact goes in, confirmed or not. */
export function toEpisode(draft: EpisodeDraft): Episode {
  const facts: Fact[] = draft.facts
    .filter(f => f.value.trim())
    .map(f => ({
      id: f.kind, kind: f.kind,
      value: f.kind === 'year' && /^\d{4}$/.test(f.value.trim()) ? Number(f.value.trim()) : f.value.trim(),
      ...(f.source.trim() ? { source: f.source.trim() } : {}),
      verified: f.verified,
    }));
  const questionIds = new Set<string>();
  const questions: Question[] = draft.questions.map(q => {
    const optionIds = new Set<string>();
    const correct: Option = { id: uniqueId(factValue(draft, q.kind), optionIds), label: factValue(draft, q.kind), correct: true, source: 'designer', locked: true };
    const wrong: Option[] = q.wrong.filter(o => o.label.trim()).map(o => ({
      id: uniqueId(o.label, optionIds), label: o.label.trim(), correct: false, source: o.source,
      ...(o.locked ? { locked: true } : {}), ...(o.rules?.length ? { rules: o.rules } : {}),
    }));
    return {
      id: uniqueId(q.kind, questionIds), prompt: q.prompt.trim(), kind: q.kind,
      ...(facts.some(f => f.id === q.kind) ? { factId: q.kind } : {}),
      difficulty: q.difficulty, ...(q.optional ? { optional: true } : {}), options: [correct, ...wrong],
    };
  });
  return {
    id: draft.id, eventType: draft.eventType,
    ...(draft.intro.trim() ? { intro: draft.intro.trim() } : {}),
    media: { redacted: `media/${draft.id}-redacted.mp4`, original: `media/${draft.id}-original.mp4` },
    facts, reveal: draft.reveal.trim(), questions,
  };
}

/** The reverse of toEpisode, to edit a saved episode. */
export function fromEpisode(ep: Episode): EpisodeDraft {
  const facts = ep.facts.map(f => ({ kind: f.kind, value: String(f.value), source: f.source ?? '', verified: f.verified }));
  for (const kind of factKindsFor(ep.eventType).slice(0, TEMPLATES[ep.eventType].length)) {
    if (!facts.some(f => f.kind === kind)) facts.push({ kind, value: '', source: '', verified: false });
  }
  // A pack does not say which questions were removed; a template fact without one was left out on purpose.
  const removed = TEMPLATES[ep.eventType].map(t => t.kind).filter(k => ep.facts.some(f => f.kind === k) && !ep.questions.some(q => q.kind === k));
  return {
    ...(removed.length ? { removed } : {}),
    id: ep.id, eventType: ep.eventType, intro: ep.intro ?? '', reveal: ep.reveal, facts,
    questions: ep.questions.map(q => ({
      kind: q.kind, prompt: q.prompt, difficulty: q.difficulty, optional: !!q.optional,
      wrong: q.options.filter(o => !o.correct).map(o => ({ label: o.label, source: o.source, locked: o.locked, rules: o.rules })),
    })),
  };
}

export function emptyPack(id: string, title: string): Pack {
  return { format: PACK_FORMAT, formatVersion: PACK_FORMAT_VERSION, id, title, episodes: [] };
}

/** Replaces the episode with the same id, or appends it. */
export function upsertEpisode(pack: Pack, episode: Episode): Pack {
  const episodes = pack.episodes.some(e => e.id === episode.id)
    ? pack.episodes.map(e => (e.id === episode.id ? episode : e))
    : [...pack.episodes, episode];
  return { ...pack, episodes };
}

const PERSON_KINDS: FactKind[] = ['scorer', 'assister', 'goalkeeper', 'shooter', 'player'];
const foldText = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const mentions = (text: string, answer: string) => {
  const a = foldText(answer);
  return a.length >= 3 && ` ${foldText(text)} `.includes(` ${a} `);
};

/** Whether a text names any of these facts, a team of the match, or a person by surname. */
export function givesAway(text: string, facts: { kind: FactKind; value: string }[]): boolean {
  return facts.some(({ kind, value }) => {
    const v = value.trim();
    if (!v) return false;
    const parts = kind === 'teams' ? [v, ...v.split(/\s+(?:v|vs\.?|–|-)\s+/i)] : [v];
    const surname = PERSON_KINDS.includes(kind) ? v.split(/\s+/).at(-1)! : '';
    if (surname.length >= 4) parts.push(surname);
    return parts.some(p => mentions(text, p));
  });
}

/**
 * Fills an empty intro, or one the AI wrote before, with the AI's. Players read it before they answer,
 * so one that names any fact stays a suggestion.
 */
export function applyAiIntro(draft: EpisodeDraft, ai: { intro: string; facts: AiFact[] }): EpisodeDraft {
  const intro = ai.intro.trim();
  if (!intro || (draft.intro.trim() && !draft.introAi) || givesAway(intro, [...draft.facts, ...ai.facts])) return draft;
  return { ...draft, intro, introAi: true };
}

/**
 * Warnings when one part of an episode gives away another answer. Players see every
 * sub-question at once, so a question's prompt or options, or the intro, can leak.
 * These are warnings: the designer may keep a clue on purpose.
 */
export function leakWarnings(draft: EpisodeDraft): string[] {
  const out: string[] = [];
  const name = (q: QuestionDraft) => `"${q.prompt || FACT_LABELS[q.kind]}"`;
  for (const q of draft.questions) {
    const answer = factValue(draft, q.kind);
    if (!answer) continue;
    const parts = q.kind === 'teams' ? answer.split(/\s+(?:v|vs\.?|–|-)\s+/i).map(s => s.trim()).filter(Boolean) : [answer];
    // People are often named by surname alone ("Bergkamp"), so the intro check also looks for it.
    const surname = PERSON_KINDS.includes(q.kind) ? answer.split(/\s+/).at(-1) ?? '' : '';
    if (parts.some(p => mentions(draft.intro, p)) || (surname.length >= 4 && surname !== answer && mentions(draft.intro, surname))) out.push(`The intro names the answer to ${name(q)}.`);
    for (const other of draft.questions) {
      if (other === q) continue;
      if (parts.some(p => mentions(other.prompt, p))) { out.push(`${name(other)} names the answer to ${name(q)} in its wording.`); continue; }
      const labels = [factValue(draft, other.kind), ...other.wrong.map(o => o.label)].filter(Boolean);
      if (q.kind === 'teams' && parts.length === 2) {
        if (parts.every(p => labels.some(l => mentions(l, p))) && other.kind !== 'teams') out.push(`The options of ${name(other)} list both teams, which gives away ${name(q)}.`);
      } else if (['winner', 'home-team', 'away-team'].includes(q.kind) && other.kind === 'teams') {
        // Naming the teams does not say which one won.
      } else if (labels.some(l => mentions(l, answer) && foldText(l) !== foldText(answer)) || (other.kind !== q.kind && labels.some(l => foldText(l) === foldText(answer)))) {
        out.push(`An option of ${name(other)} contains the answer to ${name(q)}.`);
      }
    }
    // A wrong option that is in every option of this question gives the shared part away.
    const all = [answer, ...q.wrong.map(o => o.label)].filter(Boolean);
    if (q.kind === 'teams' && all.length === OPTIONS_PER_QUESTION && parts.length === 2) {
      for (const p of parts) if (all.every(l => mentions(l, p))) out.push(`Every option of ${name(q)} includes ${p}, so players know it was in the match.`);
    }
  }
  return [...new Set(out)];
}

/** What studio.json knows about uploads. `saved` holds each clip's savedAt as it was uploaded; older records lack it. */
export interface UploadRecord {
  episodes: Record<string, { savedAt?: string }>;
  published?: { at?: string; episodes?: Record<string, number>; saved?: Record<string, string> };
}

/** Whether the saved version of a clip is the one online. */
export function isOnline(studio: UploadRecord | undefined, id: string): boolean {
  const savedAt = studio?.episodes[id]?.savedAt, published = studio?.published;
  if (!savedAt || published?.episodes?.[id] === undefined) return false;
  return published.saved ? published.saved[id] === savedAt : savedAt <= (published.at ?? '');
}

/** Other clips of the pack saved since the last upload: an upload sends the whole pack, so they go online too. */
export function waitingClips(studio: UploadRecord | undefined, except: string[]): string[] {
  return Object.keys(studio?.episodes ?? {}).filter(id => !except.includes(id) && studio!.episodes[id]!.savedAt && !isOnline(studio, id));
}
