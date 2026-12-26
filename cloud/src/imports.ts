// YouTube links sent from the online Clip Studio. Neither a phone's browser nor this Worker can
// download from YouTube, so a link waits in D1 until Clip Studio on the author's computer claims
// it, downloads it with yt-dlp and uploads the video here. The signed-in studio then opens it
// like a local file. Videos live under sources/ in R2, which the public /media/ route never serves.

import { type Env, HttpError, json, now, randomId } from './lib.js';

/** Workers accept request bodies up to 100 MB on the free plan. */
const MAX_SOURCE = 95 * 1024 * 1024;
const KEEP_MS = 24 * 60 * 60 * 1000;
/** A claimed link with no progress for this long is handed out again (the computer was closed). */
const STALE_MS = 10 * 60 * 1000;
const HELPER_ONLINE_MS = 2 * 60 * 1000;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

interface ImportRow {
  id: string; url: string; status: 'queued' | 'working' | 'ready' | 'failed'; phase: string; percent: number | null;
  title: string; size: number | null; error: string; created_at: string; updated_at: string;
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const sourceKey = (id: string) => `sources/${id}.mp4`;

/** The plain watch address of a YouTube video link in any of its shapes, or null. */
export function youtubeUrl(link: unknown): string | null {
  let u: URL;
  try { u = new URL(String(link ?? '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname) || u.username || u.password || u.port) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  const id = u.hostname === 'youtu.be' ? parts[0]
    : parts[0] === 'watch' ? u.searchParams.get('v')
    : ['shorts', 'live', 'embed'].includes(parts[0] ?? '') ? parts[1] : null;
  return id && VIDEO_ID.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}

async function find(env: Env, id: string) {
  const row = await env.DB.prepare('SELECT * FROM quiz_studio_imports WHERE id = ?').bind(id).first<ImportRow>();
  if (!row) throw new HttpError(404, 'This link was cancelled or has expired. Import it again.');
  return row;
}

async function view(env: Env, row: ImportRow) {
  const helper = await env.DB.prepare("SELECT seen_at FROM quiz_studio_helpers WHERE id = 'computer'").first<{ seen_at: string }>();
  return {
    id: row.id, url: row.url, status: row.status, phase: row.phase, percent: row.percent, title: row.title, size: row.size, error: row.error,
    computerOnline: !!helper && helper.seen_at > ago(HELPER_ONLINE_MS),
  };
}

/** Deletes links and their videos a day after their last change. Also run nightly. */
export async function purgeImports(env: Env) {
  const { results } = await env.DB.prepare('SELECT id FROM quiz_studio_imports WHERE updated_at < ?').bind(ago(KEEP_MS)).all<{ id: string }>();
  for (const { id } of results) await remove(env, id);
  return results.length;
}

async function remove(env: Env, id: string) {
  await env.CLIPS.delete(sourceKey(id));
  await env.DB.prepare('DELETE FROM quiz_studio_imports WHERE id = ?').bind(id).run();
}

/** The studio's side: /quiz/studio/imports…, already signed in. Returns null for other paths. */
export async function importRoute(request: Request, env: Env, path: string, read: () => Promise<any>): Promise<Response | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const method = request.method;
  if (path === '/quiz/studio/imports' && method === 'POST') {
    const d = await read() as { url?: unknown; authorized?: unknown } | null;
    const url = youtubeUrl(d?.url);
    if (!url) throw new HttpError(400, 'Use the link of one YouTube video.');
    if (d?.authorized !== true) throw new HttpError(400, 'Confirm permission to download and edit this video.');
    await purgeImports(env);
    // The same link again (a reloaded page) continues or reopens what is already here.
    const known = await env.DB.prepare("SELECT * FROM quiz_studio_imports WHERE url = ? AND status != 'failed' ORDER BY created_at DESC LIMIT 1").bind(url).first<ImportRow>();
    if (known) return json(await view(env, known));
    const id = randomId();
    const at = now();
    await env.DB.prepare('INSERT INTO quiz_studio_imports (id, url, created_at, updated_at) VALUES (?, ?, ?, ?)').bind(id, url, at, at).run();
    return json(await view(env, await find(env, id)));
  }
  const m = path.match(/^\/quiz\/studio\/imports\/([A-Za-z0-9_-]{24})(\/video)?$/);
  if (!m) return null;
  const id = m[1]!;
  if (m[2]) {
    if (method !== 'GET') return null;
    const video = await env.CLIPS.get(sourceKey((await find(env, id)).id));
    if (!video) throw new HttpError(404, 'The video is not here yet.');
    return new Response(video.body, { headers: { 'content-type': 'video/mp4', 'content-length': String(video.size), 'cache-control': 'private, no-store' } });
  }
  if (method === 'GET') return json(await view(env, await find(env, id)));
  if (method === 'DELETE') { await remove(env, id); return json({ deleted: true }); }
  return null;
}

/** The computer's side: /api/studio/imports…, already authorized by the studio token. */
export async function importWorkRoute(request: Request, env: Env, url: URL, read: () => Promise<any>): Promise<Response | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const path = url.pathname;
  const method = request.method;
  if (path === '/api/studio/imports/claim' && method === 'POST') {
    // Written at most every 45 seconds, though the computer asks more often.
    await env.DB.prepare(`INSERT INTO quiz_studio_helpers (id, seen_at) VALUES ('computer', ?)
      ON CONFLICT (id) DO UPDATE SET seen_at = excluded.seen_at WHERE seen_at < ?`).bind(now(), ago(45_000)).run();
    const row = await env.DB.prepare(`UPDATE quiz_studio_imports SET status = 'working', phase = 'Starting the download', percent = NULL, updated_at = ?1
      WHERE id = (SELECT id FROM quiz_studio_imports WHERE status = 'queued' OR (status = 'working' AND updated_at < ?2) ORDER BY created_at LIMIT 1)
      RETURNING id, url`).bind(now(), ago(STALE_MS)).first<{ id: string; url: string }>();
    return json({ import: row ?? null });
  }
  const m = path.match(/^\/api\/studio\/imports\/([A-Za-z0-9_-]{24})(\/video)?$/);
  if (!m) return null;
  const id = m[1]!;
  if (!m[2] && method === 'POST') {
    const d = await read() as { phase?: unknown; percent?: unknown; error?: unknown } | null;
    const error = String(d?.error ?? '').slice(0, 500);
    const percent = typeof d?.percent === 'number' && Number.isFinite(d.percent) ? Math.max(0, Math.min(100, d.percent)) : null;
    const { meta } = await env.DB.prepare("UPDATE quiz_studio_imports SET status = ?, phase = ?, percent = ?, error = ?, updated_at = ? WHERE id = ? AND status = 'working'")
      .bind(error ? 'failed' : 'working', String(d?.phase ?? '').slice(0, 100), percent, error, now(), id).run();
    if (!meta.changes) throw new HttpError(404, 'This link was cancelled.');
    return json({ ok: true });
  }
  if (m[2] && method === 'PUT') {
    const size = Number(request.headers.get('content-length') ?? '0');
    if (!size || !request.body) throw new HttpError(411, 'Send the video with its length.');
    if (size > MAX_SOURCE) throw new HttpError(413, 'Videos over 95 MB cannot be sent to the phone.');
    if ((await find(env, id)).status !== 'working') throw new HttpError(409, 'This link is not being downloaded.');
    await env.CLIPS.put(sourceKey(id), request.body, { httpMetadata: { contentType: 'video/mp4' } });
    const { meta } = await env.DB.prepare("UPDATE quiz_studio_imports SET status = 'ready', phase = '', percent = 100, title = ?, size = ?, updated_at = ? WHERE id = ?")
      .bind((url.searchParams.get('title') ?? '').trim().slice(0, 200) || 'clip', size, now(), id).run();
    // Cancelled while the video was on its way.
    if (!meta.changes) { await env.CLIPS.delete(sourceKey(id)); throw new HttpError(404, 'This link was cancelled.'); }
    return json({ ok: true, size });
  }
  return null;
}
