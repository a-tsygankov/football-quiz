// The nightly question review (a Cron Trigger, also runnable from Clip Studio's token):
// per published question it records the calibrated difficulty from real answers and pulls
// a question from online play once enough players say its answer is wrong. A pulled question
// stays in the pack; new games and rooms skip it until the author publishes a fixed version.

import { reviewEpisode, type QuestionCounts } from '../../quiz-arena/src/review.js';
import { type Env, loadEpisodes, now } from './lib.js';

export { withoutPulled } from '../../quiz-arena/src/review.js';

/** Pulled question ids by episode, for the given episode versions. */
export async function pulledQuestions(env: Env, packId: string, refs: [string, number][]): Promise<Record<string, string[]>> {
  if (!refs.length) return {};
  const stmt = env.DB.prepare('SELECT question_id FROM quiz_question_reviews WHERE pack_id = ? AND episode_id = ? AND version = ? AND pulled = 1');
  const rows = await env.DB.batch<{ question_id: string }>(refs.map(([id, v]) => stmt.bind(packId, id, v)));
  const out: Record<string, string[]> = {};
  refs.forEach(([id], i) => { const ids = rows[i]!.results.map(r => r.question_id); if (ids.length) out[id] = ids; });
  return out;
}

/** Reviews every published pack's live episode versions. */
export async function nightlyReview(env: Env) {
  const reviewedAt = now();
  const { results: packs } = await env.DB.prepare('SELECT id, episodes FROM quiz_packs').all<{ id: string; episodes: string }>();
  let questions = 0;
  let pulled = 0;
  const upsert = env.DB.prepare(`INSERT INTO quiz_question_reviews (pack_id, episode_id, version, question_id, answered, correct, wrong_reports, reports, suggested, pulled, reviewed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (pack_id, episode_id, version, question_id) DO UPDATE SET answered = excluded.answered, correct = excluded.correct,
      wrong_reports = excluded.wrong_reports, reports = excluded.reports, suggested = excluded.suggested, pulled = excluded.pulled, reviewed_at = excluded.reviewed_at`);
  const statStmt = env.DB.prepare('SELECT question_id, answered, correct FROM quiz_question_stats WHERE pack_id = ? AND episode_id = ? AND version = ?');
  const reportStmt = env.DB.prepare(`SELECT question_id, SUM(reason = 'wrong') AS wrong, COUNT(*) AS reports FROM quiz_question_reports
    WHERE pack_id = ? AND episode_id = ? AND version = ? GROUP BY question_id`);
  for (const pack of packs) {
    const refs = JSON.parse(pack.episodes) as [string, number][];
    if (!refs.length) continue;
    const episodes = await loadEpisodes(env, pack.id, refs);
    const stats = await env.DB.batch<{ question_id: string; answered: number; correct: number }>(refs.map(([id, v]) => statStmt.bind(pack.id, id, v)));
    const reports = await env.DB.batch<{ question_id: string; wrong: number; reports: number }>(refs.map(([id, v]) => reportStmt.bind(pack.id, id, v)));
    const writes = [];
    for (const [i, ep] of episodes.entries()) {
      const counts: Record<string, QuestionCounts> = {};
      const at = (qid: string) => (counts[qid] ??= { answered: 0, correct: 0, wrong: 0, reports: 0 });
      for (const r of stats[i]!.results) Object.assign(at(r.question_id), { answered: r.answered, correct: r.correct });
      for (const r of reports[i]!.results) Object.assign(at(r.question_id), { wrong: r.wrong, reports: r.reports });
      for (const [qid, rv] of Object.entries(reviewEpisode(ep, counts))) {
        questions++;
        if (rv.pulled) pulled++;
        writes.push(upsert.bind(pack.id, ep.id, refs[i]![1], qid, rv.answered, rv.correct, rv.wrong, rv.reports, rv.suggested, rv.pulled ? 1 : 0, reviewedAt));
      }
    }
    if (writes.length) await env.DB.batch(writes);
  }
  return { packs: packs.length, questions, pulled, reviewedAt };
}
