import { measureResponse, type CapGuard } from '../lib/offline/capGuard';
import type { LedgerRef } from '../lib/offline/offlineDb';
import { grammarArtifactDigest, grammarCacheKey, grammarRequest, matchesGrammarResponse, matchGrammarAsset,
  type GrammarIdentityTable } from '../lib/offline/grammarIdentity';
import { releaseMembership, type ReleaseLists } from '../lib/offline/releaseStore';
import type { CacheLike, CacheStorageLike } from './shellCache';

export const DOWNLOAD_FETCH_HEADER = 'x-polku-download';

export interface ContentCacheLike extends CacheLike {}

export interface ServingInfo {
  release: string;
  manifest?: unknown;
  lists?: ReleaseLists;
}

export interface ReleaseCandidate {
  release: string;
  manifest?: unknown;
  lists?: ReleaseLists;
}

export interface ContentDeps {
  grammar?: GrammarIdentityTable;
  caches: CacheStorageLike;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  guard: Pick<CapGuard, 'admitWrite' | 'noteWritten'>;
  candidates: (lang: string) => Promise<ReleaseCandidate[]>;
  serving: (lang: string) => Promise<ServingInfo | undefined>;
  postToClient: (clientId: string, message: unknown) => void | Promise<void>;
}

export interface ContentContext {
  waitUntil: (promise: Promise<unknown>) => void;
  clientId: string;
}

const TOP_FILES = [
  'index',
  'search',
  'cardhash',
  'outline',
  'membership',
  'pedagogy',
  'course-gating',
  'progress-mapping',
  'lakes',
  'locator',
  'grammar-eligibility',
  'reader-eligibility',
  'navigation',
  'key-history',
] as const;

const TOP_FILE = new RegExp(`^(?:${TOP_FILES.join('|')})\\.[0-9a-f]{8}\\.json$`);
const SHARD_FILE = /^(?:chunks|search|release-files)\/[0-9a-f]{8}\/[^/]+\.json$/;
const GUIDED_PACK = /^guided\/[0-9a-f]{8}\/pack\.json$/;
const RELEASE_SIZE = /^release-size\.[0-9a-f]{8}\.json$/;
const GRAMMAR_RELEASE = /^grammar\/releases\/[^/]+\/(?:catalog|release-receipt)\.json$/;

export function contentCacheName(lang: string): string {
  return `polku-content-${lang}`;
}

export function matchContent(
  pathname: string,
): { lang: string; path: string } | undefined {
  const match = /^\/content\/([^/]+)\/(.+)$/.exec(pathname);
  if (!match) return undefined;

  const lang = match[1];
  const path = match[2];

  if (
    TOP_FILE.test(path) ||
    SHARD_FILE.test(path) ||
    GUIDED_PACK.test(path) ||
    RELEASE_SIZE.test(path) ||
    GRAMMAR_RELEASE.test(path)
  ) {
    return { lang, path };
  }

  return undefined;
}

export function componentOfPath(path: string): string {
  if (path.startsWith('search.') || path.startsWith('search/')) return 'search';
  if (path.startsWith('grammar/')) return 'grammar';
  return 'lessons';
}

function componentInLists(path: string, lists?: ReleaseLists): string | undefined {
  if (!lists) return undefined;

  for (const [component, values] of Object.entries(lists) as [
    string,
    readonly string[] | undefined,
  ][]) {
    if (values && values.includes(path)) return component;
  }

  return undefined;
}

export function belongsToRelease(path: string, c: ReleaseCandidate): boolean {
  if (componentInLists(path, c.lists) !== undefined) return true;

  if (c.manifest !== undefined) {
    try {
      const membership = releaseMembership(c.manifest);
      if (membership.files.includes(path)) return true;

      for (const dir of membership.dirs) {
        if (path.startsWith(dir)) return true;
      }
    } catch {
      // An unusable manifest counts as absent.
    }
  }

  if (path === `release-size.${c.release}.json`) return true;
  if (path.startsWith(`release-files/${c.release}/`)) return true;

  return false;
}

export function refsFor(
  path: string,
  candidates: readonly ReleaseCandidate[],
): LedgerRef[] {
  const refs: LedgerRef[] = [];

  for (const c of candidates) {
    if (!belongsToRelease(path, c)) continue;

    const component = componentInLists(path, c.lists) ?? componentOfPath(path);
    refs.push({ key: c.release, component });
  }

  return refs;
}

