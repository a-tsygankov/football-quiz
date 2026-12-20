// Football Quiz cloud Worker. Serves the public Quiz Arena, plays published packs
// with the answers kept on the server, signs clip URLs, and accepts packs that
// Clip Studio publishes with its token. Players never reach D1 or R2 directly.

import { episodeEra, validatePack, type Episode, type Pack } from '../../quiz-arena/src/pack.js';
import { scoreEpisode, shuffle, fiftyFiftyRemovals, type Answers } from '../../quiz-arena/src/scoring.js';
import {
  publicFromEpisode, type GameStart, type HintRequest, type LockRequest, type LockResponse, type PublicEpisode,
} from '../../quiz-arena/src/protocol.js';
import { UI_VERSION, BUILD } from './generated/ui-version.js';

const API_VERSION = '0.1.0';
const MEDIA_TTL = 6 * 60 * 60; // seconds a signed clip URL stays valid
const MAX_CLIP = 80 * 1024 * 1024;

export interface Env {
  DB: D1Database;
  CLIPS: R2Bucket;
  ASSETS: Fetcher;
  STUDIO_TOKEN?: string;
  MEDIA_SECRET?: string;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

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
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  let m: RegExpMatchArray | null;

  if (path === '/' ) return Response.redirect(new URL('/quiz/', url).href, 302);
  if (path === '/quiz/version.json') return json({ ui: UI_VERSION, api: API_VERSION, build: BUILD });
  if (path === '/api/health') return json({ status: 'ok', ui: UI_VERSION, api: API_VERSION, build: BUILD });
  if (path === '/quiz/packs.json' && method === 'GET') return json({ packs: await listPacks(env) });
  if (path === '/api/games' && method === 'POST') return json(await startGame(env, await body(request), url));
  if ((m = path.match(/^\/api\/games\/([A-Za-z0-9_-]{16,64})\/episodes\/([a-z0-9][a-z0-9-]{0,63})\/(hint|lock)$/)) && method === 'POST') {
    const [, gameId, episodeId, action] = m as unknown as [string, string, string, string];
    return json(action === 'hint'
      ? await hint(env, gameId, episodeId, await body(request) as HintRequest)
      : await lock(env, gameId, episodeId, await body(request) as LockRequest, url));
  }
  if ((m = path.match(/^\/media\/(clips\/[a-f0-9]{64}\.(?:mp4|webm|jpg|png|webp))$/)) && (method === 'GET' || method === 'HEAD')) {
    return media(request, env, m[1]!, url);
  }
  if (path.startsWith('/api/studio/')) {
    await authorize(request, env);
    if ((m = path.match(/^\/api\/studio\/clips\/([a-f0-9]{64})\.(mp4|webm|jpg|png|webp)$/))) {
      const key = `clips/${m[1]}.${m[2]}`;
      if (method === 'HEAD' || method === 'GET') return new Response(null, { status: (await env.CLIPS.head(key)) ? 200 : 404 });
      if (method === 'PUT') return json(await putClip(request, env, key, m[1]!, m[2]!));
    }
    if ((m = path.match(/^\/api\/studio\/packs\/([a-z0-9][a-z0-9-]{0,63})$/)) && method === 'PUT') {
      return json(await publish(env, m[1]!, await body(request)));
    }
    throw new HttpError(404, 'Not found');
  }
  if (path.startsWith('/api/')) throw new HttpError(404, 'Not found');
  return env.ASSETS.fetch(request);
}

async function body(request: Request): Promise<any> {
  try { return await request.json(); } catch { throw new HttpError(400, 'Send a JSON body.'); }
}

const now = () => new Date().toISOString();
const randomId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data: ArrayBuffer | string) => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));

// ---------- Packs and games ----------

interface PackRow { id: string; title: string; description: string; episodes: string }

