// The contract between Quiz Arena and the cloud Worker (cloud/src/index.ts).
// In cloud games the server holds the answers: the player gets questions without
// the correct flag, asks the server for hints, and learns the answers at lock-in.
import { episodeCompetition } from './pack.js';
export const REPORT_REASONS = ['wrong', 'unclear', 'easy'];
export const REPORT_LABELS = {
    wrong: 'The answer is wrong', unclear: 'The question is unclear', easy: 'The clip gives it away',
};
/** The episode as the player UI needs it, from either a local pack or a cloud game. */
export function publicFromEpisode(ep, hasEra, media) {
    return {
        id: ep.id, eventType: ep.eventType, ...(ep.intro ? { intro: ep.intro } : {}), hasEra,
        ...(episodeCompetition(ep) ? { hasCompetition: true } : {}), ...(ep.media.glimpse ? { hasGlimpse: true } : {}), media,
        questions: ep.questions.map(q => ({
            id: q.id, prompt: q.prompt, kind: q.kind, difficulty: q.difficulty,
            ...(q.optional ? { optional: true } : {}), ...(q.allowFiftyFifty === false ? { allowFiftyFifty: false } : {}),
            options: q.options.map(o => ({ id: o.id, label: o.label })),
        })),
    };
}
