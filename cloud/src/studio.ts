// The online Clip Studio. The Worker serves the editor at /studio/ and answers the same
// /quiz/studio/* calls the local service answers, so the editor and its quiz panel run
// unchanged in both places. Video never reaches the Worker until a clip is rendered in
// the browser: episodes are saved into a draft pack in D1 with their clips in R2, and
// publishing a draft makes it playable like a pack published from the local studio.
//
// Signing in exchanges the studio token for an HttpOnly, SameSite=Strict session cookie,
// so the token is typed once and never stored by the page. Changes also need a matching
// Origin header.

import { PACK_FORMAT, PACK_FORMAT_VERSION, validatePack, type Episode, type Pack } from '../../quiz-arena/src/pack.js';
import SEED from '../../quiz-arena/data/entities.json';
import RULES from '../../quiz-arena/rules/distractors.json';
import { aiStatus, suggest, suggestOptions } from './ai.js';
import { EDITOR_VERSION } from './generated/ui-version.js';
import { importRoute } from './imports.js';
import { type Env, HttpError, json, now, sha256, loadEpisodes, packProblems, signedUrl } from './lib.js';
import { finishLogin, startLogin } from './logins.js';
import { Wikidata, foldName, type Entity } from './wikidata.js';

const COOKIE = '__Host-quiz_studio';
const SESSION_DAYS = 30;
const PACK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CLIP_KEY = /^clips\/[a-f0-9]{64}\.(mp4|webm|jpg|png|webp)$/;

export interface StudioDeps {
  publish(env: Env, packId: string, data: unknown): Promise<{ pack: string; episodes: { id: string; version: number; changed: boolean }[]; publishedAt: string }>;
  packStats(env: Env, packId: string): Promise<unknown>;
  putClip(request: Request, env: Env, key: string, hash: string, ext: string): Promise<unknown>;
  timingSafeEqual(a: string, b: string): boolean;
}

/** Answers /studio/* and /quiz/studio/* calls, or returns null for anything else. */
export async function studioRoute(request: Request, env: Env, url: URL, deps: StudioDeps): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method;
  if (path === '/studio') return Response.redirect(new URL('/studio/', url).href, 301);
  if (path === '/studio/editor-version.json') return json({ ui: EDITOR_VERSION });
  // The editor polls the local service for render progress; online it renders in the page.
  if (path.startsWith('/studio/progress/')) return json({ error: 'No server-side jobs online.' }, 404);
  if (!path.startsWith('/quiz/studio/')) return null;

  if (path === '/quiz/studio/session') {
    if (method === 'GET') return json({ configured: !!env.STUDIO_TOKEN, signedIn: await signedIn(request, env) });
    if (method === 'POST') return signIn(request, env, url, deps);
    if (method === 'DELETE') {
      checkOrigin(request, url);
      return json({ signedIn: false }, 200, { 'set-cookie': `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict` });
    }
  }
  // Signing in with a code that the author's computer approves (src/logins.ts).
  if ((path === '/quiz/studio/session/code' || path === '/quiz/studio/session/code/finish') && method === 'POST') {
    checkOrigin(request, url);
    if (!env.STUDIO_TOKEN) throw new HttpError(503, 'Sign-in is not set up: the server has no STUDIO_TOKEN.');
    if (path.endsWith('/code')) return json(await startLogin(env));
    return (await finishLogin(env, (await body(request))?.secret)) ? newSession(env) : json({ signedIn: false });
  }
  await authorize(request, env, url, deps);
  let m: RegExpMatchArray | null;

  const imported = await importRoute(request, env, path, () => body(request));
  if (imported) return imported;
  if (path === '/quiz/studio/cloud' && method === 'GET') return json({ configured: true, url: url.origin, origin: 'cloud', online: true });
  if (path === '/quiz/studio/catalog' && method === 'GET') return json({ entities: await entities(env), rules: RULES, rulesOrigin: 'cloud', cache: 'cloud' });
  if (path === '/quiz/studio/catalog/lookup' && method === 'POST') return json(await lookup(env, await body(request)));
  if (path === '/quiz/studio/ai' && method === 'GET') return json(aiStatus(env));
  if (path === '/quiz/studio/ai/suggest' && method === 'POST') return json(await suggest(env, await body(request)));
  if (path === '/quiz/studio/ai/options' && method === 'POST') return json(await suggestOptions(env, await body(request)));
  if (path === '/quiz/studio/packs' && method === 'GET') return json({ packs: await listDrafts(env), folder: 'cloud' });
  if (path === '/quiz/studio/episodes' && method === 'POST') return json(await saveEpisode(env, await body(request), url));
  if ((m = path.match(/^\/quiz\/studio\/clips\/([a-f0-9]{64})\.(mp4|webm|jpg|png|webp)$/))) {
    const key = `clips/${m[1]}.${m[2]}`;
    if (method === 'HEAD' || method === 'GET') return new Response(null, { status: (await env.CLIPS.head(key)) ? 200 : 404 });
    if (method === 'PUT') return json(await deps.putClip(request, env, key, m[1]!, m[2]!));
  }
  if ((m = path.match(/^\/quiz\/studio\/packs\/([a-z0-9][a-z0-9-]{0,63})(\/publish|\/stats)?$/))) {
    const id = m[1]!;
    if (!m[2] && method === 'GET') return json(await loadDraft(env, id));
    if (m[2] === '/publish' && method === 'POST') return json(await publishDraft(env, id, url, deps));
    if (m[2] === '/stats' && method === 'GET') return json(await deps.packStats(env, id));
  }
  throw new HttpError(404, 'Not found');
}

