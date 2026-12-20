// Smart wrong options for player and team questions. Candidates come from the
// entity catalog (seed file plus the designer's local Wikidata cache); the rules
// file decides which candidates are plausible and how they rank. The engine never
// touches the correct answer: that always comes from the verified fact.

import type { Difficulty, FactKind } from './pack.js';

export interface TeamStint { name: string; from?: number; to?: number | null }
export interface PlayerEntity {
  id: string; type: 'player'; name: string; aliases?: string[];
  nationality?: string; position?: 'GK' | 'DF' | 'MF' | 'FW';
  born?: number; active?: [number, number | null];
  teams?: (string | TeamStint)[];
  /** 1 (obscure) to 5 (household name). */
  fame?: number;
  wikidata?: string;
}
export interface TeamEntity {
  id: string; type: 'team'; name: string; aliases?: string[];
  kind: 'club' | 'national'; country?: string; confederation?: string;
  fame?: number; wikidata?: string;
}
export type Entity = PlayerEntity | TeamEntity;

export interface Rule {
  id: string; entity: 'player' | 'team'; weight: number; label: string; description: string;
  enabled?: boolean;
  /** Candidates must match this rule (for every kind). */
  required?: boolean;
  /** Candidates must match this rule for these question kinds. */
  requireFor?: FactKind[];
  /** At most this many picks may match the rule. */
  maxPicks?: number;
}
export interface RuleSet { format: string; formatVersion: number; minScore: number; rules: Rule[] }

export const PLAYER_KINDS: FactKind[] = ['scorer', 'assister', 'goalkeeper', 'shooter', 'player'];
export const TEAM_KINDS: FactKind[] = ['winner', 'home-team', 'away-team'];
/** Question kinds the engine can fill: players, single teams and "A v B" pairs. */
export const ENTITY_KINDS: FactKind[] = [...PLAYER_KINDS, ...TEAM_KINDS, 'teams'];

export interface Context {
  /** The correct answer, as the fact holds it. */
  correct: string;
  kind: FactKind;
  year?: number;
  /** The two teams of the match, from the teams fact. */
  matchTeams?: string[];
  /** Labels that must not be offered (the correct one and options already there). */
  exclude?: string[];
}
export interface Pick { label: string; entityIds: string[]; rules: string[]; score: number }
export interface Suggestion { picks: Pick[]; correct: Entity | null; problem?: string }

const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function splitTeams(value: string): string[] {
  return value.split(/\s+(?:v|vs\.?|–|-)\s+/i).map(s => s.trim()).filter(Boolean);
}

export class Catalog {
  readonly entities: Entity[];
  private byName = new Map<string, Entity[]>();
  private teamFame = new Map<string, number>();

  constructor(entities: Entity[]) {
    // Later entries (the local cache) win over the seed on the same id.
    const byId = new Map<string, Entity>();
    for (const e of entities) byId.set(e.id, e);
    this.entities = [...byId.values()];
    for (const e of this.entities) {
      for (const n of [e.name, ...(e.aliases ?? [])]) {
        const k = fold(n);
        this.byName.set(k, [...(this.byName.get(k) ?? []), e]);
      }
      if (e.type === 'player') for (const t of e.teams ?? []) {
        const k = fold(stintName(t));
        this.teamFame.set(k, (this.teamFame.get(k) ?? 0) + 1);
      }
    }
  }

  find(name: string, type?: Entity['type']): Entity | null {
    const hits = (this.byName.get(fold(name)) ?? []).filter(e => !type || e.type === type);
    return hits.sort((a, b) => fameOf(this, b) - fameOf(this, a))[0] ?? null;
  }

  players(): PlayerEntity[] { return this.entities.filter((e): e is PlayerEntity => e.type === 'player'); }
  teams(): TeamEntity[] { return this.entities.filter((e): e is TeamEntity => e.type === 'team'); }

  /** Team fame: its own field, else how many catalog players played for it, on a 1-5 scale. */
  teamFameOf(t: TeamEntity): number {
    if (t.fame) return t.fame;
    const n = this.teamFame.get(fold(t.name)) ?? 0;
    return n >= 8 ? 5 : n >= 5 ? 4 : n >= 3 ? 3 : n >= 1 ? 2 : 1;
  }
}

const stintName = (t: string | TeamStint) => (typeof t === 'string' ? t : t.name);
const fameOf = (c: Catalog, e: Entity) => (e.type === 'player' ? e.fame ?? 2 : c.teamFameOf(e));
const thisYear = () => new Date().getFullYear();

