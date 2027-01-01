// Helpers shared by the API (index.ts) and the room Durable Object (room.ts).

import type { Episode } from '../../quiz-arena/src/pack.js';

/** The quiz's database schema: the number of the newest file in migrations/. */
export const SCHEMA_VERSION = 7;

export const MEDIA_TTL = 6 * 60 * 60; // seconds a signed clip URL stays valid

export interface Env {
  DB: D1Database;
  CLIPS: R2Bucket;
  ASSETS: Fetcher;
  ROOMS: DurableObjectNamespace<import('./room.js').Room>;
  STUDIO_TOKEN?: string;
  MEDIA_SECRET?: string;
  /** The online studio's AI helper (Gemini). Optional: without it the helper says it is not set up. */
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

export const now = () => new Date().toISOString();
export const randomId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async (data: ArrayBuffer | string) => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));

export async function loadEpisodes(env: Env, packId: string, refs: [string, number][]): Promise<Episode[]> {
  if (!refs.length) return [];
  const stmt = env.DB.prepare('SELECT data FROM quiz_episodes WHERE pack_id = ? AND id = ? AND version = ?');
  const rows = await env.DB.batch<{ data: string }>(refs.map(([id, v]) => stmt.bind(packId, id, v)));
  return rows.map((r, i) => {
    const row = r.results[0];
    if (!row) throw new Error(`Missing episode ${refs[i]![0]} v${refs[i]![1]}`);
    return JSON.parse(row.data) as Episode;
  });
}

/** A deterministic random source per game and question, so a reload shows the same order. */
export async function seeded(...parts: string[]) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('|'))));
  let i = 0;
  return () => {
    const v = ((bytes[i % 32]! << 16) | (bytes[(i + 1) % 32]! << 8) | bytes[(i + 2) % 32]!) / 0x1000000;
    i += 3;
    return v;
  };
}

export async function hmac(env: Env, message: string) {
  if (!env.MEDIA_SECRET) throw new HttpError(503, 'The server is missing MEDIA_SECRET.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.MEDIA_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function signedUrl(env: Env, key: string, base: URL) {
  const exp = Math.floor(Date.now() / 1000) + MEDIA_TTL;
  const target = new URL(`/media/${key}`, base);
  target.searchParams.set('exp', String(exp));
  target.searchParams.set('sig', await hmac(env, `${key}|${exp}`));
  return target.pathname + target.search;
}

/** Validation problems for the designer: names each clip instead of its place in the pack, and says where to fix it. */
export function packProblems(pack: unknown, problems: string[]) {
  const episodes = (pack as { episodes?: { id?: unknown }[] } | null)?.episodes;
  const named = problems.slice(0, 5).map(p => p.replace(/^episodes\[(\d+)\]/, (at, n) => {
    const id = Array.isArray(episodes) ? episodes[Number(n)]?.id : undefined;
    return typeof id === 'string' && id ? `clip "${id}"` : at;
  }));
  return `${named.join('; ')}. Open the clip in Quiz questions, correct it there, then save or upload again.`;
}
