export interface CacheLike {
  put(request: RequestInfo | URL, response: Response): Promise<void>;
  match(request: RequestInfo | URL): Promise<Response | undefined>;
  keys(): Promise<readonly (Request | string)[]>;
}

export interface CacheStorageLike {
  keys(): Promise<readonly string[]>;
  open(name: string): Promise<CacheLike>;
  delete(name: string): Promise<boolean>;
  match?(request: RequestInfo | URL): Promise<Response | undefined>;
}

export interface ShellEntry {
  url: string;
  kind: string;
  encoded: number;
  estimated?: number;
}

export interface ShellData {
  schema: 1;
  buildId: string;
  cap: number;
  mode: 'full' | 'referenced';
  encodedBytes: number;
  runtimeCacheStatic?: unknown;
  entries: ShellEntry[];
  redirects?: unknown;
  families?: unknown;
}

export interface ShellLedgerRow {
  key: string;
  layer: 'shell';
  lang: string;
  refs: never[];
  bytes: number;
  lastUsed: number;
}

export interface ShellCacheDeps {
  caches: CacheStorageLike;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  origin: string;
  record: (row: ShellLedgerRow) => void | Promise<void>;
  drop: (key: string) => void | Promise<void>;
  now: () => number;
  gzipSize?: (response: Response) => Promise<number>;
}

export const SHELL_PREFIX = 'polku-shell-';
export const MARKER_CACHE = 'polku-shell-active';
export const MARKER_PATH = '/__polku_shell_active';
export const SHELL_MAX_GENERATIONS = 4;
export const PRECACHE_CONCURRENCY = 6;

export function generationCacheName(buildId: string): string {
  return SHELL_PREFIX + buildId;
}

export function generationBuildIds(cacheNames: readonly string[]): string[] {
  return cacheNames
    .filter((name) => name.startsWith(SHELL_PREFIX) && name !== MARKER_CACHE)
    .map((name) => name.slice(SHELL_PREFIX.length));
}

export function prunableGenerations(
  generations: readonly string[],
  activeBuildId: string,
  liveBuildIds: readonly string[],
): string[] {
  const keep = new Set<string>();
  const activeIndex = generations.indexOf(activeBuildId);

  if (activeIndex >= 0) {
    keep.add(activeBuildId);
    if (activeIndex > 0) keep.add(generations[activeIndex - 1]);
  }

  for (const id of liveBuildIds) keep.add(id);

  return generations.filter((id) => !keep.has(id));
}

export function assertShellResponse(response: Response, origin: string): Response {
  let pathname = '';
  try {
    pathname = new URL(response.url, origin).pathname;
  } catch {
    pathname = '';
  }

  if (!response.ok || response.redirected || pathname === '/login') {
    throw new Error('shell-auth-required');
  }

  return response;
}



export async function precache(deps: ShellCacheDeps, data: ShellData): Promise<number> {
  const cacheName = generationCacheName(data.buildId);
  const prepared: Array<{ url: string; response: Response; encoded: number }> = [];
  let total = 0;

  try {
    for (let start = 0; start < data.entries.length; start += PRECACHE_CONCURRENCY) {
      const chunk = data.entries.slice(start, start + PRECACHE_CONCURRENCY);
      const results = await Promise.all(chunk.map(async (entry) => {
        const url = new URL(entry.url, deps.origin).href;
        const response = assertShellResponse(
          await deps.fetch(url, { credentials: 'same-origin', cache: 'no-store' }),
          deps.origin,
        );
        // Binding: every listed shell entry is a real file. A null-body response (204/205)
        // would render blank offline, so fail install before measuring or storing.
        if (response.body === null) throw new Error('shell-empty-response');
        const encoded = deps.gzipSize ? await deps.gzipSize(response) : entry.encoded;
        return { url, response, encoded };
      }));

      for (const result of results) {
        total += result.encoded;
        if (total > data.cap) throw new Error('shell-budget-exceeded');
        prepared.push(result);
      }
    }

    const cache = await deps.caches.open(cacheName);
    for (const entry of prepared) {
      await cache.put(entry.url, entry.response.clone());
    }

    await deps.record({
      key: 'shell:' + data.buildId,
      layer: 'shell',
      lang: '',
      refs: [],
      bytes: total,
      lastUsed: deps.now(),
    });
  } catch (error) {
    await deps.caches.delete(cacheName).catch(() => undefined);
    throw error;
  }

  return total;
}

