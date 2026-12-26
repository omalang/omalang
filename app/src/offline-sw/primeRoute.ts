import { isPublicGrammarReferenceLocation } from '../lib/offline/grammarIdentity';
import {
  assertShellResponse,
  generationCacheName,
  PRECACHE_CONCURRENCY,
  type CacheLike,
  type CacheStorageLike,
} from './shellCache';
import {
  classifyFamily,
  type NavCacheLike,
  type RouteFamily,
  type RouteRedirect,
} from './navigationRoute';
import { matchContent } from './contentRoute';

export const PRIME_MAX_RESOURCES = 200;

export interface PrimeRequest {
  url: string;
  resources: string[];
}

export interface PrimeReply {
  type: 'polku-prime';
  url: string;
  ok: boolean;
  reason?: 'auth' | 'cap' | 'network' | 'admission';
}

export interface PrimeDeps {
  origin: string;
  buildId: string;
  caches: CacheStorageLike;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  families: readonly RouteFamily[];
  redirects: readonly RouteRedirect[];
  navCache: () => Promise<NavCacheLike>;
  storeDocument: (url: string, res: Response) => Promise<boolean>;
  touch: (key: string) => Promise<void>;
  contentPresent: (lang: string, key: string) => Promise<boolean>;
  storeContent: (url: string, res: Response) => Promise<boolean>;
  recordManifest: (lang: string, body: string) => Promise<unknown>;
  admits?: (url: URL, document: boolean) => boolean;
}

function reply(url: string, ok: boolean, reason?: PrimeReply['reason']): PrimeReply {
  return reason
    ? { type: 'polku-prime', url, ok, reason }
    : { type: 'polku-prime', url, ok };
}

export function parsePrime(data: unknown, origin: string): PrimeRequest | undefined {
  if (typeof data !== 'object' || data === null) return undefined;

  const record = data as Record<string, unknown>;
  const url = record.url;

  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) {
    return undefined;
  }

  const rawResources = Array.isArray(record.resources) ? record.resources : [];
  const resources: string[] = [];

  for (const value of rawResources) {
    if (typeof value !== 'string') continue;

    try {
      if (new URL(value).origin !== origin) continue;
    } catch {
      continue;
    }

    resources.push(value);
    if (resources.length >= PRIME_MAX_RESOURCES) break;
  }

  return { url, resources };
}

async function generationHas(
  deps: PrimeDeps,
  cacheName: string,
  href: string,
): Promise<boolean> {
  try {
    const cache = await deps.caches.open(cacheName);
    return Boolean(await cache.match(href));
  } catch {
    return false;
  }
}

async function handleDocument(deps: PrimeDeps, req: PrimeRequest): Promise<PrimeReply> {
  const requestUrl = new URL(req.url, deps.origin);
  const pathname = requestUrl.pathname;

  if (deps.redirects.some((entry) => entry.family === pathname)) {
    return reply(req.url, true);
  }

  const family = classifyFamily(deps.families, pathname);
  if (!family) return reply(req.url, true);

  if (family.outcome === 'S' || family.outcome === 'P') {
    let path = pathname;

    if (family.outcome === 'P') {
      if (!family.shellPath) return reply(req.url, true);
      path = family.shellPath;
    }

    const absolute = new URL(path, deps.origin).href;
    const cacheName = generationCacheName(deps.buildId);

    if (await generationHas(deps, cacheName, absolute)) {
      return reply(req.url, true);
    }

    let response: Response;
    try {
      response = await deps.fetch(absolute, {
        credentials: 'same-origin',
        headers: { Accept: 'text/html' },
      });
    } catch {
      return reply(req.url, false, 'network');
    }

    try {
      assertShellResponse(response, deps.origin);
    } catch {
      return reply(req.url, false, 'auth');
    }

    try {
      const cache = await deps.caches.open(cacheName);
      await cache.put(absolute, response.clone());
    } catch {
      return reply(req.url, false, 'network');
    }

    return reply(req.url, true);
  }

  if (family.outcome === 'D2' || family.outcome === 'D3') {
    const absolute = requestUrl.href;

    let existing: Response | undefined;
    try {
      const cache = await deps.navCache();
      existing = await cache.match(absolute);
    } catch {
      existing = undefined;
    }

    if (existing) {
      try {
        await deps.touch(absolute);
      } catch {
        // A failed touch must not change the answer.
      }
      return reply(req.url, true);
    }

    let response: Response;
    try {
      response = await deps.fetch(absolute, {
        credentials: 'same-origin',
        headers: { Accept: 'text/html' },
      });
    } catch {
      return reply(req.url, false, 'network');
    }

    try {
      assertShellResponse(response, deps.origin);
    } catch {
      return reply(req.url, false, 'auth');
    }

    let stored = false;
    try {
      stored = await deps.storeDocument(absolute, response);
    } catch {
      return reply(req.url, false, 'network');
    }

    return stored ? reply(req.url, true) : reply(req.url, false, 'cap');
  }

  return reply(req.url, true);
}

