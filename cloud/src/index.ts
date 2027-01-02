// Football Quiz cloud Worker. Serves the public Quiz Arena, plays published packs
// with the answers kept on the server, signs clip URLs, and accepts packs that
// Clip Studio publishes with its token. Players never reach D1 or R2 directly.

import { episodeCompetition, episodeEra, validatePack, type Episode, type Pack } from '../../quiz-arena/src/pack.js';
import { scoreEpisode, shuffle, fiftyFiftyRemovals, type Answers } from '../../quiz-arena/src/scoring.js';
import {
  publicFromEpisode, type GameStart, type HintRequest, type LockRequest, type LockResponse, type PublicEpisode,
  REPORT_REASONS, type ReportReason, type ReportRequest,
} from '../../quiz-arena/src/protocol.js';
import qrcode from 'qrcode-generator';
import { rulesFrom, RoomError } from '../../quiz-arena/src/room.js';
import { UI_VERSION, BUILD } from './generated/ui-version.js';
import { nightlyReview, pulledQuestions, withoutPulled } from './review.js';
import { SCHEMA_VERSION, type Env, HttpError, json, now, randomId, sha256, loadEpisodes, packProblems, seeded, signedUrl, hmac } from './lib.js';
import { importWorkRoute, purgeImports } from './imports.js';
import { approveLogin } from './logins.js';
import { studioRoute } from './studio.js';
export { Room } from './room.js';
export type { Env } from './lib.js';

