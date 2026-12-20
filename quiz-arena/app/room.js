// The party-game rules: one room, a shared screen run by the host, and phones as controllers.
// Pure state transitions with no I/O, so the cloud's Durable Object (cloud/src/room.ts) and the
// tests run the same code. Every function takes `now` in milliseconds.
import { episodeCompetition, episodeEra } from './pack.js';
import { canLock, fiftyFiftyRemovals, scoreEpisode } from './scoring.js';
import { REPORT_REASONS } from './protocol.js';
export const PRESET_IDS = ['classic', 'blitz', 'teams', 'suddenDeath', 'pub'];
export const TEAM_NAMES = ['Red', 'Blue', 'Green', 'Yellow'];
export const PRESETS = {
    classic: { preset: 'classic', timer: null, speedBonus: 0, hintsPerGame: null, suddenDeath: false, pub: null, teams: null },
    blitz: { preset: 'blitz', timer: 45, speedBonus: 0.2, hintsPerGame: 1, suddenDeath: false, pub: null, teams: null },
    teams: { preset: 'teams', timer: null, speedBonus: 0, hintsPerGame: null, suddenDeath: false, pub: null, teams: { count: 2, captain: false } },
    suddenDeath: { preset: 'suddenDeath', timer: null, speedBonus: 0, hintsPerGame: null, suddenDeath: true, pub: null, teams: null },
    pub: { preset: 'pub', timer: null, speedBonus: 0, hintsPerGame: null, suddenDeath: false, pub: { softDrinks: false, loserSips: 1, perfectGives: 2, skipCost: 100 }, teams: null },
};
export const PRESET_LABELS = {
    classic: 'Classic', blitz: 'Blitz', teams: 'Teams', suddenDeath: 'Sudden death', pub: 'Pub rules',
};
export const MAX_PLAYERS = 16;
export const NAME_MAX = 24;
export class RoomError extends Error {
}
const clampInt = (v, min, max, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
/**
 * Builds rules from what the host sent: a preset plus any numbers they changed.
 * Pub rules need `adultsConfirmed`, or soft drinks.
 */
export function rulesFrom(input) {
    const d = (typeof input === 'object' && input !== null ? input : {});
    const preset = PRESET_IDS.includes(d.preset) ? d.preset : 'classic';
    const base = PRESETS[preset];
    const timer = d.timer === undefined ? base.timer : d.timer === null || d.timer === 0 ? null : clampInt(d.timer, 10, 600, 45);
    const speedBonus = timer === null ? 0 : d.speedBonus === undefined ? base.speedBonus : Math.min(1, Math.max(0, Number(d.speedBonus) || 0));
    const hintsPerGame = d.hintsPerGame === undefined ? base.hintsPerGame : d.hintsPerGame === null ? null : clampInt(d.hintsPerGame, 0, 50, 1);
    const suddenDeath = d.suddenDeath === undefined ? base.suddenDeath : d.suddenDeath === true;
    let pub = null;
    const wantsPub = d.pub === undefined ? base.pub !== null : d.pub !== null && d.pub !== false;
    if (wantsPub) {
        const p = (typeof d.pub === 'object' && d.pub !== null ? d.pub : {});
        const softDrinks = p.softDrinks === true;
        if (!softDrinks && d.adultsConfirmed !== true)
            throw new RoomError('Pub rules with alcohol need everyone to be 18 or older. Confirm that, or choose soft drinks.');
        const pb = PRESETS.pub.pub;
        pub = {
            softDrinks,
            loserSips: clampInt(p.loserSips ?? pb.loserSips, 1, 5, pb.loserSips),
            perfectGives: clampInt(p.perfectGives ?? pb.perfectGives, 0, 5, pb.perfectGives),
            skipCost: clampInt(p.skipCost ?? pb.skipCost, 0, 1000, pb.skipCost),
        };
    }
    let teams = null;
    const wantsTeams = d.teams === undefined ? base.teams !== null : d.teams !== null && d.teams !== false;
    if (wantsTeams) {
        const t = (typeof d.teams === 'object' && d.teams !== null ? d.teams : {});
        teams = { count: clampInt(t.count ?? 2, 2, TEAM_NAMES.length, 2), captain: t.captain === true };
    }
    // A speed bonus rewards one player's speed; it does not fit a team answer.
    return { preset, timer, speedBonus: teams ? 0 : speedBonus, hintsPerGame, suddenDeath, pub, teams };
}
export function createRoom(init, now) {
    if (!init.episodes.length)
        throw new RoomError('This pack has no episodes.');
    return { ...init, phase: 'lobby', round: null, players: [], history: [], teamScores: [], teamStreaks: [], stats: [], createdAt: now, finishedAt: null };
}
const cleanName = (name) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
const active = (room) => room.players.filter(p => !p.eliminated);
const findPlayer = (room, id) => {
    const p = room.players.find(x => x.id === id);
    if (!p)
        throw new RoomError('You are not in this room.');
    return p;
};
/**
 * Adds a player, or reconnects one. A phone that kept its token gets its seat back;
 * so does anyone using the name of a player who is offline, keeping their score.
 */
export function join(room, data, makeId, now) {
    const token = typeof data.token === 'string' ? data.token : '';
    const byToken = token ? room.players.find(p => p.token === token) : undefined;
    if (byToken) {
        byToken.connected = true;
        return byToken;
    }
    const name = cleanName(data.name);
    if (!name)
        throw new RoomError('Enter your name.');
    const same = room.players.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (same) {
        if (same.connected)
            throw new RoomError(`${same.name} is already playing. Choose another name.`);
        same.connected = true;
        same.token = makeId();
        return same;
    }
    if (room.phase === 'final')
        throw new RoomError('This game has finished.');
    if (room.players.length >= MAX_PLAYERS)
        throw new RoomError(`The room is full (${MAX_PLAYERS} players).`);
    const player = {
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
export function setConnected(room, playerId, connected, now) {
    const p = room.players.find(x => x.id === playerId);
    if (!p)
        return;
    p.connected = connected;
    if (!connected)
        maybeReveal(room, now);
}
export function kick(room, playerId, now) {
    room.players = room.players.filter(p => p.id !== playerId);
    if (room.round)
        delete room.round.entries[playerId];
    maybeReveal(room, now);
}
function startRound(room, index, now) {
    room.phase = 'answering';
    room.round = { index, startedAt: now, deadline: room.rules.timer ? now + room.rules.timer * 1000 : null, entries: {}, outcomes: null, revealedAt: null };
}
export function start(room, now) {
    if (room.phase !== 'lobby')
        throw new RoomError('The game has already started.');
    if (!room.players.length)
        throw new RoomError('Wait for at least one player to join.');
    startRound(room, 0, now);
}
const episode = (room) => {
    if (room.phase !== 'answering' || !room.round)
        throw new RoomError('Answers are closed.');
    if (room.round.pausedAt != null)
        throw new RoomError('The host paused the game. Wait for it to resume.');
    return room.episodes[room.round.index];
};
/** The host stops the clock; players cannot answer or use hints until it resumes. */
export function pause(room, now) {
    if (room.phase !== 'answering' || !room.round)
        throw new RoomError('Only answering can be paused.');
    room.round.pausedAt ??= now;
}
/** Resumes answering; a timer gets back the time it was paused. */
export function resume(room, now) {
    const round = room.round;
    if (room.phase !== 'answering' || !round || round.pausedAt == null)
        return;
    if (round.deadline != null)
        round.deadline += now - round.pausedAt;
    round.pausedAt = null;
    maybeReveal(room, now);
}
/** The host closes answers early: a reveal for whoever has locked in, paused or not. */
export function closeAnswers(room, now) {
    if (room.phase !== 'answering' || !room.round)
        return;
    room.round.pausedAt = null;
    reveal(room, now);
}
/** A player flags a question of the episode just revealed. A second report on the same question replaces the first. */
export function report(room, playerId, questionId, reason) {
    const round = room.round;
    if (!round?.outcomes)
        throw new RoomError('Questions can be reported after the reveal.');
    findPlayer(room, playerId);
    const ep = room.episodes[round.index];
    const q = ep.questions.find(x => x.id === questionId);
    if (!q)
        throw new RoomError('Unknown question.');
    if (!REPORT_REASONS.includes(reason))
        throw new RoomError('Unknown reason.');
    ((room.reports ??= {})[playerId] ??= {})[`${round.index}:${q.id}`] = reason;
    return { episodeId: ep.id, version: room.refs[round.index][1], questionId: q.id, reason: reason };
}
const entryFor = (room, playerId) => {
    const round = room.round;
    return (round.entries[playerId] ??= { answers: {}, eraUsed: false, removed: {}, lockedAt: null });
};
/** Hints are recorded here, so they always cost points. Asking again for the same hint is free. */
export function hint(room, playerId, req, random) {
    const ep = episode(room);
    const player = findPlayer(room, playerId);
    if (player.eliminated)
        throw new RoomError('You are out of this game.');
    const entry = entryFor(room, playerId);
    if (entry.lockedAt !== null)
        throw new RoomError('Your answers are locked.');
    const allowance = () => {
        const limit = room.rules.hintsPerGame;
        if (limit !== null && player.hintsUsed >= limit)
            throw new RoomError(limit === 0 ? 'Hints are off in this game.' : `You have used your ${limit === 1 ? 'hint' : `${limit} hints`} for this game.`);
        player.hintsUsed++;
    };
    if (req.type === 'era') {
        const era = episodeEra(ep);
        if (!era)
            throw new RoomError('This episode has no era hint.');
        if (!entry.eraUsed) {
            allowance();
            entry.eraUsed = true;
        }
        return { era };
    }
    if (req.type === 'competition') {
        const competition = episodeCompetition(ep);
        if (!competition)
            throw new RoomError('This episode has no competition hint.');
        if (!entry.competitionUsed) {
            allowance();
            entry.competitionUsed = true;
        }
        return { competition };
    }
    if (req.type === 'extraSecond') {
        if (!ep.media.glimpse)
            throw new RoomError('This episode has no extra second.');
        if (!entry.extraSecondUsed) {
            allowance();
            entry.extraSecondUsed = true;
        }
        return { glimpse: ep.media.glimpse };
    }
    const q = ep.questions.find(x => x.id === req.questionId);
    if (!q)
        throw new RoomError('Unknown question.');
    if (q.allowFiftyFifty === false)
        throw new RoomError('50/50 is not allowed on this question.');
    if (!entry.removed[q.id]) {
        allowance();
        entry.removed[q.id] = fiftyFiftyRemovals(q, random);
    }
    return { removed: entry.removed[q.id] };
}
/** Locks a player's answers. When every connected player still in the game has locked, the episode is revealed. */
export function lock(room, playerId, answers, now) {
    const ep = episode(room);
    const player = findPlayer(room, playerId);
    if (player.eliminated)
        throw new RoomError('You are out of this game.');
    const entry = entryFor(room, playerId);
    if (entry.lockedAt !== null)
        return;
    const given = (typeof answers === 'object' && answers !== null ? answers : {});
    const clean = {};
    for (const q of ep.questions) {
        const a = given[q.id];
        if (!a || typeof a.optionId !== 'string')
            continue;
        if (!q.options.some(o => o.id === a.optionId))
            throw new RoomError('Unknown option.');
        if (entry.removed[q.id]?.includes(a.optionId))
            throw new RoomError('That option was removed by 50/50.');
        clean[q.id] = { optionId: a.optionId, ...(entry.removed[q.id] ? { fiftyFifty: true } : {}), ...(a.double === true ? { double: true } : {}) };
    }
    if (!canLock(ep, clean))
        throw new RoomError('Answer every required question first.');
    entry.answers = clean;
    entry.lockedAt = now;
    maybeReveal(room, now);
}
/** The players the reveal waits for. */
export function waitingFor(room) {
    if (room.phase !== 'answering' || !room.round)
        return [];
    return active(room).filter(p => p.connected && room.round.entries[p.id]?.lockedAt == null);
}
function maybeReveal(room, now) {
    if (room.phase === 'answering' && room.round?.pausedAt == null && active(room).some(p => p.connected) && waitingFor(room).length === 0)
        reveal(room, now);
}
/** Called on a timer: reveals once the deadline passes. */
export function tick(room, now) {
    if (room.phase === 'answering' && room.round?.pausedAt == null && room.round?.deadline != null && now >= room.round.deadline)
        reveal(room, now);
}
/**
 * A team's answer to each question: the captain's when the rules say so and the captain
 * locked in, otherwise the most-voted option, ties going to whoever locked in first.
 * A hint counts if a member who chose that option used it; double or nothing counts if
 * most of those members asked for it.
 */
export function teamAnswers(room, ep, members) {
    const entries = members
        .map(p => ({ p, e: room.round.entries[p.id] }))
        .filter((x) => x.e?.lockedAt != null)
        .sort((a, b) => a.e.lockedAt - b.e.lockedAt || a.p.joinedAt - b.p.joinedAt);
    const captain = [...members].sort((a, b) => a.joinedAt - b.joinedAt)[0];
    const answers = {};
    for (const q of ep.questions) {
        const votes = entries.filter(x => x.e.answers[q.id]?.optionId);
        if (!votes.length)
            continue;
        let chosen;
        const fromCaptain = room.rules.teams?.captain ? votes.find(x => x.p.id === captain?.id) : undefined;
        if (fromCaptain)
            chosen = fromCaptain.e.answers[q.id].optionId;
        else {
            const count = new Map();
            for (const v of votes)
                count.set(v.e.answers[q.id].optionId, (count.get(v.e.answers[q.id].optionId) ?? 0) + 1);
            const best = Math.max(...count.values());
            chosen = votes.find(v => count.get(v.e.answers[q.id].optionId) === best).e.answers[q.id].optionId;
        }
        const backers = votes.filter(v => v.e.answers[q.id].optionId === chosen);
        answers[q.id] = {
            optionId: chosen,
            ...(backers.some(v => v.e.answers[q.id].fiftyFifty) ? { fiftyFifty: true } : {}),
            ...(backers.filter(v => v.e.answers[q.id].double).length * 2 > backers.length ? { double: true } : {}),
        };
    }
    return { answers, hints: { era: entries.some(x => x.e.eraUsed), competition: entries.some(x => !!x.e.competitionUsed), extraSecond: entries.some(x => !!x.e.extraSecondUsed) } };
}
/** Scores everyone at once. Players who did not lock in score nothing for the episode. */
export function reveal(room, now) {
    if (room.phase !== 'answering' || !room.round)
        throw new RoomError('Answers are not open.');
    const round = room.round;
    const ep = room.episodes[round.index];
    const outcomes = {};
    const playing = active(room);
    const individual = {};
    const teamOutcome = new Map();
    if (room.rules.teams) {
        for (let t = 0; t < room.rules.teams.count; t++) {
            const members = playing.filter(p => p.team === t);
            if (!members.length)
                continue;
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
        const result = scoreEpisode(ep, locked ? entry.answers : {}, { era: entry?.eraUsed ?? false, competition: !!entry?.competitionUsed, extraSecond: !!entry?.extraSecondUsed }, p.streak);
        let speedBonus = 0;
        if (locked && round.deadline !== null && room.rules.speedBonus > 0 && result.total > 0) {
            const left = Math.max(0, round.deadline - entry.lockedAt) / (round.deadline - round.startedAt);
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
        const low = Math.min(...playing.map(p => outcomes[p.id].total));
        // Players, or teams, that compete this episode.
        const sides = new Set(playing.map(p => (room.rules.teams ? `t${p.team}` : p.id)));
        for (const p of playing) {
            const o = outcomes[p.id];
            if (o.total === low && sides.size > 1)
                o.drinks = room.rules.pub.loserSips;
            if (o.result.perfect)
                o.gives = room.rules.pub.perfectGives;
        }
    }
    const points = {};
    for (const p of playing) {
        const o = outcomes[p.id];
        p.score += o.total;
        p.streak = o.result.streak;
        p.bestStreak = Math.max(p.bestStreak, p.streak);
        p.owes += o.drinks;
        p.gives += o.gives;
        if (o.eliminated)
            p.eliminated = true;
        points[p.id] = o.total;
    }
    room.history.push(points);
    if (room.rules.teams) {
        for (const [t, o] of teamOutcome)
            room.teamScores[t] = (room.teamScores[t] ?? 0) + o.total;
    }
    // Calibration counts every player's own answers, also in team games.
    const stats = {};
    for (const r of Object.values(individual))
        for (const q of r.questions) {
            if (q.correct === null)
                continue;
            const t = (stats[q.questionId] ??= [0, 0]);
            t[0]++;
            if (q.correct)
                t[1]++;
        }
    room.stats.push(stats);
    round.outcomes = outcomes;
    round.revealedAt = now;
    room.phase = 'reveal';
}
/** Drinking the owed sips, or paying points to skip them. */
export function settleSips(room, playerId, skip) {
    const p = findPlayer(room, playerId);
    if (!room.rules.pub || p.owes === 0)
        return;
    if (skip)
        p.score -= room.rules.pub.skipCost * p.owes;
    else
        p.drank += p.owes;
    p.owes = 0;
}
/** Moves on after a reveal. The game ends after the last episode, or when sudden death leaves one player or none. */
export function next(room, now) {
    if (room.phase !== 'reveal' || !room.round)
        throw new RoomError('Reveal the episode first.');
    const last = room.round.index + 1 >= room.episodes.length;
    const sides = (players) => new Set(players.map(p => (room.rules.teams ? `t${p.team}` : p.id))).size;
    const standing = sides(active(room));
    const decided = room.rules.suddenDeath && (sides(room.players) > 1 ? standing <= 1 : standing === 0);
    if (last || decided)
        finish(room, now);
    else
        startRound(room, room.round.index + 1, now);
}
export function finish(room, now) {
    if (room.phase === 'answering')
        reveal(room, now);
    room.phase = 'final';
    room.finishedAt = now;
}
export function standings(room) {
    return [...room.players].sort((a, b) => Number(a.eliminated) - Number(b.eliminated) || b.score - a.score || a.joinedAt - b.joinedAt);
}
function publicQuestions(ep) {
    return ep.questions.map(q => ({
        id: q.id, prompt: q.prompt, kind: q.kind, difficulty: q.difficulty,
        ...(q.optional ? { optional: true } : {}), ...(q.allowFiftyFifty === false ? { allowFiftyFifty: false } : {}),
        options: q.options.map(o => ({ id: o.id, label: o.label })),
    }));
}
/** The room as one screen sees it. Answers appear only after the reveal. */
export function view(room, who, now) {
    const round = room.round;
    const ep = round ? room.episodes[round.index] : null;
    const revealed = round?.outcomes != null;
    const out = {
        code: room.code, pack: room.pack, rules: room.rules, phase: room.phase, episodeCount: room.episodes.length,
        players: standings(room).map(p => ({
            id: p.id, name: p.name, connected: p.connected, score: p.score, streak: p.streak, team: p.team, eliminated: p.eliminated,
            locked: round?.entries[p.id]?.lockedAt != null, drank: p.drank, owes: p.owes, gives: p.gives,
        })),
        teams: room.rules.teams ? Array.from({ length: room.rules.teams.count }, (_, t) => ({
            index: t, name: TEAM_NAMES[t], score: room.teamScores[t] ?? 0,
            members: standings(room).filter(p => p.team === t).map(p => p.id),
        })).sort((a, b) => b.score - a.score || a.index - b.index) : null,
        round: round && ep ? {
            index: round.index, deadline: round.deadline, ...(round.pausedAt != null ? { pausedAt: round.pausedAt } : {}),
            episode: { id: ep.id, eventType: ep.eventType, ...(ep.intro ? { intro: ep.intro } : {}), hasEra: !!episodeEra(ep), ...(episodeCompetition(ep) ? { hasCompetition: true } : {}), ...(ep.media.glimpse ? { hasGlimpse: true } : {}), questions: publicQuestions(ep) },
            ...(revealed ? {
                reveal: {
                    text: ep.reveal,
                    correct: Object.fromEntries(ep.questions.map(q => [q.id, q.options.find(o => o.correct).id])),
                    outcomes: round.outcomes,
                    picks: Object.fromEntries(ep.questions.map(q => [q.id, Object.fromEntries(q.options.map(o => [o.id,
                            Object.values(round.entries).filter(e => e.lockedAt != null && e.answers[q.id]?.optionId === o.id).length]))])),
                },
            } : {}),
        } : null,
        history: room.history,
        serverTime: now,
    };
    if ('host' in who)
        out.host = true;
    else {
        const p = room.players.find(x => x.id === who.playerId);
        if (p)
            out.you = {
                id: p.id, token: p.token,
                hintsLeft: room.rules.hintsPerGame === null ? null : Math.max(0, room.rules.hintsPerGame - p.hintsUsed),
                entry: round?.entries[p.id] ?? null,
            };
        const mine = p && round ? Object.entries(room.reports?.[p.id] ?? {}).filter(([k]) => k.startsWith(`${round.index}:`)) : [];
        if (out.you && mine.length)
            out.you.reports = Object.fromEntries(mine.map(([k, reason]) => [k.slice(k.indexOf(':') + 1), reason]));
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