function activeIn(p: PlayerEntity, year: number) {
  if (!p.active) return false;
  return p.active[0] <= year && year <= (p.active[1] ?? thisYear());
}
function overlap(a: PlayerEntity, b: PlayerEntity) {
  if (!a.active || !b.active) return false;
  return a.active[0] <= (b.active[1] ?? thisYear()) && b.active[0] <= (a.active[1] ?? thisYear());
}
function playedFor(p: PlayerEntity, team: string, year?: number) {
  const k = fold(team);
  return (p.teams ?? []).some(t => {
    if (fold(stintName(t)) !== k) return false;
    if (typeof t === 'string' || year === undefined) return true;
    return (t.from ?? -Infinity) <= year && year <= (t.to ?? Infinity);
  });
}

function playerRules(c: Player, p: PlayerEntity, ctx: Context): string[] {
  const hit: string[] = [];
  if (c.entity.position && p.position === c.entity.position) hit.push('same-position');
  if (ctx.year ? activeIn(p, ctx.year) : overlap(c.entity, p)) hit.push('same-era');
  if ((!ctx.year || activeIn(p, ctx.year)) && (ctx.matchTeams ?? []).some(t => playedFor(p, t, ctx.year))) hit.push('match-team');
  const mine = new Set((c.entity.teams ?? []).map(t => fold(stintName(t))));
  if ((p.teams ?? []).some(t => mine.has(fold(stintName(t))))) hit.push('teammate');
  if (c.entity.nationality && p.nationality === c.entity.nationality) hit.push('same-nationality');
  if (Math.abs((p.fame ?? 2) - (c.entity.fame ?? 2)) <= 1) hit.push('similar-fame');
  return hit;
}
interface Player { entity: PlayerEntity }

/** Wikidata gives English and Scottish clubs the country "United Kingdom"; the seed names the nation. */
const UK = new Set(['england', 'scotland', 'wales', 'northern ireland', 'united kingdom']);
const clubCountry = (c?: string) => (c && UK.has(fold(c)) ? 'united kingdom' : fold(c ?? ''));

function teamRules(catalog: Catalog, correct: TeamEntity, t: TeamEntity): string[] {
  const hit: string[] = [];
  if (t.kind === correct.kind) hit.push('same-kind');
  if (t.kind === 'club' && correct.kind === 'club' && t.country && clubCountry(t.country) === clubCountry(correct.country)) hit.push('same-country');
  if (t.kind === 'national' && correct.kind === 'national' && t.confederation && t.confederation === correct.confederation) hit.push('same-confederation');
  if (Math.abs(catalog.teamFameOf(t) - catalog.teamFameOf(correct)) <= 1) hit.push('similar-fame');
  return hit;
}

interface Scored<T> { entity: T; rules: string[]; score: number }

function score<T extends Entity>(rules: RuleSet, kind: FactKind, type: Entity['type'], candidates: { entity: T; hits: string[] }[]): Scored<T>[] {
  const active = rules.rules.filter(r => r.entity === type && r.enabled !== false);
  const out: Scored<T>[] = [];
  for (const { entity, hits } of candidates) {
    if (active.some(r => (r.required || r.requireFor?.includes(kind)) && !hits.includes(r.id))) continue;
    const matched = active.filter(r => hits.includes(r.id));
    const total = matched.reduce((s, r) => s + r.weight, 0);
    if (total < rules.minScore) continue;
    out.push({ entity, rules: matched.filter(r => r.weight > 0).map(r => r.id), score: total });
  }
  return out.sort((a, b) => b.score - a.score || a.entity.name.localeCompare(b.entity.name));
}

/** Takes the best candidates in order while respecting each rule's maxPicks. */
function choose<T extends Entity>(rules: RuleSet, type: Entity['type'], ranked: Scored<T>[], count: number, exclude: Set<string>): Scored<T>[] {
  const caps = new Map(rules.rules.filter(r => r.entity === type && r.maxPicks !== undefined).map(r => [r.id, r.maxPicks!]));
  const used = new Map<string, number>();
  const picked: Scored<T>[] = [];
  for (const s of ranked) {
    if (picked.length >= count) break;
    if ([s.entity.name, ...(s.entity.aliases ?? [])].some(n => exclude.has(fold(n)))) continue;
    if (s.rules.some(id => caps.has(id) && (used.get(id) ?? 0) >= caps.get(id)!)) continue;
    for (const id of s.rules) used.set(id, (used.get(id) ?? 0) + 1);
    picked.push(s);
  }
  return picked;
}

