// The contract between Quiz Arena and the cloud Worker (cloud/src/index.ts).
// In cloud games the server holds the answers: the player gets questions without
// the correct flag, asks the server for hints, and learns the answers at lock-in.

import type { Difficulty, Episode, EventType, FactKind } from './pack.js';
import type { Answers, EpisodeResult } from './scoring.js';

export interface PublicOption { id: string; label: string }

export interface PublicQuestion {
  id: string;
  prompt: string;
  kind: FactKind;
  difficulty: Difficulty;
  optional?: boolean;
  allowFiftyFifty?: boolean;
  /** Shuffled for this game. */
  options: PublicOption[];
}

export interface PublicEpisode {
  id: string;
  eventType: EventType;
  intro?: string;
  /** Whether the era hint exists for this episode. The era itself comes from the hint call. */
  hasEra: boolean;
  questions: PublicQuestion[];
  /** Signed, short-lived URLs. The original clip is only given at lock-in. */
  media: { redacted: string; poster?: string };
}

export interface GameStart {
  gameId: string;
  pack: { id: string; title: string; episodes: PublicEpisode[] };
}

export type HintRequest = { type: 'fiftyFifty'; questionId: string } | { type: 'era' };
export type HintResponse = { removed: string[] } | { era: string };

export interface LockRequest { answers: Answers }

export interface LockResponse {
  result: EpisodeResult;
  /** The correct option id for every question. */
  correct: Record<string, string>;
  reveal: string;
  original: string;
  total: number;
  streak: number;
  bestStreak: number;
}

/** The episode as the player UI needs it, from either a local pack or a cloud game. */
export function publicFromEpisode(ep: Episode, hasEra: boolean, media: PublicEpisode['media']): PublicEpisode {
  return {
    id: ep.id, eventType: ep.eventType, ...(ep.intro ? { intro: ep.intro } : {}), hasEra, media,
    questions: ep.questions.map(q => ({
      id: q.id, prompt: q.prompt, kind: q.kind, difficulty: q.difficulty,
      ...(q.optional ? { optional: true } : {}), ...(q.allowFiftyFifty === false ? { allowFiftyFifty: false } : {}),
      options: q.options.map(o => ({ id: o.id, label: o.label })),
    })),
  };
}
