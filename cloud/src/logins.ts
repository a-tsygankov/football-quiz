// "Sign in with a code": a phone that does not have the studio token shows a short code, and
// Clip Studio on the author's computer approves it (clip-studio/approve_login.py). The token stays
// on the computer. The code alone signs nobody in: the session goes only to the browser that asked
// for the code, which proves itself with a secret that is never shown.

import { type Env, HttpError, now, randomId, sha256 } from './lib.js';

const TTL_MS = 10 * 60 * 1000;
/** Anyone can ask for a code, so only this many wait at once. */
const MAX_WAITING = 50;
/** No letters or digits that look alike. 32 of them, so every byte maps evenly. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LENGTH = 8;

const cutoff = () => new Date(Date.now() - TTL_MS).toISOString();

export async function startLogin(env: Env) {
  await env.DB.prepare('DELETE FROM quiz_studio_logins WHERE created_at < ?').bind(cutoff()).run();
  const waiting = await env.DB.prepare('SELECT COUNT(*) AS n FROM quiz_studio_logins').first<{ n: number }>();
  if ((waiting?.n ?? 0) >= MAX_WAITING) throw new HttpError(429, 'Too many sign-in codes are waiting. Try again in 10 minutes, or use the studio token.');
  const code = [...crypto.getRandomValues(new Uint8Array(LENGTH))].map(b => ALPHABET[b % ALPHABET.length]).join('');
  const secret = randomId();
  await env.DB.prepare('INSERT INTO quiz_studio_logins (code, secret_hash, created_at) VALUES (?, ?, ?)').bind(code, await sha256(secret), now()).run();
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, secret, expiresIn: TTL_MS / 1000 };
}

/** The computer's approval, already authorized by the studio token. */
export async function approveLogin(env: Env, value: unknown) {
  const code = String(value ?? '').toUpperCase().replace(/[\s-]/g, '');
  const { meta } = await env.DB.prepare('UPDATE quiz_studio_logins SET approved = 1 WHERE code = ? AND created_at >= ?').bind(code, cutoff()).run();
  if (!meta.changes) throw new HttpError(404, 'No sign-in is waiting with this code. Codes last 10 minutes.');
  return { approved: true };
}

/** True once the code is approved; that uses it up. */
export async function finishLogin(env: Env, secret: unknown) {
  const hash = await sha256(String(secret ?? ''));
  const done = await env.DB.prepare('DELETE FROM quiz_studio_logins WHERE secret_hash = ? AND approved = 1 AND created_at >= ? RETURNING code').bind(hash, cutoff()).first();
  if (done) return true;
  const waiting = await env.DB.prepare('SELECT 1 AS x FROM quiz_studio_logins WHERE secret_hash = ? AND created_at >= ?').bind(hash, cutoff()).first();
  if (!waiting) throw new HttpError(404, 'This code has expired. Get a new one.');
  return false;
}