/** Ranks wrong options for one question. Returns fewer than `count` when the catalog runs out. */
export function suggestEntities(catalog: Catalog, rules: RuleSet, ctx: Context, count = 3): Suggestion {
  const exclude = new Set([ctx.correct, ...(ctx.exclude ?? [])].map(fold));
  if (PLAYER_KINDS.includes(ctx.kind)) {
    const correct = catalog.find(ctx.correct, 'player') as PlayerEntity | null;
    if (!correct) return { picks: [], correct: null, problem: `${ctx.correct} is not in the player catalog yet.` };
    const me = { entity: correct };
    const candidates = catalog.players().filter(p => p.id !== correct.id).map(p => ({ entity: p, hits: playerRules(me, p, ctx) }));
    const picks = choose(rules, 'player', score(rules, ctx.kind, 'player', candidates), count, exclude);
    return { correct, picks: picks.map(s => ({ label: s.entity.name, entityIds: [s.entity.id], rules: s.rules, score: s.score })) };
  }
  if (TEAM_KINDS.includes(ctx.kind)) {
    const correct = catalog.find(ctx.correct, 'team') as TeamEntity | null;
    if (!correct) return { picks: [], correct: null, problem: `${ctx.correct} is not in the team catalog yet.` };
    const picks = rankTeams(catalog, rules, ctx.kind, correct, exclude, count);
    return { correct, picks: picks.map(s => ({ label: s.entity.name, entityIds: [s.entity.id], rules: s.rules, score: s.score })) };
  }
  if (ctx.kind === 'teams') return suggestPairs(catalog, rules, ctx);
  return { picks: [], correct: null, problem: 'This question kind has no entity suggestions.' };
}

function rankTeams(catalog: Catalog, rules: RuleSet, kind: FactKind, correct: TeamEntity, exclude: Set<string>, count: number) {
  const candidates = catalog.teams().filter(t => t.id !== correct.id).map(t => ({ entity: t, hits: teamRules(catalog, correct, t) }));
  return choose(rules, 'team', score(rules, kind, 'team', candidates), count, exclude);
}

/**
 * "A v B" pairs. The three wrong pairs are "A v X", "Y v B" and "Y v X", where X is
 * like B and Y is like A. Every team then appears in exactly two of the four options,
 * so counting names does not reveal the real match.
 */
function suggestPairs(catalog: Catalog, rules: RuleSet, ctx: Context): Suggestion {
  const sides = splitTeams(ctx.correct);
  const sep = ctx.correct.match(/\s+(v|vs\.?|–|-)\s+/i)?.[1] ?? 'v';
  if (sides.length !== 2) return { picks: [], correct: null, problem: 'Write the teams as "Team A v Team B".' };
  const [a, b] = sides.map(s => catalog.find(s, 'team') as TeamEntity | null);
  if (!a || !b) return { picks: [], correct: null, problem: `${!a ? sides[0] : sides[1]} is not in the team catalog yet.` };
  const exclude = new Set([a.name, b.name, ...(ctx.exclude ?? [])].map(fold));
  const x = rankTeams(catalog, rules, ctx.kind, b, exclude, 1)[0];
  if (x) exclude.add(fold(x.entity.name));
  const y = rankTeams(catalog, rules, ctx.kind, a, exclude, 1)[0];
  if (!x || !y) return { picks: [], correct: a, problem: 'Not enough similar teams in the catalog.' };
  const pair = (l: TeamEntity, r: TeamEntity, rs: string[], sc: number): Pick => ({ label: `${l.name} ${sep} ${r.name}`, entityIds: [l.id, r.id], rules: [...new Set(rs)], score: sc });
  const taken = new Set((ctx.exclude ?? []).map(fold));
  const picks = [pair(a, x.entity, x.rules, x.score), pair(y.entity, b, y.rules, y.score), pair(y.entity, x.entity, [...x.rules, ...y.rules], Math.min(x.score, y.score))]
    .filter(p => !taken.has(fold(p.label)));
  return { correct: a, picks };
}

/**
 * A difficulty hint for a question: the template's difficulty moved by how famous the
 * answer is and how close the wrong options are. The designer decides.
 */
export function estimateDifficulty(base: Difficulty, correct: Entity | null, picks: Pick[], catalog: Catalog): { difficulty: Difficulty; reasons: string[] } {
  let d: number = base;
  const reasons: string[] = [];
  if (correct) {
    const fame = fameOf(catalog, correct);
    if (fame >= 5) { d -= 1; reasons.push(`${correct.name} is very well known`); }
    else if (fame <= 2) { d += 1; reasons.push(`${correct.name} is less well known`); }
  }
  if (picks.length) {
    // Team rules are fewer, so two matched rules already make a team option close.
    const close = picks.filter(p => p.rules.length >= (p.entityIds?.[0]?.startsWith('team:') ? 2 : 3)).length;
    if (close === picks.length) { d += 1; reasons.push('every wrong option is close to the answer'); }
    else if (close === 0) { d -= 1; reasons.push('the wrong options are easy to rule out'); }
  }
  const difficulty = Math.min(5, Math.max(1, d)) as Difficulty;
  return { difficulty, reasons };
}