async function body(request: Request): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  try { return await request.json(); } catch { throw new HttpError(400, 'Send a JSON body.'); }
}

// ---------- Sign-in ----------

async function sign(env: Env, message: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STUDIO_TOKEN!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function cookie(request: Request, name: string) {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
}

/** A session is "<expiry>.<HMAC of it keyed by the studio token>": a new token ends every session. */
async function signedIn(request: Request, env: Env) {
  if (!env.STUDIO_TOKEN) return false;
  const [exp, sig] = cookie(request, COOKIE).split('.');
  if (!exp || !sig || !(Number(exp) > Date.now() / 1000)) return false;
  return sig === (await sign(env, `studio-session|${exp}`));
}

async function signIn(request: Request, env: Env, url: URL, deps: StudioDeps) {
  checkOrigin(request, url);
  if (!env.STUDIO_TOKEN) throw new HttpError(503, 'Sign-in is not set up: the server has no STUDIO_TOKEN.');
  const { token } = await body(request) as { token?: unknown };
  if (!deps.timingSafeEqual(await sha256(String(token ?? '')), await sha256(env.STUDIO_TOKEN))) throw new HttpError(401, 'That studio token is not right.');
  return newSession(env);
}

async function newSession(env: Env) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const value = `${exp}.${await sign(env, `studio-session|${exp}`)}`;
  return json({ signedIn: true }, 200, { 'set-cookie': `${COOKIE}=${value}; Max-Age=${SESSION_DAYS * 86400}; Path=/; HttpOnly; Secure; SameSite=Strict` });
}

/** Changes made with the session cookie must come from this site's own pages. */
function checkOrigin(request: Request, url: URL) {
  if (request.method === 'GET' || request.method === 'HEAD') return;
  if (request.headers.get('origin') !== url.origin) throw new HttpError(403, 'Studio changes must come from this site.');
}

async function authorize(request: Request, env: Env, url: URL, deps: StudioDeps) {
  if (!env.STUDIO_TOKEN) throw new HttpError(503, 'The online studio is not set up: the server has no STUDIO_TOKEN.');
  const bearer = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (bearer) {
    if (!deps.timingSafeEqual(await sha256(bearer), await sha256(env.STUDIO_TOKEN))) throw new HttpError(401, 'The studio token is not valid.');
    return;
  }
  if (!(await signedIn(request, env))) throw new HttpError(401, 'You are not signed in to the studio. Sign in under Quiz questions, then try again.');
  checkOrigin(request, url);
}

// ---------- Catalog ----------

