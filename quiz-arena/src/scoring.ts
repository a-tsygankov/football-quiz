import type { Difficulty, Episode, FactKind, Question } from './pack.js';

export const BASE_POINTS: Record<Difficulty, number> = { 1: 100, 2: 200, 3: 300, 4: 500, 5: 800 };
export const DIFFICULTY_LABELS: Record<Difficulty, string> = { 1: 'Easy', 2: 'Fair', 3: 'Hard', 4: 'Expert', 5: 'Legend' };

/** Share of a question's points that each hint takes away. */
export const HINT_COST = { fiftyFifty: 0.5, era: 0.25, competition: 0.25, extraSecond: 0.4 } as const;

/** Question kinds that the era hint makes easier, so they pay its cost. */
export const ERA_KINDS: ReadonlySet<FactKind> = new Set<FactKind>([
  'year', 'date', 'teams', 'home-team', 'away-team', 'winner', 'competition', 'stage',
]);

/** Question kinds that the competition hint makes easier: the team questions. */
export const COMPETITION_KINDS: ReadonlySet<FactKind> = new Set<FactKind>(['teams', 'home-team', 'away-team', 'winner']);

/** Episode-wide hints a player used. A plain boolean still means "the era hint". */
export interface EpisodeHints { era?: boolean; competition?: boolean; extraSecond?: boolean }
export type HintsUsed = boolean | EpisodeHints | undefined;
export const hintsOf = (h: HintsUsed): EpisodeHints => (typeof h === 'boolean' ? { era: h } : h ?? {});

export const STREAK_STEP = 0.1;
export const STREAK_CAP = 0.5;

export interface Answer {
  optionId?: string;
  fiftyFifty?: boolean;
  /** Double or nothing: twice the points if right, minus the stake if wrong. */
  double?: boolean;
}

export type Answers = Record<string, Answer | undefined>;

export interface QuestionResult {
  questionId: string;
  /** null when an optional question was skipped. */
  correct: boolean | null;
  delta: number;
}

export interface EpisodeResult {
  questions: QuestionResult[];
  subtotal: number;
  perfect: boolean;
  streak: number;
  streakBonus: number;
  total: number;
}

/** The points a question is worth after hints, before double or nothing. */
/** Questions as the player sees them: scoring here needs only difficulty and kind. */
export type Scored = Pick<Question, 'difficulty' | 'kind'>;

export function stake(q: Scored, answer: Answer | undefined, hints: HintsUsed): number {
  const used = hintsOf(hints);
  let share = 1;
  if (answer?.fiftyFifty) share -= HINT_COST.fiftyFifty;
  if (used.era && ERA_KINDS.has(q.kind)) share -= HINT_COST.era;
  if (used.competition && COMPETITION_KINDS.has(q.kind)) share -= HINT_COST.competition;
  if (used.extraSecond) share -= HINT_COST.extraSecond;
  return Math.round(BASE_POINTS[q.difficulty] * Math.max(share, 0));
}

/** What a correct answer would earn right now; shown to the player as potential points. */
export function potential(q: Scored, answer: Answer | undefined, hints: HintsUsed): number {
  return stake(q, answer, hints) * (answer?.double ? 2 : 1);
}

export function scoreQuestion(q: Question, answer: Answer | undefined, hints: HintsUsed): QuestionResult {
  if (!answer?.optionId) return { questionId: q.id, correct: null, delta: 0 };
  const chosen = q.options.find(o => o.id === answer.optionId);
  const correct = chosen?.correct === true;
  const points = stake(q, answer, hints);
  const delta = correct ? points * (answer.double ? 2 : 1) : answer.double ? -points : 0;
  return { questionId: q.id, correct, delta };
}

export function missingRequired<Q extends Pick<Question, 'id' | 'optional'>>(ep: { questions: Q[] }, answers: Answers): Q[] {
  return ep.questions.filter(q => !q.optional && !answers[q.id]?.optionId);
}

export function canLock(ep: { questions: Pick<Question, 'id' | 'optional'>[] }, answers: Answers): boolean {
  return missingRequired(ep, answers).length === 0;
}

/**
 * Scores a locked episode. An episode is perfect when every answered question is right
 * and every required one was answered. Each perfect episode in a row adds 10% of the
 * episode's points, up to 50%; any other episode resets the streak.
 */
export function scoreEpisode(ep: Episode, answers: Answers, hints: HintsUsed, streakBefore: number): EpisodeResult {
  const questions = ep.questions.map(q => scoreQuestion(q, answers[q.id], hints));
  const subtotal = questions.reduce((sum, r) => sum + r.delta, 0);
  const perfect = canLock(ep, answers) && questions.every(r => r.correct !== false) && questions.some(r => r.correct);
  const streak = perfect ? streakBefore + 1 : 0;
  const rate = perfect ? Math.min(STREAK_STEP * streak, STREAK_CAP) : 0;
  const streakBonus = Math.round(Math.max(subtotal, 0) * rate);
  return { questions, subtotal, perfect, streak, streakBonus, total: subtotal + streakBonus };
}

export function maxEpisodePoints(ep: { questions: Pick<Question, 'difficulty'>[] }): number {
  return ep.questions.reduce((sum, q) => sum + BASE_POINTS[q.difficulty], 0);
}

/** Picks the two wrong options that 50/50 removes. `random` returns a number in [0, 1). */
export function fiftyFiftyRemovals(q: Question, random: () => number = Math.random): string[] {
  const wrong = q.options.filter(o => !o.correct).map(o => o.id);
  const removed: string[] = [];
  while (removed.length < 2 && wrong.length > 0) {
    const [id] = wrong.splice(Math.floor(random() * wrong.length), 1);
    if (id) removed.push(id);
  }
  return removed;
}

export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
}

/** Answers needed before real play suggests a difficulty. */
export const CALIBRATION_MIN_ANSWERS = 8;

/**
 * The difficulty that matches how often players get a question right: most players
 * right means Easy, few means Legend. Null until enough answers are in.
 */
export function calibratedDifficulty(answered: number, correct: number): Difficulty | null {
  if (answered < CALIBRATION_MIN_ANSWERS) return null;
  const rate = correct / answered;
  return rate >= 0.85 ? 1 : rate >= 0.65 ? 2 : rate >= 0.45 ? 3 : rate >= 0.25 ? 4 : 5;
}
