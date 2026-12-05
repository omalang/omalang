import { measureResponse, type CapGuard } from '../lib/offline/capGuard';
import type { CacheStorageLike } from './shellCache';

export const READER_CACHE = 'polku-reader-sections';

export interface ReaderDeps {
  caches: CacheStorageLike;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  guard: Pick<CapGuard, 'admitWrite' | 'noteWritten'>;
  touch: (key: string) => Promise<void>;
}

export interface ReaderContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

export function matchReader(pathname: string): boolean {
  return /^\/sections\/[^/]+\.json$/.test(pathname);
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
): Promise<Response> {
  let key: string;
  try {
    const keyUrl = new URL(request.url);
    keyUrl.search = '';
    key = keyUrl.href;
  } catch {
    return deps.fetch(request);
  }

  let response: Response;
  try {
    response = await deps.fetch(request);
  } catch {
    let hit: Response | undefined;
    try {
      const cache = await deps.caches.open(READER_CACHE);
      hit = await cache.match(key);
    } catch {
      hit = undefined;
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

  if (response.ok) {
    try {
      ctx.waitUntil(storeReader(deps, key, response.clone()));
    } catch {
      // A failed store schedule must not change the fetched response.
    }
  }

  return response;
}