async function cachedEntities(env: Env): Promise<Entity[]> {
  const { results } = await env.DB.prepare('SELECT data FROM quiz_studio_entities').all<{ data: string }>();
  return results.map(r => JSON.parse(r.data) as Entity);
}

/** Seed first, then what Wikidata added: the panel's catalog lets later entries win on the same id. */
async function entities(env: Env): Promise<Entity[]> {
  return [...(SEED.entities as unknown as Entity[]), ...(await cachedEntities(env))];
}

function find(all: Entity[], name: string, kind: string | null) {
  const key = foldName(name);
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i]!;
    if ((!kind || e.type === kind) && [e.name, ...((e.aliases as string[] | undefined) ?? [])].some(n => foldName(n) === key)) return e;
  }
  return null;
}

async function remember(env: Env, found: Entity[]) {
  const byId = new Map(found.map(e => [e.id, e]));
  const known = new Set((await cachedEntities(env)).map(e => e.id));
  const stmt = env.DB.prepare(`INSERT INTO quiz_studio_entities (id, data, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`);
  const at = now();
  if (byId.size) await env.DB.batch([...byId.values()].map(e => stmt.bind(e.id, JSON.stringify(e), at)));
  return [...byId.keys()].filter(id => !known.has(id)).length;
}

async function lookup(env: Env, d: { name?: unknown; type?: unknown; expand?: unknown }, fetcher?: typeof fetch) {
  const name = String(d.name ?? '').trim().slice(0, 120);
  const kind = d.type === 'player' || d.type === 'team' ? d.type : d.type == null ? null : 'bad';
  if (!name || kind === 'bad') throw new HttpError(400, 'Give a player or team name');
  const wiki = new Wikidata(fetcher);
  let entity = find(await entities(env), name, kind);
  let fetched = false;
  if (!entity || (d.expand && !entity.wikidata)) { entity = await wiki.lookup(name, kind); fetched = true; }
  const found: Entity[] = fetched ? [entity] : [];
  if (d.expand && entity.type === 'player') found.push(...await wiki.teammates(entity));
  return { entity, added: found.length ? await remember(env, found) : 0 };
}

// ---------- Draft packs ----------

interface DraftRow { id: string; title: string; description: string; published: string | null }
interface StudioEpisode { sourceTitle?: string; start?: number; end?: number; masks?: unknown[]; [k: string]: unknown }

async function listDrafts(env: Env) {
  const { results: drafts } = await env.DB.prepare(`SELECT p.id, p.title, COUNT(e.id) AS episodes FROM quiz_studio_packs p
    LEFT JOIN quiz_studio_episodes e ON e.pack_id = p.id GROUP BY p.id ORDER BY p.title`).all<{ id: string; title: string; episodes: number }>();
  const { results: published } = await env.DB.prepare('SELECT id, title, episodes FROM quiz_packs ORDER BY title').all<{ id: string; title: string; episodes: string }>();
  const ids = new Set(drafts.map(d => d.id));
  return [...drafts, ...published.filter(p => !ids.has(p.id)).map(p => ({ id: p.id, title: p.title, episodes: (JSON.parse(p.episodes) as unknown[]).length }))]
    .sort((a, b) => a.title.localeCompare(b.title));
}

async function draftPack(env: Env, id: string): Promise<{ pack: Pack; studio: { episodes: Record<string, StudioEpisode>; published?: unknown } } | null> {
  const row = await env.DB.prepare('SELECT id, title, description, published FROM quiz_studio_packs WHERE id = ?').bind(id).first<DraftRow>();
  if (!row) return null;
  const { results } = await env.DB.prepare('SELECT id, data, studio FROM quiz_studio_episodes WHERE pack_id = ? ORDER BY position, id').bind(id).all<{ id: string; data: string; studio: string }>();
  const pack: Pack = {
    format: PACK_FORMAT, formatVersion: PACK_FORMAT_VERSION, id: row.id, title: row.title,
    ...(row.description ? { description: row.description } : {}),
    episodes: results.map(r => JSON.parse(r.data) as Episode),
  };
  return { pack, studio: { episodes: Object.fromEntries(results.map(r => [r.id, JSON.parse(r.studio)])), ...(row.published ? { published: JSON.parse(row.published) } : {}) } };
}

