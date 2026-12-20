// Question review rules, shared by the cloud's nightly review (cloud/src/review.ts) and tests:
// the calibrated difficulty from real answers, and when players' reports pull a question.
import { calibratedDifficulty } from './scoring.js';
/** "The answer is wrong" reports, from different games or room seats, that pull a question. */
export const PULL_MIN_REPORTS = 3;
/**
 * Decides for one episode. A question with at least PULL_MIN_REPORTS "wrong" reports is pulled,
 * unless that would leave the episode without a required question: then the required question
 * with the fewest "wrong" reports stays in play.
 */
export function reviewEpisode(ep, counts) {
    const zero = { answered: 0, correct: 0, wrong: 0, reports: 0 };
    const out = {};
    for (const q of ep.questions) {
        const c = counts[q.id] ?? zero;
        out[q.id] = { ...c, suggested: calibratedDifficulty(c.answered, c.correct), pulled: c.wrong >= PULL_MIN_REPORTS };
    }
    const required = ep.questions.filter(q => !q.optional);
    if (required.length && required.every(q => out[q.id].pulled)) {
        const keep = [...required].sort((a, b) => out[a.id].wrong - out[b.id].wrong)[0];
        out[keep.id].pulled = false;
    }
    return out;
}
/** The episode without its pulled questions. */
export function withoutPulled(ep, pulled) {
    return pulled?.length ? { ...ep, questions: ep.questions.filter(q => !pulled.includes(q.id)) } : ep;
}