async function primeStatic(deps: PrimeDeps, href: string): Promise<void> {
  const cacheName = generationCacheName(deps.buildId);

  let cache: CacheLike | undefined;
  try {
    cache = await deps.caches.open(cacheName);
    if (await cache.match(href)) return;
  } catch {
    cache = undefined;
  }

  const response = await deps.fetch(href);

  if (cache && response.ok && !response.redirected) {
    await cache.put(href, response.clone());
  }
}

async function primeContent(deps: PrimeDeps, lang: string, key: string): Promise<void> {
  let present = false;
  try {
    present = await deps.contentPresent(lang, key);
  } catch {
    present = false;
  }

  if (present) return;

  const response = await deps.fetch(key);
  await deps.storeContent(key, response);
}

async function runLimited<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;

      if (index >= items.length) return;
      await fn(items[index]);
    }
  });

  await Promise.all(workers);
}

async function handleResources(
  deps: PrimeDeps,
  resources: readonly string[],
  referenceDocument: boolean,
): Promise<void> {
  const tasks: Array<() => Promise<void>> = [];
  const langs: string[] = [];

  for (const resource of resources) {
    let url: URL;
    try {
      url = new URL(resource);
    } catch {
      continue;
    }

    if (url.origin !== deps.origin) continue;

    if (url.pathname.startsWith('/_next/static/')) {
      const href = url.href;
      tasks.push(() => primeStatic(deps, href));
      continue;
    }

    const content = matchContent(url.pathname);
    if (content) {
      const key = new URL(url.pathname, deps.origin).href;
      if (!(referenceDocument && content.path.startsWith('grammar/')) && !langs.includes(content.lang)) {
        langs.push(content.lang);
      }
      tasks.push(() => primeContent(deps, content.lang, key));
    }
  }

  await runLimited(tasks, PRECACHE_CONCURRENCY, async (task) => {
    try {
      await task();
    } catch {
      // A failed resource must not change the document reply.
    }
  });

  for (const lang of langs) {
    try {
      const manifestUrl = new URL(`/content/${lang}/manifest.json`, deps.origin).href;
      const response = await deps.fetch(manifestUrl, { cache: 'no-store' });

      if (response.status === 200) {
        await deps.recordManifest(lang, await response.text());
      }
    } catch {
      // A manifest failure must not change the document reply.
    }
  }
}

export async function handlePrime(
  deps: PrimeDeps,
  req: PrimeRequest,
): Promise<PrimeReply> {
  const admits = deps.admits;
  if (admits) {
    try {
      if (!admits(new URL(req.url, deps.origin), true) ||
          req.resources.some((resource) => !admits(new URL(resource), false))) {
        return reply(req.url, false, 'admission');
      }
    } catch {
      return reply(req.url, false, 'admission');
    }
  }
  let result: PrimeReply;

  try {
    result = await handleDocument(deps, req);
  } catch {
    result = reply(req.url, false, 'network');
  }

  try {
    const resources = Array.isArray(req.resources) ? req.resources : [];
    const url = new URL(req.url, deps.origin);
    await handleResources(deps, resources, isPublicGrammarReferenceLocation(url.pathname, url.searchParams));
  } catch {
    // Resource priming is best-effort.
  }

  return result;
}
