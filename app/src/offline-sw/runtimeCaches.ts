import { measureResponse, type CapGuard } from '../lib/offline/capGuard';
import type { CacheStorageLike } from './shellCache';

export const READER_CACHE = 'polku-reader-sections';
export const READER_CATALOGUE = '/sections/catalogue.json';

export interface ReaderPublication {
  catalogue: string;
  assets: Readonly<Record<string, string>>;
}

export interface ReaderDeps {
  caches: CacheStorageLike;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  guard: Pick<CapGuard, 'admitWrite' | 'noteWritten'>;
  touch: (key: string) => Promise<void>;
  publication?: ReaderPublication;
}

export interface ReaderContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

export function matchReader(pathname: string): boolean {
  return /^\/sections\/[^/]+\.json$/.test(pathname);
}

export function publishedReaderPath(publication: ReaderPublication, pathname: string): boolean {
  return pathname === READER_CATALOGUE || Object.hasOwn(publication.assets, pathname);
}

async function hasDigest(response: Response, digest: string): Promise<boolean> {
  if (!response.ok || response.redirected) return false;
  try {
    const bytes = await response.clone().arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('') === digest;
  } catch {
    return false;
  }
}

export async function storeReader(
  deps: ReaderDeps,
  url: string,
  res: Response,
): Promise<boolean> {
  try {
    const parsed = new URL(url);
    if (!matchReader(parsed.pathname)) return false;
    if (!res.ok || res.redirected) return false;

    if (res.url) {
      const responsePath = new URL(res.url).pathname;
      if (responsePath === '/login') return false;
    }

    const bytes = await measureResponse(res);
    const admission = await deps.guard.admitWrite('reader', bytes);
    if (!admission.ok) return false;

    const keyUrl = new URL(url);
    keyUrl.search = '';
    const key = keyUrl.href;

    const cache = await deps.caches.open(READER_CACHE);
    await cache.put(key, res.clone());
    await deps.guard.noteWritten('reader', key, bytes);

    return true;
  } catch {
    return false;
  }
}

export async function handleReader(
  deps: ReaderDeps,
  request: Request,
  ctx: ReaderContext,
  offlineStorage = true,
): Promise<Response> {
  let key: string;
  let pathname: string;
  try {
    const keyUrl = new URL(request.url);
    pathname = keyUrl.pathname;
    keyUrl.search = '';
    key = keyUrl.href;
  } catch {
    return deps.fetch(request);
  }

  const publication = deps.publication;
  const digest = publication?.assets[pathname];
  if (publication) {
    if (pathname === READER_CATALOGUE) {
      return new Response(request.method === 'HEAD' ? null : publication.catalogue, {
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'X-Reader-Publication': '1' },
      });
    }
    if (!digest) return new Response(null, { status: 404 });
  }

  let response: Response;
  try {
    response = publication
      ? await deps.fetch(request, { cache: 'no-store', redirect: 'error' })
      : await deps.fetch(request);
    if (digest) {
      if (!response.ok) {
        const headers = new Headers(response.headers);
        headers.delete('content-length');
        headers.delete('content-encoding');
        return new Response(null, { status: response.status, statusText: response.statusText, headers });
      }
      if (request.method !== 'HEAD' && !(await hasDigest(response, digest))) {
        throw new Error('Reader asset differs from the active publication');
      }
    }
  } catch {
    let hit: Response | undefined;
    if (offlineStorage && request.method === 'GET') {
      try {
        const cache = await deps.caches.open(READER_CACHE);
        hit = await cache.match(key);
        if (hit && digest && !(await hasDigest(hit, digest))) hit = undefined;
      } catch {
        hit = undefined;
      }
    }

    if (hit) {
      try {
        const touched = Promise.resolve(deps.touch(key)).catch(() => undefined);
        ctx.waitUntil(touched);
      } catch {
        // A touch failure or throwing waitUntil must not change the cached answer.
      }
      return hit;
    }

    return new Response(null, {
      status: 504,
      headers: { 'x-polku-offline': 'miss' },
    });
  }

  if (offlineStorage && request.method === 'GET' && response.ok) {
    try {
      ctx.waitUntil(storeReader(deps, key, response.clone()));
    } catch {
      // A failed store schedule must not change the fetched response.
    }
  }

  return response;
}
