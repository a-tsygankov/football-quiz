// Pack format v1: one pack holds episodes; each episode holds its facts
// and the finished questions built from them. schema/pack-v1.schema.json mirrors
// these types for tools that are not written in TypeScript (Clip Studio).

export const PACK_FORMAT = 'football-quiz/pack';
export const PACK_FORMAT_VERSION = 1;

export const EVENT_TYPES = ['goal', 'save', 'penalty', 'miss', 'card', 'skill'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const FACT_KINDS = [
  'scorer', 'assister', 'goalkeeper', 'shooter', 'player',
  'home-team', 'away-team', 'teams', 'winner', 'final-score',
  'date', 'year', 'competition', 'stage', 'minute', 'venue',
] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export const OPTION_SOURCES = ['designer', 'studio', 'server'] as const;
export type OptionSource = (typeof OPTION_SOURCES)[number];

export type Difficulty = 1 | 2 | 3 | 4 | 5;

export interface Fact {
  id: string;
  kind: FactKind;
  value: string | number;
  /** Wikidata id or another stable entity id, when known. */
  entityId?: string;
  /** Where the fact was checked. */
  source?: string;
  /** Whether a person confirmed the fact. Unconfirmed facts are played too; the flag is there to find them later. */
  verified: boolean;
}

export interface Option {
  id: string;
  label: string;
  correct: boolean;
  /** Who wrote the option: a question designer, Clip Studio's helper, or the server. */
  source: OptionSource;
  /** A locked option is never replaced when options are regenerated. */
  locked?: boolean;
  /** Distractor rule ids that produced the option. */
  rules?: string[];
}

export interface Question {
  id: string;
  prompt: string;
  /** What the question asks about; drives which hints apply. */
  kind: FactKind;
  factId?: string;
  difficulty: Difficulty;
  optional?: boolean;
  /** Defaults to true. */
  allowFiftyFifty?: boolean;
  options: Option[];
}

export interface EpisodeMedia {
  /** Paths are relative to the pack folder. */
  redacted: string;
  original: string;
  poster?: string;
  /** About one unredacted second near the end of the event, for the extra-second hint. */
  glimpse?: string;
}

export interface Episode {
  id: string;
  eventType: EventType;
  /** A spoiler-free line shown before watching. */
  intro?: string;
  media: EpisodeMedia;
  facts: Fact[];
  /** One line shown at the reveal, such as the scorer, minute, match and competition. */
  reveal: string;
  questions: Question[];
}

export interface Pack {
  format: typeof PACK_FORMAT;
  formatVersion: typeof PACK_FORMAT_VERSION;
  id: string;
  title: string;
  description?: string;
  language?: string;
  episodes: Episode[];
}

export const OPTIONS_PER_QUESTION = 4;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MEDIA_PATH = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._\/-]+\.(mp4|webm|jpg|jpeg|png|webp)$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** Checks a parsed pack. Returns the problems found; an empty list means the pack can be played. */
export function validatePack(data: unknown): string[] {
  const errors: string[] = [];
  const fail = (path: string, message: string): void => { errors.push(`${path}: ${message}`); };
  if (!isObj(data)) return ['pack: must be an object'];
  if (data.format !== PACK_FORMAT) fail('format', `must be "${PACK_FORMAT}"`);
  if (data.formatVersion !== PACK_FORMAT_VERSION) fail('formatVersion', `must be ${PACK_FORMAT_VERSION}`);
  if (typeof data.id !== 'string' || !ID.test(data.id)) fail('id', 'must be a lowercase slug');
  if (!isText(data.title)) fail('title', 'is required');
  if (!Array.isArray(data.episodes) || data.episodes.length === 0) {
    fail('episodes', 'needs at least one episode');
    return errors;
  }
  const episodeIds = new Set<string>();
  data.episodes.forEach((ep: unknown, e: number) => {
    const at = `episodes[${e}]`;
    if (!isObj(ep)) { fail(at, 'must be an object'); return; }
    if (typeof ep.id !== 'string' || !ID.test(ep.id)) fail(`${at}.id`, 'must be a lowercase slug');
    else if (episodeIds.has(ep.id)) fail(`${at}.id`, `duplicate id "${ep.id}"`);
    else episodeIds.add(ep.id);
    if (!EVENT_TYPES.includes(ep.eventType as EventType)) fail(`${at}.eventType`, `must be one of ${EVENT_TYPES.join(', ')}`);
    if (!isText(ep.reveal)) fail(`${at}.reveal`, 'is required');
    if (!isObj(ep.media)) fail(`${at}.media`, 'is required');
    else {
      for (const key of ['redacted', 'original'] as const) {
        const value = ep.media[key];
        if (typeof value !== 'string' || !MEDIA_PATH.test(value)) fail(`${at}.media.${key}`, 'must be a relative video path inside the pack');
      }
      if (ep.media.poster !== undefined && (typeof ep.media.poster !== 'string' || !MEDIA_PATH.test(ep.media.poster))) {
        fail(`${at}.media.poster`, 'must be a relative image path inside the pack');
      }
      if (ep.media.glimpse !== undefined && (typeof ep.media.glimpse !== 'string' || !MEDIA_PATH.test(ep.media.glimpse))) {
        fail(`${at}.media.glimpse`, 'must be a relative video path inside the pack');
      }
    }
    const factIds = new Set<string>();
    if (!Array.isArray(ep.facts)) fail(`${at}.facts`, 'must be a list');
    else ep.facts.forEach((fact: unknown, f: number) => {
      const fat = `${at}.facts[${f}]`;
      if (!isObj(fact)) { fail(fat, 'must be an object'); return; }
      if (typeof fact.id !== 'string' || !ID.test(fact.id)) fail(`${fat}.id`, 'must be a lowercase slug');
      else factIds.add(fact.id);
      if (!FACT_KINDS.includes(fact.kind as FactKind)) fail(`${fat}.kind`, 'is not a known fact kind');
      if (!(isText(fact.value) || typeof fact.value === 'number')) fail(`${fat}.value`, 'is required');
      if (typeof fact.verified !== 'boolean') fail(`${fat}.verified`, 'must say whether the fact was confirmed (true or false)');
    });
    if (!Array.isArray(ep.questions) || ep.questions.length === 0) { fail(`${at}.questions`, 'needs at least one question'); return; }
    const questionIds = new Set<string>();
    let required = 0;
    ep.questions.forEach((q: unknown, qi: number) => {
      const qat = `${at}.questions[${qi}]`;
      if (!isObj(q)) { fail(qat, 'must be an object'); return; }
      if (typeof q.id !== 'string' || !ID.test(q.id)) fail(`${qat}.id`, 'must be a lowercase slug');
      else if (questionIds.has(q.id)) fail(`${qat}.id`, `duplicate id "${q.id}"`);
      else questionIds.add(q.id);
      if (!isText(q.prompt)) fail(`${qat}.prompt`, 'is required');
      if (!FACT_KINDS.includes(q.kind as FactKind)) fail(`${qat}.kind`, 'is not a known fact kind');
      if (q.factId !== undefined && !factIds.has(q.factId as string)) fail(`${qat}.factId`, 'does not match a fact of this episode');
      if (![1, 2, 3, 4, 5].includes(q.difficulty as number)) fail(`${qat}.difficulty`, 'must be 1 to 5');
      if (q.optional !== true) required++;
      if (!Array.isArray(q.options) || q.options.length !== OPTIONS_PER_QUESTION) {
        fail(`${qat}.options`, `needs exactly ${OPTIONS_PER_QUESTION} options`);
        return;
      }
      const optionIds = new Set<string>();
      const labels = new Set<string>();
      let correct = 0;
      q.options.forEach((option: unknown, o: number) => {
        const oat = `${qat}.options[${o}]`;
        if (!isObj(option)) { fail(oat, 'must be an object'); return; }
        if (typeof option.id !== 'string' || !ID.test(option.id)) fail(`${oat}.id`, 'must be a lowercase slug');
        else if (optionIds.has(option.id)) fail(`${oat}.id`, `duplicate id "${option.id}"`);
        else optionIds.add(option.id);
        if (!isText(option.label)) fail(`${oat}.label`, 'is required');
        else {
          const key = option.label.trim().toLowerCase();
          if (labels.has(key)) fail(`${oat}.label`, `duplicates another option ("${option.label}")`);
          labels.add(key);
        }
        if (typeof option.correct !== 'boolean') fail(`${oat}.correct`, 'must be true or false');
        else if (option.correct) correct++;
        if (!OPTION_SOURCES.includes(option.source as OptionSource)) fail(`${oat}.source`, `must be one of ${OPTION_SOURCES.join(', ')}`);
      });
      if (correct !== 1) fail(`${qat}.options`, `needs exactly one correct option, found ${correct}`);
    });
    if (required === 0) fail(`${at}.questions`, 'needs at least one question that is not optional');
  });
  return errors;
}

/** The decade of an episode, from its year or date fact, for the era hint. */
/**
 * The competition hint: the competition (and stage, when known). Offered only when no
 * question asks for the competition or stage, since the hint would give that answer away.
 */
export function episodeCompetition(ep: Episode): string | undefined {
  if (ep.questions.some(q => q.kind === 'competition' || q.kind === 'stage')) return undefined;
  const value = (kind: FactKind) => String(ep.facts.find(f => f.kind === kind)?.value ?? '').trim();
  const competition = value('competition');
  if (!competition) return undefined;
  const stage = value('stage');
  return stage ? `${competition}, ${stage}` : competition;
}

export function episodeEra(ep: Episode): string | undefined {
  const fact = ep.facts.find(f => f.kind === 'year' || f.kind === 'date');
  if (!fact) return undefined;
  const year = Number(String(fact.value).slice(0, 4));
  if (!Number.isInteger(year) || year < 1850 || year > 2100) return undefined;
  return `${Math.floor(year / 10) * 10}s`;
}