/** A pack published from the local studio has no draft yet: its live episodes are the starting point. */
async function publishedPack(env: Env, id: string): Promise<Pack | null> {
  const row = await env.DB.prepare('SELECT id, title, description, language, episodes FROM quiz_packs WHERE id = ?').bind(id)
    .first<{ id: string; title: string; description: string; language: string | null; episodes: string }>();
  if (!row) return null;
  return {
    format: PACK_FORMAT, formatVersion: PACK_FORMAT_VERSION, id: row.id, title: row.title,
    ...(row.description ? { description: row.description } : {}), ...(row.language ? { language: row.language } : {}),
    episodes: await loadEpisodes(env, id, JSON.parse(row.episodes)),
  };
}

async function loadDraft(env: Env, id: string) {
  const draft = await draftPack(env, id);
  if (draft) return draft;
  const pack = await publishedPack(env, id);
  if (!pack) throw new HttpError(404, 'Pack not found');
  return { pack, studio: { episodes: {} } };
}

async function ensureDraft(env: Env, id: string, title: string, description: string | undefined) {
  const at = now();
  const exists = await env.DB.prepare('SELECT 1 AS x FROM quiz_studio_packs WHERE id = ?').bind(id).first();
  if (exists) {
    await env.DB.prepare('UPDATE quiz_studio_packs SET title = ?, description = COALESCE(?, description), updated_at = ? WHERE id = ?').bind(title, description ?? null, at, id).run();
    return;
  }
  const live = await publishedPack(env, id);
  const stmt = env.DB.prepare('INSERT INTO quiz_studio_episodes (pack_id, id, position, data, studio, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO quiz_studio_packs (id, title, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(id, title, description ?? live?.description ?? '', at, at),
    ...(live?.episodes ?? []).map((ep, i) => stmt.bind(id, ep.id, i, JSON.stringify(ep), '{}', at)),
  ]);
}

const num = (v: unknown, what: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, `Invalid ${what}`);
  return n;
};

/**
 * Saves one episode into a draft pack. The editor renders the clips in the browser and
 * uploads them first (PUT /quiz/studio/clips/<sha256>.mp4); this only checks and records.
 * With check: true it validates without clips, so the designer learns about problems
 * before waiting for a render.
 */