function hasUsableManifest(manifest: unknown): boolean {
  if (manifest === undefined) return false;

  try {
    releaseMembership(manifest);
    return true;
  } catch {
    return false;
  }
}

export function missReason(
  path: string,
  serving: ServingInfo | undefined,
): 'not-cached' | 'release-mismatch' {
  if (!serving) return 'not-cached';

  const hasLists = serving.lists !== undefined;
  const hasManifest = hasUsableManifest(serving.manifest);
  if (!hasLists && !hasManifest) return 'not-cached';

  return belongsToRelease(path, serving) ? 'not-cached' : 'release-mismatch';
}

export async function storeContent(
  deps: ContentDeps,
  url: string,
  res: Response,
  opts?: { refs?: LedgerRef[] },
): Promise<boolean> {
  try {
    const parsed = new URL(url);
    const content = matchContent(parsed.pathname);
    if (!content) return false;

    const guarded = deps.grammar !== undefined && grammarRequest(parsed.pathname);
    const digest = guarded ? grammarArtifactDigest(deps.grammar?.[content.lang], parsed.pathname) : undefined;
    if (guarded && (!digest || !await matchesGrammarResponse(res, digest, parsed))) return false;
    if (!res.ok || res.redirected) return false;

    if (res.url) {
      const responsePath = new URL(res.url).pathname;
      if (responsePath === '/login') return false;
    }

    const bytes = await measureResponse(res);
    const admission = await deps.guard.admitWrite('content', bytes);
    if (!admission.ok) return false;

    const keyUrl = new URL(url);
    keyUrl.search = '';
    const key = digest ? grammarCacheKey(keyUrl, digest) : keyUrl.href;

    let refs: LedgerRef[];
    if (opts?.refs !== undefined) {
      refs = opts.refs;
    } else {
      try {
        refs = refsFor(content.path, await deps.candidates(content.lang));
      } catch {
        refs = [];
      }
    }

    const cache = await deps.caches.open(contentCacheName(content.lang));
    await cache.put(key, res.clone());
    await deps.guard.noteWritten('content', key, bytes, refs, {
      lang: content.lang,
    });

    return true;
  } catch {
    return false;
  }
}

export async function handleContent(
  deps: ContentDeps,
  request: Request,
  ctx: ContentContext,
): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return deps.fetch(request);
  }

  const content = matchContent(url.pathname);
  if (!content) return deps.fetch(request);

  const guarded = deps.grammar !== undefined && grammarRequest(url.pathname);
  const digest = guarded ? grammarArtifactDigest(deps.grammar?.[content.lang], url.pathname) : undefined;
  if (guarded && !digest) return new Response(null, { status: 404 });

  const keyUrl = new URL(request.url);
  keyUrl.search = '';
  const key = keyUrl.href;

  try {
    const cache = await deps.caches.open(contentCacheName(content.lang));
    const hit = digest ? (await matchGrammarAsset((entry) => cache.match(entry), keyUrl, digest))?.response : await cache.match(key);
    if (hit) return hit;
  } catch {
    // A cache error counts as a miss.
  }

  let response: Response;
  try {
    response = digest ? await deps.fetch(request, { cache: 'no-cache', redirect: 'error' }) : await deps.fetch(request);
    if (digest && !await matchesGrammarResponse(response, digest, keyUrl)) throw new Error('Unverified grammar response');
  } catch {
    let serving: ServingInfo | undefined;
    try {
      serving = await deps.serving(content.lang);
    } catch {
      serving = undefined;
    }

    const reason = missReason(content.path, serving);

    if (ctx.clientId) {
      try {
        await deps.postToClient(ctx.clientId, {
          type: 'polku-offline-miss',
          url: request.url,
          reason,
        });
      } catch {
        // Posting the miss reason must not change the response.
      }
    }

    return new Response(null, {
      status: 504,
      headers: { 'x-polku-offline': 'miss' },
    });
  }

  if (response.ok && !request.headers.has(DOWNLOAD_FETCH_HEADER)) {
    try {
      ctx.waitUntil(storeContent(deps, key, response.clone()));
    } catch {
      // A failed store schedule must not change the fetched response.
    }
  }

  return response;
}
