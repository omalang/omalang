import { parsePrivateDocumentId } from '../lib/reader/ids';
import { isPrivateDocumentId } from '../lib/reader/documentManifest';
import { isPrivateSectionId } from '../lib/reader/sectionSource';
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
const NOT_SAVED_MANIFEST = '/manifest.webmanifest';

/** `name` is the product's, already safe as HTML text; undefined when this device no longer has it. */
const notSavedHtml = (name: string | undefined) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name ?? 'Page not saved'}</title>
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
<a href="/">Open ${name ?? 'the app'}</a>
</main>
</body>
</html>`;

export interface RouteFamily {
  family: string;
  pattern: string;
  outcome: string;
  shellPath?: string;
  /** Source only (routeFamilies.json). The build strips it before embedding. */
  public?: boolean;
  /** Set by the build only on public rows of a public product. */
  outageFallback?: boolean;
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

// Reserve private paths before consulting any generation or navigation ledger.
// Only a canonical local id may consume the active build's neutral shell.
function privateReaderPath(url:string): 'local' | 'reserved' | null {
  let path=new URL(url,'https://local.invalid').pathname;
  try { path=decodeURIComponent(path); }
  catch { path=path.replace(/%([a-f0-9]{2})/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16))); }
  path=path.replace(/\/+$/,'');
  if(path.startsWith('/reader/doc_')){
    try{parsePrivateDocumentId(path.slice(8));return 'local';}catch{return 'reserved';}
  }
  const route=/^\/reader\/(section|document)\/(.+)/.exec(path);
  if(route && (isPrivateDocumentId(route[2])||isPrivateSectionId(route[2])))return 'reserved';
  return null;
}

export async function storeDocument(
  deps: DocumentStoreDeps,
  url: string,
  res: Response,
  opts?: { refs?: LedgerRef[]; lang?: string },
): Promise<boolean> {
  try {
    if (privateReaderPath(url) || (res.url && privateReaderPath(res.url)))return false;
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
    const privatePath=privateReaderPath(request.url);
    if(privatePath==='reserved')return undefined;
    if(privatePath==='local')return await matchGeneration(deps,deps.buildId,new URL('/reader/__shell',deps.origin).href);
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

/**
 * The product's name from the web manifest saved with this worker's own build, which the build writes from the
 * product registry. An older build kept on the device may carry another name, so it is never asked.
 * The worker can't import the registry: that reads build settings the worker bundle doesn't have.
 */
async function productName(deps: NavigationDeps): Promise<string | undefined> {
  try {
    const href = new URL(NOT_SAVED_MANIFEST, deps.origin).href;
    const manifest: unknown = await (await matchGeneration(deps, deps.buildId, href))?.json();
    const name = (manifest as { name?: unknown } | null | undefined)?.name;
    if (typeof name !== 'string' || !name.trim()) return undefined;
    return name.replace(/[&<>]/g, (char) => (char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'));
  } catch {
    return undefined;
  }
}

async function notSavedResponse(deps: NavigationDeps): Promise<Response> {
  return new Response(notSavedHtml(await productName(deps)), {
    status: 503,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-polku-offline': 'not-saved',
      'cache-control': 'no-store',
    },
  });
}

/**
 * Only public pages may use a saved copy during a
 * brief server outage. The shell build decides which routes are public.
 */
export function outageFallbackAllowed(
  family: RouteFamily | undefined,
  status: number,
): boolean {
  return (
    family?.outageFallback === true &&
    (status === 502 || status === 503 || status === 504)
  );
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
    !privateReaderPath(request.url) && (family?.outcome === 'D2' || family?.outcome === 'D3');

  const work = network
    .then(async (response) => {
      if (!shouldStore || !response.ok || response.redirected) return;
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
    if (!privateReaderPath(request.url) && outageFallbackAllowed(family, first.response.status)) {
      const saved = await offlineDocument(deps, request);
      if (saved) {
        // The store task skips non-ok responses, so the error body is unused.
        try {
          void first.response.body?.cancel().catch(() => undefined);
        } catch {
          // A locked body must not prevent serving the saved copy.
        }
        return saved;
      }
    }
    return first.response;
  }

  if (first.type === 'rejected') {
    const offline = await offlineDocument(deps, request);
    return offline ?? await notSavedResponse(deps);
  }

  const offline = await offlineDocument(deps, request);
  if (offline) return offline;

  try {
    return await network;
  } catch {
    return await notSavedResponse(deps);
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