async function saveEpisode(env: Env, d: Record<string, any>, url: URL) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const meta = d.pack ?? {};
  const packId = String(meta.id ?? '');
  if (!PACK_ID.test(packId)) throw new HttpError(400, 'The pack title needs at least one letter or digit from A to Z. Change it beside Pack.');
  const episodeIn = d.episode;
  if (!episodeIn || typeof episodeIn !== 'object' || !PACK_ID.test(String(episodeIn.id ?? ''))) throw new HttpError(400, 'The clip id can only have lowercase letters, digits and hyphens. Change it under Clip details and facts.');
  const r = d.render ?? {};
  const start = num(r.start, 'episode range'), end = num(r.end, 'episode range');
  if (!(start >= 0 && start < end)) throw new HttpError(400, 'The clip ends before it starts. Set its start and end again in Cut clips.');
  const pad = num(d.originalPadding ?? 2, 'padding');
  if (!(pad >= 0 && pad <= 10)) throw new HttpError(400, 'Invalid padding');
  let answer: { start: number; end: number; file?: string } | undefined;
  if (d.answer != null) {
    // file: the answer was cut from another video file, not from the source.
    const file = String(d.answer.file ?? '').slice(0, 200);
    answer = { start: num(d.answer.start, 'answer range'), end: num(d.answer.end, 'answer range'), ...(file ? { file } : {}) };
    if (!(answer.start >= 0 && answer.start < answer.end && answer.end - answer.start <= 60.001)) throw new HttpError(400, 'The answer video must end after it starts and be up to 60 seconds long. Set its start and end again in the Answer video box.');
  }
  const clips = (d.clips ?? {}) as Record<string, unknown>;
  const placeholder = `clips/${'0'.repeat(64)}.mp4`;
  const media: Episode['media'] = {
    redacted: d.check ? placeholder : String(clips.redacted ?? ''),
    original: d.check ? placeholder : String(clips.original ?? ''),
    ...(!d.check && clips.glimpse ? { glimpse: String(clips.glimpse) } : {}),
  };
  const episode = { ...episodeIn, media } as Episode;
  const current = (await draftPack(env, packId))?.pack ?? (await publishedPack(env, packId));
  const title = String(meta.title || current?.title || packId).trim().slice(0, 120);
  const others = (current?.episodes ?? []).filter(e => e.id !== episode.id);
  const candidate: Pack = { format: PACK_FORMAT, formatVersion: PACK_FORMAT_VERSION, id: packId, title, episodes: [...others, episode] };
  const problems = validatePack(candidate);
  if (problems.length) throw new HttpError(400, `The clip is not valid yet: ${packProblems(candidate, problems)}`);
  if (d.check === true) return { ok: true };
  for (const [which, key] of Object.entries(media)) {
    if (!CLIP_KEY.test(String(key))) throw new HttpError(400, `The ${which} clip did not reach the quiz server. Upload again.`);
    if (!(await env.CLIPS.head(String(key)))) throw new HttpError(400, `The ${which} clip did not reach the quiz server. Upload again.`);
  }
  await ensureDraft(env, packId, title, meta.description ? String(meta.description).slice(0, 300) : undefined);
  const masks = Array.isArray(d.masks) ? d.masks.slice(0, 200) : [];
  const studio = {
    sourceTitle: String(d.sourceTitle ?? '').slice(0, 200), start, end, originalPadding: pad, ...(answer ? { answer } : {}),
    crop: r.crop, filter: r.filter, hideCaptions: r.hideCaptions, resolution: r.resolution, masks, savedAt: now(),
  };
  const at = now();
  await env.DB.prepare(`INSERT INTO quiz_studio_episodes (pack_id, id, position, data, studio, updated_at)
    VALUES (?1, ?2, (SELECT COALESCE(MAX(position) + 1, 0) FROM quiz_studio_episodes WHERE pack_id = ?1), ?3, ?4, ?5)
    ON CONFLICT (pack_id, id) DO UPDATE SET data = excluded.data, studio = excluded.studio, updated_at = excluded.updated_at`)
    .bind(packId, episode.id, JSON.stringify(episode), JSON.stringify(studio), at).run();
  await env.DB.prepare('UPDATE quiz_studio_packs SET updated_at = ? WHERE id = ?').bind(at, packId).run();
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM quiz_studio_episodes WHERE pack_id = ?').bind(packId).first<{ n: number }>();
  return {
    pack: packId, episode: episode.id, episodes: count?.n ?? 0,
    redacted: await signedUrl(env, media.redacted, url), original: await signedUrl(env, media.original, url),
  };
}

/** Publishes the draft as it is. Its clips are already in R2, so nothing is uploaded. */
async function publishDraft(env: Env, id: string, url: URL, deps: StudioDeps) {
  const draft = await draftPack(env, id);
  if (!draft) {
    if (await publishedPack(env, id)) throw new HttpError(400, 'This pack has no online changes to upload. Change a clip and save it into this pack first.');
    throw new HttpError(404, 'Pack not found');
  }
  if (!draft.pack.episodes.length) throw new HttpError(400, 'This pack has no clips. Save a clip into it first.');
  const result = await deps.publish(env, id, draft.pack);
  const published = { at: result.publishedAt, episodes: Object.fromEntries(result.episodes.map(e => [e.id, e.version])),
    // Each clip's save as it was sent, so the editor can tell a later save from the one online.
    saved: Object.fromEntries(Object.entries(draft.studio.episodes).flatMap(([k, e]) => (e.savedAt ? [[k, e.savedAt]] : []))) };
  await env.DB.prepare('UPDATE quiz_studio_packs SET published = ? WHERE id = ?').bind(JSON.stringify(published), id).run();
  const clips = new Set(draft.pack.episodes.flatMap(e => [e.media.redacted, e.media.original, e.media.poster, e.media.glimpse].filter(Boolean)));
  return { ...result, url: new URL('/quiz/', url).href, uploaded: 0, reused: clips.size };
}