async function listPacks(env: Env) {
  const { results } = await env.DB.prepare('SELECT id, title, description, episodes FROM packs ORDER BY title').all<PackRow>();
  const out = [];
  for (const p of results) {
    const refs = JSON.parse(p.episodes) as [string, number][];
    const eps = await loadEpisodes(env, p.id, refs);
    out.push({ id: p.id, title: p.title, description: p.description, episodes: eps.length, questions: eps.reduce((n, e) => n + e.questions.length, 0), origin: 'cloud', mode: 'server' });
  }
  return out;
}

async function loadEpisodes(env: Env, packId: string, refs: [string, number][]): Promise<Episode[]> {
  if (!refs.length) return [];
  const stmt = env.DB.prepare('SELECT data FROM episodes WHERE pack_id = ? AND id = ? AND version = ?');
  const rows = await env.DB.batch<{ data: string }>(refs.map(([id, v]) => stmt.bind(packId, id, v)));
  return rows.map((r, i) => {
    const row = r.results[0];
    if (!row) throw new Error(`Missing episode ${refs[i]![0]} v${refs[i]![1]}`);
    return JSON.parse(row.data) as Episode;
  });
}

/** A deterministic random source per game and question, so a reload shows the same order. */
async function seeded(...parts: string[]) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('|'))));
  let i = 0;
  return () => {
    const v = ((bytes[i % 32]! << 16) | (bytes[(i + 1) % 32]! << 8) | bytes[(i + 2) % 32]!) / 0x1000000;
    i += 3;
    return v;
  };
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
  const pack = await env.DB.prepare('SELECT id, title, description, episodes FROM packs WHERE id = ?').bind(packId).first<PackRow>();
  if (!pack) throw new HttpError(404, 'This pack is not published.');
  const player = String(data.player ?? '').trim().slice(0, 30) || 'Guest';
  const gameId = randomId();
  const refs = JSON.parse(pack.episodes) as [string, number][];
  await env.DB.prepare('INSERT INTO games (id, pack_id, player, episodes, created_at) VALUES (?, ?, ?, ?, ?)').bind(gameId, packId, player, pack.episodes, now()).run();
  const episodes = await loadEpisodes(env, packId, refs);
  return { gameId, pack: { id: pack.id, title: pack.title, episodes: await Promise.all(episodes.map(ep => publicEpisode(env, gameId, ep, url))) } };
}

interface GameRow { id: string; pack_id: string; episodes: string; total: number; streak: number; best_streak: number }
interface PlayRow { hints: string; answers: string | null; result: string | null; version: number }
interface Hints { fiftyFifty?: Record<string, string[]>; era?: boolean }

async function gameEpisode(env: Env, gameId: string, episodeId: string) {
  const game = await env.DB.prepare('SELECT id, pack_id, episodes, total, streak, best_streak FROM games WHERE id = ?').bind(gameId).first<GameRow>();
  if (!game) throw new HttpError(404, 'This game has expired. Start the pack again.');
  const ref = (JSON.parse(game.episodes) as [string, number][]).find(([id]) => id === episodeId);
  if (!ref) throw new HttpError(404, 'This episode is not part of the game.');
  const [episode] = await loadEpisodes(env, game.pack_id, [ref]);
  const play = await env.DB.prepare('SELECT hints, answers, result, version FROM plays WHERE game_id = ? AND episode_id = ?').bind(gameId, episodeId).first<PlayRow>();
  return { game, episode: episode!, version: ref[1], play, hints: JSON.parse(play?.hints ?? '{}') as Hints };
}

async function saveHints(env: Env, gameId: string, episodeId: string, version: number, hints: Hints) {
  await env.DB.prepare(`INSERT INTO plays (game_id, episode_id, version, hints) VALUES (?, ?, ?, ?)
    ON CONFLICT (game_id, episode_id) DO UPDATE SET hints = excluded.hints`).bind(gameId, episodeId, version, JSON.stringify(hints)).run();
}

