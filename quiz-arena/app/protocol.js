// The contract between Quiz Arena and the cloud Worker (cloud/src/index.ts).
// In cloud games the server holds the answers: the player gets questions without
// the correct flag, asks the server for hints, and learns the answers at lock-in.
/** The episode as the player UI needs it, from either a local pack or a cloud game. */
export function publicFromEpisode(ep, hasEra, media) {
    return {
        id: ep.id, eventType: ep.eventType, ...(ep.intro ? { intro: ep.intro } : {}), hasEra, media,
        questions: ep.questions.map(q => ({
            id: q.id, prompt: q.prompt, kind: q.kind, difficulty: q.difficulty,
            ...(q.optional ? { optional: true } : {}), ...(q.allowFiftyFifty === false ? { allowFiftyFifty: false } : {}),
            options: q.options.map(o => ({ id: o.id, label: o.label })),
        })),
    };
}
