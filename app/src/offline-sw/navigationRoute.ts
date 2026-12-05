import { measureResponse, type CapGuard } from '../lib/offline/capGuard';
import type { LedgerRef } from '../lib/offline/offlineDb';
import {
  generationBuildIds,
  generationCacheName,
  type CacheLike,
  type CacheStorageLike,
} from './shellCache';

export const NAV_CACHE = 'polku-nav-v1';
export const NAV_TIMEOUT_MS = 4000;
export const NAV_LRU = 50;
export const NOT_SAVED_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Polku</title>
<style>
:root { color-scheme: light dark; }
body { font-family: system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; }
main { max-width: 28rem; padding: 2rem; text-align: center; }
a { color: inherit; }
@media (prefers-color-scheme: dark) {
  body { background: #111; color: #f5f5f5; }
}
</style>
</head>
<body>
<main>
<p>This page is not saved on this device. Reconnect to open it.</p>
<a href="/">Open Polku</a>
</main>
</body>
</html>`;

export interface RouteFamily {
  family: string;
  pattern: string;
  outcome: string;
  shellPath?: string;
}

export interface RouteRedirect {
  family: string;
  destination: string;
  statusCode: number;
}

export interface NavCacheLike extends CacheLike {
  match(
    request: RequestInfo | URL,
    options?: { ignoreSearch?: boolean },
  ): Promise<Response | undefined>;
  delete(request: RequestInfo | URL): Promise<boolean>;
}

export interface DocumentRow {
  key: string;
  refs: readonly unknown[];
  lastUsed: number;
}

export interface NavigationDeps {
  caches: CacheStorageLike;
  navCache: () => Promise<NavCacheLike>;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  buildId: string;
  origin: string;
  families: readonly RouteFamily[];
  redirects: readonly RouteRedirect[];
  guard: Pick<CapGuard, 'admitWrite' | 'noteWritten'>;
  documentRows: () => Promise<DocumentRow[]>;
  touch: (key: string) => Promise<void>;
  drop: (key: string) => Promise<void>;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

export type DocumentStoreDeps = Pick<
  NavigationDeps,
  'navCache' | 'guard' | 'documentRows' | 'drop'
>;

export interface NavigationContext {
  preload?: Promise<Response | undefined>;
  waitUntil: (promise: Promise<unknown>) => void;
}

const compiledPatterns = new WeakMap<
  readonly RouteFamily[],
  { family: RouteFamily; regex: RegExp }[]
>();

function compileFamilies(
  families: readonly RouteFamily[],
): { family: RouteFamily; regex: RegExp }[] {
  let compiled = compiledPatterns.get(families);
  if (!compiled) {
    compiled = families.map((family) => ({
      family,
      regex: new RegExp(family.pattern),
    }));
    compiledPatterns.set(families, compiled);
  }
  return compiled;
}

export function classifyFamily(
  families: readonly RouteFamily[],
  pathname: string,
): RouteFamily | undefined {
  const compiled = compileFamilies(families);
  const exact: { family: RouteFamily; regex: RegExp }[] = [];
  const dynamic: { family: RouteFamily; regex: RegExp }[] = [];

  for (const entry of compiled) {
    if (entry.family.family.includes('[')) dynamic.push(entry);
    else exact.push(entry);
  }

  for (const entry of [...exact, ...dynamic]) {
    if (entry.regex.test(pathname)) return entry.family;
  }

  return undefined;
}

async function stepLru(deps: DocumentStoreDeps): Promise<void> {
  const rows = await deps.documentRows();
  const visited = rows.filter((row) => row.refs.length === 0);
  if (visited.length <= NAV_LRU) return;

  const cache = await deps.navCache();
  const victims = visited
    .slice()
    .sort((a, b) => {
      if (a.lastUsed !== b.lastUsed) return a.lastUsed - b.lastUsed;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    })
    .slice(0, visited.length - NAV_LRU);

  for (const victim of victims) {
    await cache.delete(victim.key);
    await deps.drop(victim.key);
  }
}

export async function storeDocument(
  deps: DocumentStoreDeps,
  url: string,
  res: Response,
  opts?: { refs?: LedgerRef[]; lang?: string },
): Promise<boolean> {
  try {
    if (!res.ok || res.redirected) return false;

    if (res.url) {
      const pathname = new URL(res.url).pathname;
      if (pathname === '/login') return false;
    }

    const contentType = res.headers.get('content-type');
    if (!contentType) return false;
    if (contentType.toLowerCase().split(';')[0].trim() !== 'text/html') {
      return false;
    }

    const bytes = await measureResponse(res);
    const admission = await deps.guard.admitWrite('document', bytes);
    if (!admission.ok) return false;

    const cache = await deps.navCache();
    await cache.put(url, res.clone());
    await deps.guard.noteWritten('document', url, bytes, opts?.refs ?? [], {
      lang: opts?.lang ?? '',
    });
    await stepLru(deps);
    return true;
  } catch {
    return false;
  }
}

async function matchGeneration(
  deps: NavigationDeps,
  buildId: string,
  href: string,
): Promise<Response | undefined> {
  try {
    const cache = await deps.caches.open(generationCacheName(buildId));
    return await cache.match(href);
  } catch {
    return undefined;
  }
}

async function matchShell(
  deps: NavigationDeps,
  path: string,
): Promise<Response | undefined> {
  const href = new URL(path, deps.origin).href;

  const active = await matchGeneration(deps, deps.buildId, href);
  if (active) return active;

  let names: readonly string[];
  try {
    names = await deps.caches.keys();
  } catch {
    return undefined;
  }

  for (const buildId of generationBuildIds(names)) {
    if (buildId === deps.buildId) continue;
    const cached = await matchGeneration(deps, buildId, href);
    if (cached) return cached;
  }

  return undefined;
}

export async function offlineDocument(
  deps: NavigationDeps,
  request: Request,
): Promise<Response | undefined> {
  try {
    const pathname = new URL(request.url).pathname;

    const redirect = deps.redirects.find((entry) => entry.family === pathname);
    if (redirect) {
      return Response.redirect(
        new URL(redirect.destination, deps.origin).href,
        redirect.statusCode,
      );
    }

    const family = classifyFamily(deps.families, pathname);
    if (!family) return undefined;

    if (family.outcome === 'S') {
      return await matchShell(deps, pathname);
    }

    if (family.outcome === 'P') {
      if (!family.shellPath) return undefined;
      return await matchShell(deps, family.shellPath);
    }

    if (family.outcome === 'D2' || family.outcome === 'D3') {
      const cache = await deps.navCache();

      const exact = await cache.match(request.url);
      if (exact) {
        try {
          await deps.touch(request.url);
        } catch {
          // A failed touch must not change the answer.
        }
        return exact;
      }

      const loose = await cache.match(request.url, { ignoreSearch: true });
      if (loose) {
        const key = loose.url || request.url;
        try {
          await deps.touch(key);
        } catch {
          // A failed touch must not change the answer.
        }
        return loose;
      }

      return undefined;
    }

    return undefined;
  } catch {
    return undefined;
  }
}

export function notSavedResponse(): Response {
  return new Response(NOT_SAVED_HTML, {
    status: 503,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-polku-offline': 'not-saved',
      'cache-control': 'no-store',
    },
  });
}

export async function handleNavigation(
  deps: NavigationDeps,
  request: Request,
  ctx: NavigationContext,
): Promise<Response> {
  const network: Promise<Response> = (async () => {
    if (ctx.preload) {
      try {
        const preloaded = await ctx.preload;
        if (preloaded !== undefined) return preloaded;
      } catch {
        // Preload failure falls through to fetch.
      }
    }
    return deps.fetch(request);
  })();

  let family: RouteFamily | undefined;
  try {
    family = classifyFamily(deps.families, new URL(request.url).pathname);
  } catch {
    family = undefined;
  }

  const shouldStore =
    family?.outcome === 'D2' || family?.outcome === 'D3';

  const work = network
    .then(async (response) => {
      if (!shouldStore) return;
      try {
        await storeDocument(deps, request.url, response.clone());
      } catch {
        // A failed store must not change the navigation response.
      }
    })
    .catch(() => undefined);

  ctx.waitUntil(work);

  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms));

  const timeout = new Promise<'timeout'>((resolve) => {
    setTimer(() => resolve('timeout'), NAV_TIMEOUT_MS);
  });

  const networkOutcome = network.then(
    (response) => ({ type: 'response' as const, response }),
    () => ({ type: 'rejected' as const }),
  );

  const first = await Promise.race([
    networkOutcome,
    timeout.then(() => ({ type: 'timeout' as const })),
  ]);

  if (first.type === 'response') {
    return first.response;
  }

  if (first.type === 'rejected') {
    const offline = await offlineDocument(deps, request);
    return offline ?? notSavedResponse();
  }

  const offline = await offlineDocument(deps, request);
  if (offline) return offline;

  try {
    return await network;
  } catch {
    return notSavedResponse();
  }
}

export async function handleRsc(
  deps: NavigationDeps,
  request: Request,
): Promise<Response> {
  try {
    return await deps.fetch(request);
  } catch {
    return new Response(null, {
      status: 503,
      headers: { 'x-polku-offline': 'rsc' },
    });
  }
}