async function hint(env: Env, gameId: string, episodeId: string, req: HintRequest) {
  const { episode, version, play, hints } = await gameEpisode(env, gameId, episodeId);
  if (play?.result) throw new HttpError(409, 'Answers for this episode are already locked.');
  if (req?.type === 'era') {
    const era = episodeEra(episode);
    if (!era) throw new HttpError(400, 'This episode has no era hint.');
    if (!hints.era) await saveHints(env, gameId, episodeId, version, { ...hints, era: true });
    return { era };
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
  const result = scoreEpisode(episode, answers, !!hints.era, game.streak);
  const total = game.total + result.total;
  const best = Math.max(game.best_streak, result.streak);
  const stat = env.DB.prepare(`INSERT INTO question_stats (pack_id, episode_id, version, question_id, answered, correct) VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT (pack_id, episode_id, version, question_id) DO UPDATE SET answered = answered + 1, correct = correct + excluded.correct`);
  const writes = await env.DB.batch([
    env.DB.prepare(`INSERT INTO plays (game_id, episode_id, version, hints, answers, result, locked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (game_id, episode_id) DO UPDATE SET answers = excluded.answers, result = excluded.result, locked_at = excluded.locked_at
      WHERE plays.result IS NULL`).bind(gameId, episodeId, version, JSON.stringify(hints), JSON.stringify(answers), JSON.stringify(result), now()),
    env.DB.prepare('UPDATE games SET total = ?, streak = ?, best_streak = ? WHERE id = ? AND total = ? AND streak = ?')
      .bind(total, result.streak, best, gameId, game.total, game.streak),
    ...result.questions.filter(r => r.correct !== null).map(r => stat.bind(game.pack_id, episodeId, version, r.questionId, r.correct ? 1 : 0)),
  ]);
  if (!writes[0]!.meta.changes || !writes[1]!.meta.changes) throw new HttpError(409, 'This episode was locked twice at once. Reload the game.');
  return { result, correct, reveal: episode.reveal, original, total, streak: result.streak, bestStreak: best };
}

// ---------- Media ----------

async function hmac(env: Env, message: string) {
  if (!env.MEDIA_SECRET) throw new HttpError(503, 'The server is missing MEDIA_SECRET.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.MEDIA_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signedUrl(env: Env, key: string, base: URL) {
  const exp = Math.floor(Date.now() / 1000) + MEDIA_TTL;
  const target = new URL(`/media/${key}`, base);
  target.searchParams.set('exp', String(exp));
  target.searchParams.set('sig', await hmac(env, `${key}|${exp}`));
  return target.pathname + target.search;
}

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
  if (size > MAX_CLIP) throw new HttpError(413, 'Clips over 80 MB are not accepted.');
  const data = await request.arrayBuffer();
  if (data.byteLength > MAX_CLIP) throw new HttpError(413, 'Clips over 80 MB are not accepted.');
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
  if (problems.length) throw new HttpError(400, `The pack is not valid: ${problems.slice(0, 5).join('; ')}`);
  const pack = data as Pack;
  if (pack.id !== packId) throw new HttpError(400, 'The pack id does not match the address.');
  for (const ep of pack.episodes) {
    for (const key of [ep.media.redacted, ep.media.original, ep.media.poster].filter(Boolean) as string[]) {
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
    const latest = await env.DB.prepare('SELECT version, hash FROM episodes WHERE pack_id = ? AND id = ? ORDER BY version DESC LIMIT 1').bind(packId, ep.id).first<{ version: number; hash: string }>();
    const changed = !latest || latest.hash !== hash;
    const version = changed ? (latest?.version ?? 0) + 1 : latest!.version;
    if (changed) statements.push(env.DB.prepare('INSERT INTO episodes (pack_id, id, version, hash, data, published_at) VALUES (?, ?, ?, ?, ?, ?)').bind(packId, ep.id, version, hash, text, at));
    refs.push([ep.id, version]);
    status.push({ id: ep.id, version, changed });
  }
  statements.push(env.DB.prepare(`INSERT INTO packs (id, title, description, language, episodes, published_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET title = excluded.title, description = excluded.description, language = excluded.language, episodes = excluded.episodes, published_at = excluded.published_at`)
    .bind(packId, pack.title, pack.description ?? '', pack.language ?? null, JSON.stringify(refs), at));
  await env.DB.batch(statements);
  return { pack: packId, episodes: status, publishedAt: at };
}