const API_VERSION = '0.18.0';
const MAX_CLIP = 80 * 1024 * 1024;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server. Try again.' }, 500);
    }
  },
  /** The nightly question review and the clean-up of imported links (Cron Trigger in wrangler.jsonc). */
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(nightlyReview(env).then(r => console.log('question review', JSON.stringify(r))));
    ctx.waitUntil(purgeImports(env).then(n => console.log('expired link imports', n)));
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  let m: RegExpMatchArray | null;

  if (path === '/' ) return Response.redirect(new URL('/quiz/', url).href, 302);
  if (path === '/quiz/version.json') return json({ ui: UI_VERSION, api: API_VERSION, build: BUILD });
  if (path === '/api/health') {
    // The applied schema comes from the quiz's own version table, so a deploy can check its migrations ran.
    const applied = await env.DB.prepare('SELECT MAX(version) AS v FROM quiz_schema_migrations').first<{ v: number | null }>().then(r => r?.v ?? null, () => null);
    return json({ status: 'ok', ui: UI_VERSION, api: API_VERSION, build: BUILD, schema: { expected: SCHEMA_VERSION, applied } });
  }
  if (path === '/quiz/qr.svg' && method === 'GET') {
    // Only this site's own quiz address, so the route cannot be used as a general QR generator.
    return new Response(qrSvg(new URL('/quiz/', url).href), { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' } });
  }
  if (path === '/quiz/packs.json' && method === 'GET') return json({ packs: await listPacks(env) });
  if (path === '/api/games' && method === 'POST') return json(await startGame(env, await body(request), url));
  if ((m = path.match(/^\/api\/games\/([A-Za-z0-9_-]{16,64})\/episodes\/([a-z0-9][a-z0-9-]{0,63})\/(hint|lock|report)$/)) && method === 'POST') {
    const [, gameId, episodeId, action] = m as unknown as [string, string, string, string];
    if (action === 'report') return json(await report(env, gameId, episodeId, await body(request) as ReportRequest));
    return json(action === 'hint'
      ? await hint(env, gameId, episodeId, await body(request) as HintRequest, url)
      : await lock(env, gameId, episodeId, await body(request) as LockRequest, url));
  }
  if ((m = path.match(/^\/media\/(clips\/[a-f0-9]{64}\.(?:mp4|webm|jpg|png|webp))$/)) && (method === 'GET' || method === 'HEAD')) {
    return media(request, env, m[1]!, url);
  }
  if (path === '/api/rooms' && method === 'POST') return json(await createRoom(env, await body(request), url));
  if (path === '/api/rooms/recent' && method === 'GET') return json({ rooms: await recentRooms(env) });
  if ((m = path.match(/^\/api\/rooms\/([A-Za-z]{4})\/(ws|qr\.svg)$/)) && method === 'GET') {
    const code = m[1]!.toUpperCase();
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
    if (m[2] === 'ws') return stub.fetch(request);
    if (!(await stub.exists())) throw new HttpError(404, 'This room does not exist.');
    return new Response(qrSvg(joinUrl(url, code)), { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' } });
  }
  if (path.startsWith('/api/studio/')) {
    await authorize(request, env);
    if ((m = path.match(/^\/api\/studio\/clips\/([a-f0-9]{64})\.(mp4|webm|jpg|png|webp)$/))) {
      const key = `clips/${m[1]}.${m[2]}`;
      if (method === 'HEAD' || method === 'GET') return new Response(null, { status: (await env.CLIPS.head(key)) ? 200 : 404 });
      if (method === 'PUT') return json(await putClip(request, env, key, m[1]!, m[2]!));
    }
    if (path === '/api/studio/review' && method === 'POST') return json(await nightlyReview(env));
    if ((m = path.match(/^\/api\/studio\/packs\/([a-z0-9][a-z0-9-]{0,63})\/stats$/)) && method === 'GET') {
      return json(await packStats(env, m[1]!));
    }
    if ((m = path.match(/^\/api\/studio\/packs\/([a-z0-9][a-z0-9-]{0,63})$/)) && method === 'PUT') {
      return json(await publish(env, m[1]!, await body(request)));
    }
    if (path === '/api/studio/session/approve' && method === 'POST') return json(await approveLogin(env, (await body(request))?.code));
    const work = await importWorkRoute(request, env, url, () => body(request));
    if (work) return work;
    throw new HttpError(404, 'Not found');
  }
  const studio = await studioRoute(request, env, url, { publish, packStats, putClip, timingSafeEqual });
  if (studio) return studio;
  if (path.startsWith('/api/')) throw new HttpError(404, 'Not found');
  return env.ASSETS.fetch(request);
}

async function body(request: Request): Promise<any> {
  try { return await request.json(); } catch { throw new HttpError(400, 'Send a JSON body.'); }
}

// ---------- Packs and games ----------

interface PackRow { id: string; title: string; description: string; episodes: string }

async function listPacks(env: Env) {
  const { results } = await env.DB.prepare('SELECT id, title, description, episodes FROM quiz_packs ORDER BY title').all<PackRow>();
  const out = [];
  for (const p of results) {
    const refs = JSON.parse(p.episodes) as [string, number][];
    const eps = await loadEpisodes(env, p.id, refs);
    out.push({ id: p.id, title: p.title, description: p.description, episodes: eps.length, questions: eps.reduce((n, e) => n + e.questions.length, 0), origin: 'cloud', mode: 'server' });
  }
  return out;
}

async function publicEpisode(env: Env, gameId: string, ep: Episode, url: URL): Promise<PublicEpisode> {
  const pub = publicFromEpisode(ep, !!episodeEra(ep), {
    redacted: await signedUrl(env, ep.media.redacted, url),
    ...(ep.media.poster ? { poster: await signedUrl(env, ep.media.poster, url) } : {}),
  });
  for (const q of pub.questions) q.options = shuffle(q.options, await seeded(gameId, ep.id, q.id));
  return pub;
}

async function startGame(env: Env, data: { packId?: unknown; player?: unknown }, url: URL): Promise<GameStart> {
  const packId = String(data.packId ?? '');
  const pack = await env.DB.prepare('SELECT id, title, description, episodes FROM quiz_packs WHERE id = ?').bind(packId).first<PackRow>();
  if (!pack) throw new HttpError(404, 'This pack is not published.');
  const player = String(data.player ?? '').trim().slice(0, 30) || 'Guest';
  const gameId = randomId();
  const refs = JSON.parse(pack.episodes) as [string, number][];
  const pulled = await pulledQuestions(env, packId, refs);
  await env.DB.prepare('INSERT INTO quiz_games (id, pack_id, player, episodes, pulled, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(gameId, packId, player, pack.episodes, JSON.stringify(pulled), now()).run();
  const episodes = (await loadEpisodes(env, packId, refs)).map(ep => withoutPulled(ep, pulled[ep.id]));
  return { gameId, pack: { id: pack.id, title: pack.title, episodes: await Promise.all(episodes.map(ep => publicEpisode(env, gameId, ep, url))) } };
}

interface GameRow { id: string; pack_id: string; episodes: string; pulled: string; total: number; streak: number; best_streak: number }
interface PlayRow { hints: string; answers: string | null; result: string | null; version: number }
interface Hints { fiftyFifty?: Record<string, string[]>; era?: boolean; competition?: boolean; extraSecond?: boolean }

async function gameEpisode(env: Env, gameId: string, episodeId: string) {
  const game = await env.DB.prepare('SELECT id, pack_id, episodes, pulled, total, streak, best_streak FROM quiz_games WHERE id = ?').bind(gameId).first<GameRow>();
  if (!game) throw new HttpError(404, 'This game has expired. Start the pack again.');
  const ref = (JSON.parse(game.episodes) as [string, number][]).find(([id]) => id === episodeId);
  if (!ref) throw new HttpError(404, 'This episode is not part of the game.');
  // The questions pulled when the game started stay out for the whole game.
  const episode = withoutPulled((await loadEpisodes(env, game.pack_id, [ref]))[0]!, (JSON.parse(game.pulled) as Record<string, string[]>)[episodeId]);
  const play = await env.DB.prepare('SELECT hints, answers, result, version FROM quiz_plays WHERE game_id = ? AND episode_id = ?').bind(gameId, episodeId).first<PlayRow>();
  return { game, episode, version: ref[1], play, hints: JSON.parse(play?.hints ?? '{}') as Hints };
}

async function saveHints(env: Env, gameId: string, episodeId: string, version: number, hints: Hints) {
  await env.DB.prepare(`INSERT INTO quiz_plays (game_id, episode_id, version, hints) VALUES (?, ?, ?, ?)
    ON CONFLICT (game_id, episode_id) DO UPDATE SET hints = excluded.hints`).bind(gameId, episodeId, version, JSON.stringify(hints)).run();
}

async function hint(env: Env, gameId: string, episodeId: string, req: HintRequest, url: URL) {
  const { episode, version, play, hints } = await gameEpisode(env, gameId, episodeId);
  if (play?.result) throw new HttpError(409, 'Answers for this episode are already locked.');
  if (req?.type === 'era') {
    const era = episodeEra(episode);
    if (!era) throw new HttpError(400, 'This episode has no era hint.');
    if (!hints.era) await saveHints(env, gameId, episodeId, version, { ...hints, era: true });
    return { era };
  }
  if (req?.type === 'competition') {
    const competition = episodeCompetition(episode);
    if (!competition) throw new HttpError(400, 'This episode has no competition hint.');
    if (!hints.competition) await saveHints(env, gameId, episodeId, version, { ...hints, competition: true });
    return { competition };
  }
  if (req?.type === 'extraSecond') {
    if (!episode.media.glimpse) throw new HttpError(400, 'This episode has no extra second.');
    if (!hints.extraSecond) await saveHints(env, gameId, episodeId, version, { ...hints, extraSecond: true });
    return { glimpse: await signedUrl(env, episode.media.glimpse, url) };
  }
  if (req?.type === 'fiftyFifty') {
    const q = episode.questions.find(x => x.id === req.questionId);
    if (!q || q.allowFiftyFifty === false) throw new HttpError(400, '50/50 is not available for this question.');
    const done = hints.fiftyFifty?.[q.id];
    if (done) return { removed: done };
    const removed = fiftyFiftyRemovals(q, await seeded(gameId, episodeId, q.id, 'fifty'));
    await saveHints(env, gameId, episodeId, version, { ...hints, fiftyFifty: { ...hints.fiftyFifty, [q.id]: removed } });
    return { removed };
  }
  throw new HttpError(400, 'Unknown hint.');
}

/** A player flags a question after seeing the answer. One report per question and game; a new one replaces it. */
async function report(env: Env, gameId: string, episodeId: string, req: ReportRequest) {
  const { game, episode, version, play } = await gameEpisode(env, gameId, episodeId);
  if (!play?.result) throw new HttpError(409, 'Lock your answers before reporting a question.');
  if (!episode.questions.some(q => q.id === req?.questionId)) throw new HttpError(400, 'Unknown question.');
  if (!REPORT_REASONS.includes(req?.reason)) throw new HttpError(400, 'Unknown reason.');
  await env.DB.prepare(`INSERT INTO quiz_question_reports (game_id, pack_id, episode_id, version, question_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (game_id, episode_id, question_id) DO UPDATE SET reason = excluded.reason, created_at = excluded.created_at`)
    .bind(gameId, game.pack_id, episodeId, version, req.questionId, req.reason, now()).run();
  return { reported: true };
}

async function lock(env: Env, gameId: string, episodeId: string, req: LockRequest, url: URL): Promise<LockResponse> {
  const { game, episode, version, play, hints } = await gameEpisode(env, gameId, episodeId);
  const correct = Object.fromEntries(episode.questions.map(q => [q.id, q.options.find(o => o.correct)!.id]));
  const original = await signedUrl(env, episode.media.original, url);
  if (play?.result) {
    // A repeated lock (a retry after a lost response) returns the stored outcome.
    return { result: JSON.parse(play.result), correct, reveal: episode.reveal, original, total: game.total, streak: game.streak, bestStreak: game.best_streak };
  }
  // Only the server's record of hints counts; double or nothing and the chosen option come from the player.
  const answers: Answers = {};
  for (const q of episode.questions) {
    const a = req?.answers?.[q.id];
    const optionId = typeof a?.optionId === 'string' && q.options.some(o => o.id === a.optionId) ? a.optionId : undefined;
    const removed = hints.fiftyFifty?.[q.id];
    answers[q.id] = {
      ...(optionId && !removed?.includes(optionId) ? { optionId } : {}),
      ...(removed ? { fiftyFifty: true } : {}),
      ...(a?.double === true ? { double: true } : {}),
    };
  }
  if (episode.questions.some(q => !q.optional && !answers[q.id]?.optionId)) throw new HttpError(400, 'Answer every required question first.');
  const result = scoreEpisode(episode, answers, { era: !!hints.era, competition: !!hints.competition, extraSecond: !!hints.extraSecond }, game.streak);
  const total = game.total + result.total;
  const best = Math.max(game.best_streak, result.streak);
  const stat = env.DB.prepare(`INSERT INTO quiz_question_stats (pack_id, episode_id, version, question_id, answered, correct) VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT (pack_id, episode_id, version, question_id) DO UPDATE SET answered = answered + 1, correct = correct + excluded.correct`);
  const writes = await env.DB.batch([
    env.DB.prepare(`INSERT INTO quiz_plays (game_id, episode_id, version, hints, answers, result, locked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (game_id, episode_id) DO UPDATE SET answers = excluded.answers, result = excluded.result, locked_at = excluded.locked_at
      WHERE quiz_plays.result IS NULL`).bind(gameId, episodeId, version, JSON.stringify(hints), JSON.stringify(answers), JSON.stringify(result), now()),
    env.DB.prepare('UPDATE quiz_games SET total = ?, streak = ?, best_streak = ? WHERE id = ? AND total = ? AND streak = ?')
      .bind(total, result.streak, best, gameId, game.total, game.streak),
    ...result.questions.filter(r => r.correct !== null).map(r => stat.bind(game.pack_id, episodeId, version, r.questionId, r.correct ? 1 : 0)),
  ]);
  if (!writes[0]!.meta.changes || !writes[1]!.meta.changes) throw new HttpError(409, 'This episode was locked twice at once. Reload the game.');
  return { result, correct, reveal: episode.reveal, original, total, streak: result.streak, bestStreak: best };
}

// ---------- Difficulty calibration ----------

/** How often each question of the published episode versions was answered and answered right, solo and in rooms. */
async function packStats(env: Env, packId: string) {
  const pack = await env.DB.prepare('SELECT episodes FROM quiz_packs WHERE id = ?').bind(packId).first<{ episodes: string }>();
  if (!pack) throw new HttpError(404, 'This pack is not published.');
  const refs = JSON.parse(pack.episodes) as [string, number][];
  const stmt = env.DB.prepare('SELECT question_id, answered, correct FROM quiz_question_stats WHERE pack_id = ? AND episode_id = ? AND version = ?');
  const rows = refs.length ? await env.DB.batch<{ question_id: string; answered: number; correct: number }>(refs.map(([id, v]) => stmt.bind(packId, id, v))) : [];
  const reportStmt = env.DB.prepare(`SELECT question_id, reason, COUNT(*) AS n FROM quiz_question_reports
    WHERE pack_id = ? AND episode_id = ? AND version = ? GROUP BY question_id, reason`);
  const reported = refs.length ? await env.DB.batch<{ question_id: string; reason: ReportReason; n: number }>(refs.map(([id, v]) => reportStmt.bind(packId, id, v))) : [];
  const reviewStmt = env.DB.prepare('SELECT question_id, suggested, pulled, reviewed_at FROM quiz_question_reviews WHERE pack_id = ? AND episode_id = ? AND version = ?');
  const reviews = refs.length ? await env.DB.batch<{ question_id: string; suggested: number | null; pulled: number; reviewed_at: string }>(refs.map(([id, v]) => reviewStmt.bind(packId, id, v))) : [];
  return {
    episodes: Object.fromEntries(refs.map(([id, version], i) => {
      const questions: Record<string, {
        answered: number; correct: number; reports?: Partial<Record<ReportReason, number>>;
        /** The last nightly review of this version. */
        review?: { suggested: number | null; pulled: boolean; reviewedAt: string };
      }> =
        Object.fromEntries(rows[i]!.results.map(r => [r.question_id, { answered: r.answered, correct: r.correct }]));
      for (const r of reported[i]!.results) {
        const q = (questions[r.question_id] ??= { answered: 0, correct: 0 });
        (q.reports ??= {})[r.reason] = r.n;
      }
      for (const r of reviews[i]!.results) {
        const q = (questions[r.question_id] ??= { answered: 0, correct: 0 });
        q.review = { suggested: r.suggested, pulled: r.pulled === 1, reviewedAt: r.reviewed_at };
      }
      return [id, { version, questions }];
    })),
  };
}

// ---------- Party rooms ----------

/** Room codes skip letters that are easy to confuse (I, O). */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const joinUrl = (url: URL, code: string) => new URL(`/quiz/party?code=${code}`, url).href;

function qrSvg(text: string) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
}

async function createRoom(env: Env, data: { packId?: unknown; rules?: unknown }, url: URL) {
  const packId = String(data.packId ?? '');
  const pack = await env.DB.prepare('SELECT id, title, description, episodes FROM quiz_packs WHERE id = ?').bind(packId).first<PackRow>();
  if (!pack) throw new HttpError(404, 'This pack is not published.');
  let rules;
  try { rules = rulesFrom(data.rules); } catch (e) { if (e instanceof RoomError) throw new HttpError(400, e.message); throw e; }
  const refs = JSON.parse(pack.episodes) as [string, number][];
  const pulled = await pulledQuestions(env, packId, refs);
  const episodes = (await loadEpisodes(env, packId, refs)).map(ep => withoutPulled(ep, pulled[ep.id]));
  const hostToken = randomId();
  for (let attempt = 0; attempt < 8; attempt++) {
    const letters = crypto.getRandomValues(new Uint8Array(4));
    const code = [...letters].map(b => CODE_LETTERS[b % CODE_LETTERS.length]).join('');
    // Everyone in the room sees the same option order, so the shared screen matches the phones.
    const shuffled = await Promise.all(episodes.map(async ep => ({
      ...ep, questions: await Promise.all(ep.questions.map(async q => ({ ...q, options: shuffle(q.options, await seeded(code, ep.id, q.id)) }))),
    })));
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
    if (await stub.init({ code, pack: { id: pack.id, title: pack.title }, episodes: shuffled, refs, rules, hostToken })) {
      return { code, hostToken, joinUrl: joinUrl(url, code), qr: `/api/rooms/${code}/qr.svg`, rules };
    }
  }
  throw new HttpError(503, 'Could not find a free room code. Try again.');
}

async function recentRooms(env: Env) {
  const { results } = await env.DB.prepare('SELECT code, pack_id, preset, players, episodes, finished_at FROM quiz_room_results ORDER BY finished_at DESC LIMIT 20')
    .all<{ code: string; pack_id: string; preset: string; players: string; episodes: number; finished_at: string }>();
  return results.map(r => ({ code: r.code, packId: r.pack_id, preset: r.preset, players: JSON.parse(r.players), episodes: r.episodes, finishedAt: r.finished_at }));
}

// ---------- Media ----------

async function media(request: Request, env: Env, key: string, url: URL) {
  const exp = Number(url.searchParams.get('exp'));
  const sig = url.searchParams.get('sig') ?? '';
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) throw new HttpError(403, 'This clip link has expired. Reload the game.');
  const expected = await hmac(env, `${key}|${exp}`);
  if (!timingSafeEqual(sig, expected)) throw new HttpError(403, 'This clip link is not valid.');
  const range = parseRange(request.headers.get('range'));
  const object = await env.CLIPS.get(key, range ? { range } : {});
  if (!object) throw new HttpError(404, 'Clip not found.');
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'private, max-age=3600');
  if (range && 'body' in object) {
    const r = object.range as { offset: number; length: number };
    headers.set('content-range', `bytes ${r.offset}-${r.offset + r.length - 1}/${object.size}`);
    headers.set('content-length', String(r.length));
    return new Response(request.method === 'HEAD' ? null : object.body, { status: 206, headers });
  }
  headers.set('content-length', String(object.size));
  return new Response(request.method === 'HEAD' || !('body' in object) ? null : object.body, { headers });
}

function parseRange(header: string | null): R2Range | undefined {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return undefined;
  if (!m[1]) return { suffix: Number(m[2]) };
  const offset = Number(m[1]);
  return m[2] ? { offset, length: Number(m[2]) - offset + 1 } : { offset };
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- Studio publishing ----------

async function authorize(request: Request, env: Env) {
  if (!env.STUDIO_TOKEN) throw new HttpError(503, 'Publishing is not set up: the server has no STUDIO_TOKEN.');
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!timingSafeEqual(await sha256(token), await sha256(env.STUDIO_TOKEN))) throw new HttpError(401, 'The studio token is not valid.');
}

const CONTENT_TYPES: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

async function putClip(request: Request, env: Env, key: string, hash: string, ext: string) {
  const size = Number(request.headers.get('content-length') ?? '0');
  if (size > MAX_CLIP) throw new HttpError(413, 'This clip is over 80 MB, the limit. Choose a lower export resolution in Export or trim the clip, then upload again.');
  const data = await request.arrayBuffer();
  if (data.byteLength > MAX_CLIP) throw new HttpError(413, 'This clip is over 80 MB, the limit. Choose a lower export resolution in Export or trim the clip, then upload again.');
  if ((await sha256(data)) !== hash) throw new HttpError(400, 'The clip does not match its name. Upload it again.');
  await env.CLIPS.put(key, data, { httpMetadata: { contentType: CONTENT_TYPES[ext]! } });
  return { key, size: data.byteLength };
}

/**
 * Publishes a pack whose media paths are clip keys already uploaded. Unchanged episodes
 * keep their version; changed ones get a new version, so earlier answers stay tied to
 * what was played. Everything is written in one D1 batch (a transaction).
 */
async function publish(env: Env, packId: string, data: unknown) {
  const problems = validatePack(data);
  if (problems.length) throw new HttpError(400, `The pack is not valid: ${packProblems(data, problems)}`);
  const pack = data as Pack;
  if (pack.id !== packId) throw new HttpError(400, 'The pack id does not match the address.');
  for (const ep of pack.episodes) {
    for (const key of [ep.media.redacted, ep.media.original, ep.media.poster, ep.media.glimpse].filter(Boolean) as string[]) {
      if (!/^clips\/[a-f0-9]{64}\.(mp4|webm|jpg|png|webp)$/.test(key)) throw new HttpError(400, `${ep.id}: media must be uploaded clip keys, not ${key}`);
      if (!(await env.CLIPS.head(key))) throw new HttpError(400, `${ep.id}: ${key} has not been uploaded.`);
    }
  }
  const at = now();
  const statements: D1PreparedStatement[] = [];
  const refs: [string, number][] = [];
  const status: { id: string; version: number; changed: boolean }[] = [];
  for (const ep of pack.episodes) {
    const text = JSON.stringify(ep);
    const hash = await sha256(text);
    const latest = await env.DB.prepare('SELECT version, hash FROM quiz_episodes WHERE pack_id = ? AND id = ? ORDER BY version DESC LIMIT 1').bind(packId, ep.id).first<{ version: number; hash: string }>();
    const changed = !latest || latest.hash !== hash;
    const version = changed ? (latest?.version ?? 0) + 1 : latest!.version;
    if (changed) statements.push(env.DB.prepare('INSERT INTO quiz_episodes (pack_id, id, version, hash, data, published_at) VALUES (?, ?, ?, ?, ?, ?)').bind(packId, ep.id, version, hash, text, at));
    refs.push([ep.id, version]);
    status.push({ id: ep.id, version, changed });
  }
  statements.push(env.DB.prepare(`INSERT INTO quiz_packs (id, title, description, language, episodes, published_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET title = excluded.title, description = excluded.description, language = excluded.language, episodes = excluded.episodes, published_at = excluded.published_at`)
    .bind(packId, pack.title, pack.description ?? '', pack.language ?? null, JSON.stringify(refs), at));
  await env.DB.batch(statements);
  return { pack: packId, episodes: status, publishedAt: at };
}