export async function readMarker(
  deps: ShellCacheDeps,
): Promise<{ buildId: string; order: string[] } | undefined> {
  try {
    const markerUrl = new URL(MARKER_PATH, deps.origin).href;
    const cache = await deps.caches.open(MARKER_CACHE);
    const response = await cache.match(markerUrl);
    if (!response) return undefined;

    const parsed = await response.json() as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;

    const marker = parsed as { buildId?: unknown; order?: unknown };
    if (
      typeof marker.buildId !== 'string'
      || !Array.isArray(marker.order)
      || marker.order.some((id) => typeof id !== 'string')
    ) {
      return undefined;
    }

    return { buildId: marker.buildId, order: marker.order as string[] };
  } catch {
    return undefined;
  }
}

export async function activateGeneration(
  deps: ShellCacheDeps,
  buildId: string,
  options: { pruneAllowed: boolean; liveBuildIds: readonly string[] },
): Promise<void> {
  const previous = await readMarker(deps);
  const order = (previous?.order ?? []).filter((id) => id !== buildId);
  order.push(buildId);

  const markerUrl = new URL(MARKER_PATH, deps.origin).href;
  const markerCache = await deps.caches.open(MARKER_CACHE);
  await markerCache.put(
    markerUrl,
    new Response(JSON.stringify({ buildId, order }), {
      headers: { 'content-type': 'application/json' },
    }),
  );

  if (!options.pruneAllowed) return;

  await pruneGenerations(deps, buildId, order, options.liveBuildIds);
}

export async function pruneGenerations(
  deps: ShellCacheDeps,
  activeBuildId: string,
  order: readonly string[],
  liveBuildIds: readonly string[],
): Promise<void> {
  try {
    const names = await deps.caches.keys();
    const sortedNames = [...names].sort();
    const cacheIds = generationBuildIds(sortedNames);
    const notInOrder = cacheIds.filter((id) => !order.includes(id));
    const generations = [...notInOrder, ...order];
    const toDelete = prunableGenerations(generations, activeBuildId, liveBuildIds);

    for (const id of toDelete) {
      try {
        await deps.caches.delete(generationCacheName(id));
        await deps.drop('shell:' + id);
      } catch {
        // Prune failures must not fail activation; continue with others.
      }
    }
  } catch {
    // Prune failures must not fail activation.
  }
}

export interface ShellStatus {
  buildId: string;
  markerOk: boolean;
  precacheComplete: boolean;
  healthOk: boolean;
  legacyCleanupDone: boolean;
  prepared: boolean;
}

export async function shellStatus(deps: ShellCacheDeps, data: ShellData): Promise<ShellStatus> {
  let markerOk = false;
  let precacheComplete = false;

  try {
    const marker = await readMarker(deps);
    markerOk = marker?.buildId === data.buildId;
  } catch {
    markerOk = false;
  }

  try {
    const cacheName = generationCacheName(data.buildId);
    const names = await deps.caches.keys();
    if (names.includes(cacheName)) {
      const cache = await deps.caches.open(cacheName);
      const keys = await cache.keys();
      const urls = new Set(keys.map((key) => (typeof key === 'string' ? key : key.url)));
      precacheComplete = data.entries.every((entry) => (
        urls.has(new URL(entry.url, deps.origin).href)
      ));
    }
  } catch {
    precacheComplete = false;
  }

  const healthOk = precacheComplete;
  const legacyCleanupDone = false;

  return {
    buildId: data.buildId,
    markerOk,
    precacheComplete,
    healthOk,
    legacyCleanupDone,
    prepared: markerOk && precacheComplete && healthOk,
  };
}
