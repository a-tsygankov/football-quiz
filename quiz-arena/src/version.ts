// The running UI's version is bundled here, never read from the manifest it is checked against.
// Keep in sync with package.json, quiz-worker.js and QUIZ_VERSION in clip-studio/app.py (tests enforce it).
export const QUIZ_VERSION = '0.27.0';

export interface RemoteVersion {
  ui: string;
  build?: string;
}

export type VersionStatus =
  | { status: 'current'; remote: RemoteVersion }
  | { status: 'update'; remote: RemoteVersion }
  | { status: 'unavailable' };

type Fetcher = (url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'json'>>;

/**
 * Compares the bundled UI version with the network-only version manifest.
 * Any difference counts, so a rollback is offered as an update too.
 * Offline or malformed answers are "unavailable" and must never block the game.
 */
export async function checkUiVersion(
  current: RemoteVersion,
  url: string,
  fetcher: Fetcher = (u, init) => globalThis.fetch(u, init),
): Promise<VersionStatus> {
  let remote: RemoteVersion;
  try {
    const target = new URL(url, globalThis.location?.href ?? 'http://127.0.0.1/');
    target.searchParams.set('_version_check', String(Date.now()));
    const response = await fetcher(target.href, { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) return { status: 'unavailable' };
    remote = (await response.json()) as RemoteVersion;
    if (typeof remote?.ui !== 'string' || !remote.ui) return { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
  const changed = remote.ui !== current.ui
    || (typeof remote.build === 'string' && typeof current.build === 'string' && remote.build !== current.build);
  return changed ? { status: 'update', remote } : { status: 'current', remote };
}
