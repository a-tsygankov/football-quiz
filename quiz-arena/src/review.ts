// Question review rules, shared by the cloud's nightly review (cloud/src/review.ts) and tests:
// the calibrated difficulty from real answers, and when players' reports pull a question.

import type { Difficulty, Episode } from './pack.js';
import { calibratedDifficulty } from './scoring.js';

/** "The answer is wrong" reports, from different games or room seats, that pull a question. */
export const PULL_MIN_REPORTS = 3;

export interface QuestionCounts { answered: number; correct: number; wrong: number; reports: number }
export interface QuestionReview extends QuestionCounts { suggested: Difficulty | null; pulled: boolean }

/**
 * Decides for one episode. A question with at least PULL_MIN_REPORTS "wrong" reports is pulled,
 * unless that would leave the episode without a required question: then the required question
 * with the fewest "wrong" reports stays in play.
 */
export function reviewEpisode(ep: Episode, counts: Record<string, QuestionCounts>): Record<string, QuestionReview> {
  const zero: QuestionCounts = { answered: 0, correct: 0, wrong: 0, reports: 0 };
  const out: Record<string, QuestionReview> = {};
  for (const q of ep.questions) {
    const c = counts[q.id] ?? zero;
    out[q.id] = { ...c, suggested: calibratedDifficulty(c.answered, c.correct), pulled: c.wrong >= PULL_MIN_REPORTS };
  }
  const required = ep.questions.filter(q => !q.optional);
  if (required.length && required.every(q => out[q.id]!.pulled)) {
    const keep = [...required].sort((a, b) => out[a.id]!.wrong - out[b.id]!.wrong)[0]!;
    out[keep.id]!.pulled = false;
  }
  return out;
}

/** The episode without its pulled questions. */
export function withoutPulled(ep: Episode, pulled: readonly string[] | undefined): Episode {
  return pulled?.length ? { ...ep, questions: ep.questions.filter(q => !pulled.includes(q.id)) } : ep;
}
