// The party-game rules: one room, a shared screen run by the host, and phones as controllers.
// Pure state transitions with no I/O, so the cloud's Durable Object (cloud/src/room.ts) and the
// tests run the same code. Every function takes `now` in milliseconds.

import { episodeCompetition, episodeEra, type Episode } from './pack.js';
import { canLock, fiftyFiftyRemovals, scoreEpisode, type Answers, type EpisodeHints, type EpisodeResult } from './scoring.js';
import { REPORT_REASONS, type HintRequest, type PublicQuestion, type ReportReason } from './protocol.js';

export const PRESET_IDS = ['classic', 'blitz', 'teams', 'suddenDeath', 'pub'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export interface PubRules {
  /** Soft-drink wording instead of alcohol. */
  softDrinks: boolean;
  /** Sips the lowest scorer of each episode drinks. */
  loserSips: number;
  /** Sips a player with a perfect episode hands out. */
  perfectGives: number;
  /** Points a player pays to skip their sips. */
  skipCost: number;
}

export interface Rules {
  preset: PresetId;
  /** Seconds to answer each episode; null waits for everyone. */
  timer: number | null;
  /** Share of an episode's points added for answering at once, falling to 0 at the deadline. Needs a timer. */
  speedBonus: number;
  /** Hints each player may use in the whole game; null means no limit. */
  hintsPerGame: number | null;
  /** A player who gets no question right in an episode is out. */
  suddenDeath: boolean;
  /** Pub rules. Only allowed after the host confirms everyone is 18+ (or soft drinks). */
  pub: PubRules | null;
  /** Teams answer together: each question goes to the majority vote, or to the captain. */
  teams: TeamRules | null;
}

export interface TeamRules { count: number; captain: boolean }
export const TEAM_NAMES = ['Red', 'Blue', 'Green', 'Yellow'] as const;

export const PRESETS: Record<PresetId, Rules> = {
  classic: { preset: 'classic', timer: null, speedBonus: 0, hintsPerGame: null, suddenDeath: false, pub: null, teams: null },
  blitz: { preset: 'blitz', timer: 45, speedBonus: 0.2, hintsPerGame: 1, suddenDeath: false, pub: null, teams: null },
  teams: { preset: 'teams', timer: null, speedBonus: 0, hintsPerGame: null, suddenDeath: false, pub: null, teams: { count: 2, captain: false } },
  suddenDeath: { preset: 'suddenDeath', timer: null, speedBonus: 0, hintsPerGame: null, suddenDeath: true, pub: null, teams: null },
  pub: { preset: 'pub', timer: null, speedBonus: 0, hintsPerGame: null, suddenDeath: false, pub: { softDrinks: false, loserSips: 1, perfectGives: 2, skipCost: 100 }, teams: null },
};

export const PRESET_LABELS: Record<PresetId, string> = {
  classic: 'Classic', blitz: 'Blitz', teams: 'Teams', suddenDeath: 'Sudden death', pub: 'Pub rules',
};

export const MAX_PLAYERS = 16;
export const NAME_MAX = 24;

export class RoomError extends Error {}

const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * Builds rules from what the host sent: a preset plus any numbers they changed.
 * Pub rules need `adultsConfirmed`, or soft drinks.
 */
export function rulesFrom(input: unknown): Rules {
  const d = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const preset = PRESET_IDS.includes(d.preset as PresetId) ? (d.preset as PresetId) : 'classic';
  const base = PRESETS[preset];
  const timer = d.timer === undefined ? base.timer : d.timer === null || d.timer === 0 ? null : clampInt(d.timer, 10, 600, 45);
  const speedBonus = timer === null ? 0 : d.speedBonus === undefined ? base.speedBonus : Math.min(1, Math.max(0, Number(d.speedBonus) || 0));
  const hintsPerGame = d.hintsPerGame === undefined ? base.hintsPerGame : d.hintsPerGame === null ? null : clampInt(d.hintsPerGame, 0, 50, 1);
  const suddenDeath = d.suddenDeath === undefined ? base.suddenDeath : d.suddenDeath === true;
  let pub: PubRules | null = null;
  const wantsPub = d.pub === undefined ? base.pub !== null : d.pub !== null && d.pub !== false;
  if (wantsPub) {
    const p = (typeof d.pub === 'object' && d.pub !== null ? d.pub : {}) as Record<string, unknown>;
    const softDrinks = p.softDrinks === true;
    if (!softDrinks && d.adultsConfirmed !== true) throw new RoomError('Pub rules with alcohol need everyone to be 18 or older. Confirm that, or choose soft drinks.');
    const pb = PRESETS.pub.pub!;
    pub = {
      softDrinks,
      loserSips: clampInt(p.loserSips ?? pb.loserSips, 1, 5, pb.loserSips),
      perfectGives: clampInt(p.perfectGives ?? pb.perfectGives, 0, 5, pb.perfectGives),
      skipCost: clampInt(p.skipCost ?? pb.skipCost, 0, 1000, pb.skipCost),
    };
  }
  let teams: TeamRules | null = null;
  const wantsTeams = d.teams === undefined ? base.teams !== null : d.teams !== null && d.teams !== false;
  if (wantsTeams) {
    const t = (typeof d.teams === 'object' && d.teams !== null ? d.teams : {}) as Record<string, unknown>;
    teams = { count: clampInt(t.count ?? 2, 2, TEAM_NAMES.length, 2), captain: t.captain === true };
  }
  // A speed bonus rewards one player's speed; it does not fit a team answer.
  return { preset, timer, speedBonus: teams ? 0 : speedBonus, hintsPerGame, suddenDeath, pub, teams };
}

export interface Player {
  id: string;
  name: string;
  /** Secret that lets this phone rejoin. Never sent to other players. */
  token: string;
  connected: boolean;
  score: number;
  streak: number;
  bestStreak: number;
  eliminated: boolean;
  hintsUsed: number;
  /** Sips drunk and sips still owed (pub rules). */
  drank: number;
  owes: number;
  /** Sips this player may hand out after a perfect episode. */
  gives: number;
  joinedAt: number;
  /** Index into TEAM_NAMES when the rules use teams. */
  team: number | null;
}

export interface Entry {
  answers: Answers;
  eraUsed: boolean;
  /** Missing in rooms saved before the competition hint existed. */
  competitionUsed?: boolean;
  /** The extra-second hint: this player may watch the episode's glimpse clip. */
  extraSecondUsed?: boolean;
  /** Options removed by 50/50, by question. */
  removed: Record<string, string[]>;
  lockedAt: number | null;
}

export interface Outcome {
  result: EpisodeResult;
  /** In team games, the answers the team was scored on. */
  teamAnswers?: Answers;
  speedBonus: number;
  total: number;
  eliminated: boolean;
  /** Sips this episode added (pub rules). */
  drinks: number;
  gives: number;
}

export interface Round {
  index: number;
  startedAt: number;
  deadline: number | null;
  entries: Record<string, Entry>;
  /** Set at the reveal. */
  outcomes: Record<string, Outcome> | null;
  revealedAt: number | null;
  /** Set while the host has paused answering; the timer stands still. */
  pausedAt?: number | null;
}

export type Phase = 'lobby' | 'answering' | 'reveal' | 'final';

export interface Room {
  code: string;
  pack: { id: string; title: string };
  /** Episodes pinned at creation, with option order already shuffled for this room. */
  episodes: Episode[];
  refs: [string, number][];
  rules: Rules;
  hostToken: string;
  phase: Phase;
  round: Round | null;
  players: Player[];
  /** Per-episode history for the results screen: player id to points. */
  history: Record<string, number>[];
  /** Team totals and perfect-episode streaks, by team index. */
  teamScores: number[];
  teamStreaks: number[];
  /** Per episode, per question: [answered, correct], for difficulty calibration. */
  stats: Record<string, [number, number]>[];
  /** Questions players reported after a reveal: player id, then "episode index:question id", then the reason. */
  reports?: Record<string, Record<string, ReportReason>>;
  createdAt: number;
  finishedAt: number | null;
}

export function createRoom(init: Pick<Room, 'code' | 'pack' | 'episodes' | 'refs' | 'rules' | 'hostToken'>, now: number): Room {
  if (!init.episodes.length) throw new RoomError('This pack has no episodes.');
  return { ...init, phase: 'lobby', round: null, players: [], history: [], teamScores: [], teamStreaks: [], stats: [], createdAt: now, finishedAt: null };
}

const cleanName = (name: unknown) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
const active = (room: Room) => room.players.filter(p => !p.eliminated);
const findPlayer = (room: Room, id: string) => {
  const p = room.players.find(x => x.id === id);
  if (!p) throw new RoomError('You are not in this room.');
  return p;
};

/**
 * Adds a player, or reconnects one. A phone that kept its token gets its seat back;
 * so does anyone using the name of a player who is offline, keeping their score.
 */
export function join(room: Room, data: { name?: unknown; token?: unknown }, makeId: () => string, now: number): Player {
  const token = typeof data.token === 'string' ? data.token : '';
  const byToken = token ? room.players.find(p => p.token === token) : undefined;
  if (byToken) { byToken.connected = true; return byToken; }
  const name = cleanName(data.name);
  if (!name) throw new RoomError('Enter your name.');
  const same = room.players.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (same) {
    if (same.connected) throw new RoomError(`${same.name} is already playing. Choose another name.`);
    same.connected = true;
    same.token = makeId();
    return same;
  }
  if (room.phase === 'final') throw new RoomError('This game has finished.');
  if (room.players.length >= MAX_PLAYERS) throw new RoomError(`The room is full (${MAX_PLAYERS} players).`);
  const player: Player = {
    id: makeId(), name, token: makeId(), connected: true, score: 0, streak: 0, bestStreak: 0,
    // Joining after the start is allowed; under sudden death a late player starts out.
    eliminated: room.phase !== 'lobby' && room.rules.suddenDeath,
    hintsUsed: 0, drank: 0, owes: 0, gives: 0, joinedAt: now, team: null,
  };
  if (room.rules.teams) {
    // The smallest team gets the new player.
    const sizes = Array.from({ length: room.rules.teams.count }, (_, t) => room.players.filter(p => p.team === t).length);
    player.team = sizes.indexOf(Math.min(...sizes));
  }
  room.players.push(player);
  return player;
}

export function setConnected(room: Room, playerId: string, connected: boolean, now: number) {
  const p = room.players.find(x => x.id === playerId);
  if (!p) return;
  p.connected = connected;
  if (!connected) maybeReveal(room, now);
}

export function kick(room: Room, playerId: string, now: number) {
  room.players = room.players.filter(p => p.id !== playerId);
  if (room.round) delete room.round.entries[playerId];
  maybeReveal(room, now);
}

function startRound(room: Room, index: number, now: number) {
  room.phase = 'answering';
  room.round = { index, startedAt: now, deadline: room.rules.timer ? now + room.rules.timer * 1000 : null, entries: {}, outcomes: null, revealedAt: null };
}

export function start(room: Room, now: number) {
  if (room.phase !== 'lobby') throw new RoomError('The game has already started.');
  if (!room.players.length) throw new RoomError('Wait for at least one player to join.');
  startRound(room, 0, now);
}

const episode = (room: Room) => {
  if (room.phase !== 'answering' || !room.round) throw new RoomError('Answers are closed.');
  if (room.round.pausedAt != null) throw new RoomError('The host paused the game. Wait for it to resume.');
  return room.episodes[room.round.index]!;
};

/** The host stops the clock; players cannot answer or use hints until it resumes. */
export function pause(room: Room, now: number) {
  if (room.phase !== 'answering' || !room.round) throw new RoomError('Only answering can be paused.');
  room.round.pausedAt ??= now;
}

/** Resumes answering; a timer gets back the time it was paused. */
export function resume(room: Room, now: number) {
  const round = room.round;
  if (room.phase !== 'answering' || !round || round.pausedAt == null) return;
  if (round.deadline != null) round.deadline += now - round.pausedAt;
  round.pausedAt = null;
  maybeReveal(room, now);
}

/** The host closes answers early: a reveal for whoever has locked in, paused or not. */
export function closeAnswers(room: Room, now: number) {
  if (room.phase !== 'answering' || !room.round) return;
  room.round.pausedAt = null;
  reveal(room, now);
}

export interface ReportRecord { episodeId: string; version: number; questionId: string; reason: ReportReason }

/** A player flags a question of the episode just revealed. A second report on the same question replaces the first. */
export function report(room: Room, playerId: string, questionId: unknown, reason: unknown): ReportRecord {
  const round = room.round;
  if (!round?.outcomes) throw new RoomError('Questions can be reported after the reveal.');
  findPlayer(room, playerId);
  const ep = room.episodes[round.index]!;
  const q = ep.questions.find(x => x.id === questionId);
  if (!q) throw new RoomError('Unknown question.');
  if (!REPORT_REASONS.includes(reason as ReportReason)) throw new RoomError('Unknown reason.');
  ((room.reports ??= {})[playerId] ??= {})[`${round.index}:${q.id}`] = reason as ReportReason;
  return { episodeId: ep.id, version: room.refs[round.index]![1], questionId: q.id, reason: reason as ReportReason };
}
const entryFor = (room: Room, playerId: string): Entry => {
  const round = room.round!;
  return (round.entries[playerId] ??= { answers: {}, eraUsed: false, removed: {}, lockedAt: null });
};

/** For the extra second the room returns the glimpse clip's stored path; the server signs it for that phone. */
export type HintResult = { removed: string[] } | { era: string } | { competition: string } | { glimpse: string };

/** Hints are recorded here, so they always cost points. Asking again for the same hint is free. */
export function hint(room: Room, playerId: string, req: HintRequest, random: () => number): HintResult {
  const ep = episode(room);
  const player = findPlayer(room, playerId);
  if (player.eliminated) throw new RoomError('You are out of this game.');
  const entry = entryFor(room, playerId);
  if (entry.lockedAt !== null) throw new RoomError('Your answers are locked.');
  const allowance = () => {
    const limit = room.rules.hintsPerGame;
    if (limit !== null && player.hintsUsed >= limit) throw new RoomError(limit === 0 ? 'Hints are off in this game.' : `You have used your ${limit === 1 ? 'hint' : `${limit} hints`} for this game.`);
    player.hintsUsed++;
  };
  if (req.type === 'era') {
    const era = episodeEra(ep);
    if (!era) throw new RoomError('This episode has no era hint.');
    if (!entry.eraUsed) { allowance(); entry.eraUsed = true; }
    return { era };
  }
  if (req.type === 'competition') {
    const competition = episodeCompetition(ep);
    if (!competition) throw new RoomError('This episode has no competition hint.');
    if (!entry.competitionUsed) { allowance(); entry.competitionUsed = true; }
    return { competition };
  }
  if (req.type === 'extraSecond') {
    if (!ep.media.glimpse) throw new RoomError('This episode has no extra second.');
    if (!entry.extraSecondUsed) { allowance(); entry.extraSecondUsed = true; }
    return { glimpse: ep.media.glimpse };
  }
  const q = ep.questions.find(x => x.id === req.questionId);
  if (!q) throw new RoomError('Unknown question.');
  if (q.allowFiftyFifty === false) throw new RoomError('50/50 is not allowed on this question.');
  if (!entry.removed[q.id]) {
    allowance();
    entry.removed[q.id] = fiftyFiftyRemovals(q, random);
  }
  return { removed: entry.removed[q.id]! };
}

/** Locks a player's answers. When every connected player still in the game has locked, the episode is revealed. */
export function lock(room: Room, playerId: string, answers: unknown, now: number) {
  const ep = episode(room);
  const player = findPlayer(room, playerId);
  if (player.eliminated) throw new RoomError('You are out of this game.');
  const entry = entryFor(room, playerId);
  if (entry.lockedAt !== null) return;
  const given = (typeof answers === 'object' && answers !== null ? answers : {}) as Record<string, unknown>;
  const clean: Answers = {};
  for (const q of ep.questions) {
    const a = given[q.id] as { optionId?: unknown; double?: unknown } | undefined;
    if (!a || typeof a.optionId !== 'string') continue;
    if (!q.options.some(o => o.id === a.optionId)) throw new RoomError('Unknown option.');
    if (entry.removed[q.id]?.includes(a.optionId)) throw new RoomError('That option was removed by 50/50.');
    clean[q.id] = { optionId: a.optionId, ...(entry.removed[q.id] ? { fiftyFifty: true } : {}), ...(a.double === true ? { double: true } : {}) };
  }
  if (!canLock(ep, clean)) throw new RoomError('Answer every required question first.');
  entry.answers = clean;
  entry.lockedAt = now;
  maybeReveal(room, now);
}

/** The players the reveal waits for. */
export function waitingFor(room: Room): Player[] {
  if (room.phase !== 'answering' || !room.round) return [];
  return active(room).filter(p => p.connected && room.round!.entries[p.id]?.lockedAt == null);
}

function maybeReveal(room: Room, now: number) {
  if (room.phase === 'answering' && room.round?.pausedAt == null && active(room).some(p => p.connected) && waitingFor(room).length === 0) reveal(room, now);
}

/** Called on a timer: reveals once the deadline passes. */
export function tick(room: Room, now: number) {
  if (room.phase === 'answering' && room.round?.pausedAt == null && room.round?.deadline != null && now >= room.round.deadline) reveal(room, now);
}

/**
 * A team's answer to each question: the captain's when the rules say so and the captain
 * locked in, otherwise the most-voted option, ties going to whoever locked in first.
 * A hint counts if a member who chose that option used it; double or nothing counts if
 * most of those members asked for it.
 */
export function teamAnswers(room: Room, ep: Episode, members: Player[]): { answers: Answers; hints: EpisodeHints } {
  const entries = members
    .map(p => ({ p, e: room.round!.entries[p.id] }))
    .filter((x): x is { p: Player; e: Entry } => x.e?.lockedAt != null)
    .sort((a, b) => a.e.lockedAt! - b.e.lockedAt! || a.p.joinedAt - b.p.joinedAt);
  const captain = [...members].sort((a, b) => a.joinedAt - b.joinedAt)[0];
  const answers: Answers = {};
  for (const q of ep.questions) {
    const votes = entries.filter(x => x.e.answers[q.id]?.optionId);
    if (!votes.length) continue;
    let chosen: string | undefined;
    const fromCaptain = room.rules.teams?.captain ? votes.find(x => x.p.id === captain?.id) : undefined;
    if (fromCaptain) chosen = fromCaptain.e.answers[q.id]!.optionId;
    else {
      const count = new Map<string, number>();
      for (const v of votes) count.set(v.e.answers[q.id]!.optionId!, (count.get(v.e.answers[q.id]!.optionId!) ?? 0) + 1);
      const best = Math.max(...count.values());
      chosen = votes.find(v => count.get(v.e.answers[q.id]!.optionId!) === best)!.e.answers[q.id]!.optionId;
    }
    const backers = votes.filter(v => v.e.answers[q.id]!.optionId === chosen);
    answers[q.id] = {
      optionId: chosen,
      ...(backers.some(v => v.e.answers[q.id]!.fiftyFifty) ? { fiftyFifty: true } : {}),
      ...(backers.filter(v => v.e.answers[q.id]!.double).length * 2 > backers.length ? { double: true } : {}),
    };
  }
  return { answers, hints: { era: entries.some(x => x.e.eraUsed), competition: entries.some(x => !!x.e.competitionUsed), extraSecond: entries.some(x => !!x.e.extraSecondUsed) } };
}

/** Scores everyone at once. Players who did not lock in score nothing for the episode. */
export function reveal(room: Room, now: number) {
  if (room.phase !== 'answering' || !room.round) throw new RoomError('Answers are not open.');
  const round = room.round;
  const ep = room.episodes[round.index]!;
  const outcomes: Record<string, Outcome> = {};
  const playing = active(room);
  const individual: Record<string, EpisodeResult> = {};
  const teamOutcome = new Map<number, Outcome>();
  if (room.rules.teams) {
    for (let t = 0; t < room.rules.teams.count; t++) {
      const members = playing.filter(p => p.team === t);
      if (!members.length) continue;
      const { answers, hints } = teamAnswers(room, ep, members);
      const streak = room.teamStreaks[t] ?? 0;
      const result = scoreEpisode(ep, answers, hints, streak);
      room.teamStreaks[t] = result.streak;
      const tookPart = members.some(p => p.connected || round.entries[p.id]?.lockedAt != null);
      const eliminated = room.rules.suddenDeath && tookPart && !result.questions.some(q => q.correct === true);
      teamOutcome.set(t, { result, speedBonus: 0, total: result.total, eliminated, drinks: 0, gives: 0, teamAnswers: answers });
    }
  }
  for (const p of playing) {
    const entry = round.entries[p.id];
    const locked = entry?.lockedAt != null;
    const result = scoreEpisode(ep, locked ? entry!.answers : {}, { era: entry?.eraUsed ?? false, competition: !!entry?.competitionUsed, extraSecond: !!entry?.extraSecondUsed }, p.streak);
    let speedBonus = 0;
    if (locked && round.deadline !== null && room.rules.speedBonus > 0 && result.total > 0) {
      const left = Math.max(0, round.deadline - entry!.lockedAt!) / (round.deadline - round.startedAt);
      speedBonus = Math.round(result.total * room.rules.speedBonus * left);
    }
    const total = result.total + speedBonus;
    // Out only if they took part: a phone that dropped does not knock its player out.
    const eliminated = room.rules.suddenDeath && (locked || p.connected) && !result.questions.some(q => q.correct === true);
    individual[p.id] = result;
    const team = p.team !== null ? teamOutcome.get(p.team) : undefined;
    outcomes[p.id] = team ? { ...team } : { result, speedBonus, total, eliminated, drinks: 0, gives: 0 };
  }
  if (room.rules.pub && playing.length) {
    const low = Math.min(...playing.map(p => outcomes[p.id]!.total));
    // Players, or teams, that compete this episode.
    const sides = new Set(playing.map(p => (room.rules.teams ? `t${p.team}` : p.id)));
    for (const p of playing) {
      const o = outcomes[p.id]!;
      if (o.total === low && sides.size > 1) o.drinks = room.rules.pub.loserSips;
      if (o.result.perfect) o.gives = room.rules.pub.perfectGives;
    }
  }
  const points: Record<string, number> = {};
  for (const p of playing) {
    const o = outcomes[p.id]!;
    p.score += o.total;
    p.streak = o.result.streak;
    p.bestStreak = Math.max(p.bestStreak, p.streak);
    p.owes += o.drinks;
    p.gives += o.gives;
    if (o.eliminated) p.eliminated = true;
    points[p.id] = o.total;
  }
  room.history.push(points);
  if (room.rules.teams) {
    for (const [t, o] of teamOutcome) room.teamScores[t] = (room.teamScores[t] ?? 0) + o.total;
  }
  // Calibration counts every player's own answers, also in team games.
  const stats: Record<string, [number, number]> = {};
  for (const r of Object.values(individual)) for (const q of r.questions) {
    if (q.correct === null) continue;
    const t = (stats[q.questionId] ??= [0, 0]);
    t[0]++;
    if (q.correct) t[1]++;
  }
  room.stats.push(stats);
  round.outcomes = outcomes;
  round.revealedAt = now;
  room.phase = 'reveal';
}

/** Drinking the owed sips, or paying points to skip them. */
export function settleSips(room: Room, playerId: string, skip: boolean) {
  const p = findPlayer(room, playerId);
  if (!room.rules.pub || p.owes === 0) return;
  if (skip) p.score -= room.rules.pub.skipCost * p.owes;
  else p.drank += p.owes;
  p.owes = 0;
}

/** Moves on after a reveal. The game ends after the last episode, or when sudden death leaves one player or none. */
export function next(room: Room, now: number) {
  if (room.phase !== 'reveal' || !room.round) throw new RoomError('Reveal the episode first.');
  const last = room.round.index + 1 >= room.episodes.length;
  const sides = (players: Player[]) => new Set(players.map(p => (room.rules.teams ? `t${p.team}` : p.id))).size;
  const standing = sides(active(room));
  const decided = room.rules.suddenDeath && (sides(room.players) > 1 ? standing <= 1 : standing === 0);
  if (last || decided) finish(room, now);
  else startRound(room, room.round.index + 1, now);
}

export function finish(room: Room, now: number) {
  if (room.phase === 'answering') reveal(room, now);
  room.phase = 'final';
  room.finishedAt = now;
}

export function standings(room: Room): Player[] {
  return [...room.players].sort((a, b) => Number(a.eliminated) - Number(b.eliminated) || b.score - a.score || a.joinedAt - b.joinedAt);
}

// ---------- What each screen sees ----------

export interface PublicTeam { index: number; name: string; score: number; members: string[] }

export interface PublicPlayer {
  id: string; name: string; connected: boolean; score: number; streak: number; team: number | null;
  eliminated: boolean; locked: boolean; drank: number; owes: number; gives: number;
}

export interface RoomView {
  code: string;
  pack: { id: string; title: string };
  rules: Rules;
  phase: Phase;
  players: PublicPlayer[];
  /** Teams by score, in team games. */
  teams: PublicTeam[] | null;
  episodeCount: number;
  round: null | {
    index: number;
    deadline: number | null;
    /** Server time when the host paused answering; the timer shows deadline minus this. */
    pausedAt?: number;
    episode: { id: string; eventType: Episode['eventType']; intro?: string; hasEra: boolean; hasCompetition?: boolean; hasGlimpse?: boolean; questions: PublicQuestion[] };
    /** Filled in at the reveal. */
    reveal?: {
      text: string;
      correct: Record<string, string>;
      outcomes: Record<string, Outcome>;
      /** How many players chose each option. */
      picks: Record<string, Record<string, number>>;
    };
  };
  history: Record<string, number>[];
  /** Only on a player's own view. */
  you?: {
    id: string; token: string; hintsLeft: number | null;
    entry: Entry | null;
    /** The text of the episode hints this player used. */
    hints?: { era?: string; competition?: string };
    /** This player's reports on the current episode's questions. */
    reports?: Record<string, ReportReason>;
  };
  host?: boolean;
  serverTime: number;
}

function publicQuestions(ep: Episode): PublicQuestion[] {
  return ep.questions.map(q => ({
    id: q.id, prompt: q.prompt, kind: q.kind, difficulty: q.difficulty,
    ...(q.optional ? { optional: true } : {}), ...(q.allowFiftyFifty === false ? { allowFiftyFifty: false } : {}),
    options: q.options.map(o => ({ id: o.id, label: o.label })),
  }));
}

/** The room as one screen sees it. Answers appear only after the reveal. */
export function view(room: Room, who: { host: true } | { playerId: string }, now: number): RoomView {
  const round = room.round;
  const ep = round ? room.episodes[round.index]! : null;
  const revealed = round?.outcomes != null;
  const out: RoomView = {
    code: room.code, pack: room.pack, rules: room.rules, phase: room.phase, episodeCount: room.episodes.length,
    players: standings(room).map(p => ({
      id: p.id, name: p.name, connected: p.connected, score: p.score, streak: p.streak, team: p.team, eliminated: p.eliminated,
      locked: round?.entries[p.id]?.lockedAt != null, drank: p.drank, owes: p.owes, gives: p.gives,
    })),
    teams: room.rules.teams ? Array.from({ length: room.rules.teams.count }, (_, t) => ({
      index: t, name: TEAM_NAMES[t]!, score: room.teamScores[t] ?? 0,
      members: standings(room).filter(p => p.team === t).map(p => p.id),
    })).sort((a, b) => b.score - a.score || a.index - b.index) : null,
    round: round && ep ? {
      index: round.index, deadline: round.deadline, ...(round.pausedAt != null ? { pausedAt: round.pausedAt } : {}),
      episode: { id: ep.id, eventType: ep.eventType, ...(ep.intro ? { intro: ep.intro } : {}), hasEra: !!episodeEra(ep), ...(episodeCompetition(ep) ? { hasCompetition: true } : {}), ...(ep.media.glimpse ? { hasGlimpse: true } : {}), questions: publicQuestions(ep) },
      ...(revealed ? {
        reveal: {
          text: ep.reveal,
          correct: Object.fromEntries(ep.questions.map(q => [q.id, q.options.find(o => o.correct)!.id])),
          outcomes: round.outcomes!,
          picks: Object.fromEntries(ep.questions.map(q => [q.id, Object.fromEntries(q.options.map(o => [o.id,
            Object.values(round.entries).filter(e => e.lockedAt != null && e.answers[q.id]?.optionId === o.id).length]))])),
        },
      } : {}),
    } : null,
    history: room.history,
    serverTime: now,
  };
  if ('host' in who) out.host = true;
  else {
    const p = room.players.find(x => x.id === who.playerId);
    if (p) out.you = {
      id: p.id, token: p.token,
      hintsLeft: room.rules.hintsPerGame === null ? null : Math.max(0, room.rules.hintsPerGame - p.hintsUsed),
      entry: round?.entries[p.id] ?? null,
    };
    const mine = p && round ? Object.entries(room.reports?.[p.id] ?? {}).filter(([k]) => k.startsWith(`${round.index}:`)) : [];
    if (out.you && mine.length) out.you.reports = Object.fromEntries(mine.map(([k, reason]) => [k.slice(k.indexOf(':') + 1), reason]));
    const entry = (p ? round?.entries[p.id] : undefined);
    if (out.you && ep && (entry?.eraUsed || entry?.competitionUsed)) {
      out.you.hints = {
        ...(entry.eraUsed ? { era: episodeEra(ep) } : {}),
        ...(entry.competitionUsed ? { competition: episodeCompetition(ep) } : {}),
      };
    }
  }
  return out;
}
