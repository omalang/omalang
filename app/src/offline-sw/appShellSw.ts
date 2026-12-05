import { createCapGuard } from '../lib/offline/capGuard';
import { postCapPressure } from './capPressure';
import type { PressureClients } from './capPressure';
import { NETWORK_RESTORED_MESSAGE, trackNetwork } from './networkRestored';
import { dropRow, recordFile } from '../lib/offline/ledger';
import { offlineDb } from '../lib/offline/offlineDb';
import { passThrough, swOfflineEnabled } from './offlineGate';
import { intent, listRecords, putRecord, type LangPins } from '../lib/offline/componentRecords';
import { reserveFor } from '../lib/offline/storageManager';
import {
  activateGeneration,
  generationBuildIds,
  precache,
  pruneGenerations,
  readMarker,
  shellStatus,
  type CacheStorageLike,
  type ShellCacheDeps,
  type ShellData,
} from './shellCache';
import {
  handleHello,
  liveGenerations,
  parseHello,
  type RegistryDeps,
} from './clientsRegistry';
import {
  legacyCachesPresent,
  legacyCleanup,
  latestRow,
  matchLegacyAsset,
  type LegacyDeps,
} from './legacyCleanup';
import { applyHealth, createHealthRunner, type HealthDeps } from './healthCheck';
import { handleStatic, shellFilePaths, type StaticRouteDeps } from './staticRoute';
import {
  handleNavigation,
  handleRsc,
  NAV_CACHE,
  storeDocument,
  type NavigationDeps,
} from './navigationRoute';
import { createDocumentStoreDeps } from './documentStore';
import {
  getReleaseFiles,
  pinKey,
  recordDiscovered,
  recordPointer,
  releaseLists,
  selectServingRelease,
  snapshotFor,
  type ReleaseLists,
} from '../lib/offline/releaseStore';
import {
  handlePointer,
  matchPointer,
  type PointerDeps,
} from './pointerRoute';
import {
  contentCacheName,
  handleContent,
  matchContent,
  storeContent,
  type ContentDeps,
  type ReleaseCandidate,
  type ServingInfo,
} from './contentRoute';
import {
  handleReader,
  matchReader,
  type ReaderDeps,
} from './runtimeCaches';
import {
  handlePrime,
  parsePrime,
  type PrimeDeps,
} from './primeRoute';

declare const __APP_SHELL__: ShellData;

interface MessagePortLike {
  postMessage(message: unknown): void;
}

interface ClientLike {
  postMessage(message: unknown): void;
}

interface ClientsLike {
  claim(): Promise<void>;
  get(id: string): Promise<ClientLike | undefined>;
  matchAll(options?: {
    type?: 'window' | 'all';
    includeUncontrolled?: boolean;
  }): Promise<Array<ClientLike & { id: string }>>;
}

interface RegistrationLike {
  active?: unknown;
  waiting?: unknown;
  installing?: unknown;
  navigationPreload?: {
    enable(): Promise<void>;
  };
  update?(): Promise<unknown>;
}

interface ExtendableEventLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface MessageEventLike extends ExtendableEventLike {
  data?: unknown;
  ports?: MessagePortLike[];
  source?: { id?: string; postMessage(message: unknown): void } | null;
}

interface FetchEventLike extends ExtendableEventLike {
  request: Request;
  clientId?: string;
  preloadResponse?: Promise<Response | undefined>;
  respondWith(response: Promise<Response> | Response): void;
}

interface ServiceWorkerSelf {
  caches: CacheStorageLike;
  fetch: typeof fetch;
  location: { origin: string };
  navigator?: { onLine?: boolean };
  registration: RegistrationLike;
  clients: ClientsLike;
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install', listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: 'activate', listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEventLike) => void): void;
  __APP_SHELL__?: ShellData;
}

const sw = self as unknown as ServiceWorkerSelf;
sw.__APP_SHELL__ = __APP_SHELL__;
const shellFiles = shellFilePaths(__APP_SHELL__.entries);

const trackedFetch = trackNetwork(sw.fetch.bind(sw) as typeof fetch, {
  now: () => Date.now(),
  notify: () => {
    void sw.clients.matchAll({ type: 'window' })
      .then((clients) => {
        for (const client of clients) client.postMessage({ type: NETWORK_RESTORED_MESSAGE });
      })
      .catch(() => undefined);
  },
});

function respond(event: FetchEventLike, handler: () => Promise<Response>): void {
  event.respondWith(
    swOfflineEnabled(offlineDb).then((on) =>
      on
        ? handler()
        : passThrough(event.request, event.preloadResponse, (r) => sw.fetch(r))
    )
  );
}

const capGuard = createCapGuard();
capGuard.onCapPressure((layer) => {
  void postCapPressure(sw.clients as unknown as PressureClients, layer);
});

async function touchDocument(key: string): Promise<void> {
  const db = await offlineDb();
  const row = await db.get('ledger', key);
  if (row) {
    await db.put('ledger', { ...row, lastUsed: Date.now() });
  }
}

function navigationDeps(): NavigationDeps {
  return {
    caches: sw.caches,
    ...createDocumentStoreDeps({ caches: sw.caches, guard: capGuard }),
    fetch: trackedFetch as NavigationDeps['fetch'],
    buildId: __APP_SHELL__.buildId,
    origin: sw.location.origin,
    families: (__APP_SHELL__.families as NavigationDeps['families']) ?? [],
    redirects: (__APP_SHELL__.redirects as NavigationDeps['redirects']) ?? [],
    touch: touchDocument,
  };
}

function makeGzipSize(): ((response: Response) => Promise<number>) | undefined {
  const ctor = (globalThis as {
    CompressionStream?: new (format: string) => unknown;
  }).CompressionStream;
  if (!ctor) return undefined;

  return async (response) => {
    if (!response.body) throw new Error('shell-empty-response');
    const compressed = response.clone().body!.pipeThrough(
      new ctor('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    );
    return (await new Response(compressed).arrayBuffer()).byteLength;
  };
}

const gzipSize = makeGzipSize();

const shellDeps: ShellCacheDeps = {
  caches: sw.caches,
  fetch: sw.fetch.bind(sw) as ShellCacheDeps['fetch'],
  origin: sw.location.origin,
  record: (row) => recordFile(row as Parameters<typeof recordFile>[0]),
  drop: (key) => dropRow(key),
  now: () => Date.now(),
  ...(gzipSize ? { gzipSize } : {}),
};

function healthDeps(): HealthDeps {
  return {
    shell: shellDeps,
    data: __APP_SHELL__,
    online: () => sw.navigator?.onLine !== false,
    updateRegistration: () => sw.registration.update?.() ?? Promise.resolve(),
    records: () => listRecords(),
    pins: async (langs) => {
      const db = await offlineDb();
      const result = new Map<string, LangPins>();
      for (const lang of langs) {
        const retained = await db.get('pins', pinKey(lang, 'retained'));
        const staging = await db.get('pins', pinKey(lang, 'staging'));
        const discovered = await db.get('pins', pinKey(lang, 'discovered'));
        result.set(lang, {
          retained: typeof retained === 'string' ? retained : undefined,
          staging: typeof staging === 'string' ? staging : undefined,
          discovered: typeof discovered === 'string' ? discovered : undefined,
          intent: await intent(lang),
        });
      }
      return result;
    },
    reservations: async () => {
      const db = await offlineDb();
      return db.getAll('reservations');
    },
    releaseFiles: getReleaseFiles,
    putRecord,
    reserve: (ref, bytes) => reserveFor(ref, bytes, 'repair', { guard: capGuard }),
    ledgerRows: async () => {
      const db = await offlineDb();
      return db.getAll('ledger');
    },
    dropRow,
    now: () => Date.now(),
  };
}

const health = createHealthRunner(healthDeps);

function registryDeps(): RegistryDeps {
  return {
    activeBuildId: __APP_SHELL__.buildId,
    rows: async () => {
      const db = await offlineDb();
      return db.getAll('shellClients');
    },
    put: async (row) => {
      const db = await offlineDb();
      await db.put('shellClients', row);
    },
    remove: async (clientId) => {
      const db = await offlineDb();
      await db.delete('shellClients', clientId);
    },
    liveClientIds: async () => {
      const clients = await sw.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      return clients.map((client) => client.id);
    },
    updatePending: () => Boolean(sw.registration.waiting || sw.registration.installing),
    readMarker: () => readMarker(shellDeps),
    prune: (order, live) => pruneGenerations(shellDeps, __APP_SHELL__.buildId, order, live),
    legacy: async () => {
      await postLegacyCheck();
      await legacyCleanup(legacyDeps());
    },
    health: () => health.run(),
    now: () => Date.now(),
  };
}

function legacyDeps(): LegacyDeps {
  return {
    caches: sw.caches,
    origin: sw.location.origin,
    rows: async () => {
      const db = await offlineDb();
      return db.getAll('shellClients');
    },
    allIds: async () => {
      const clients = await sw.clients.matchAll({
        type: 'all',
        includeUncontrolled: true,
      });
      return clients.map((client) => client.id);
    },
    controlledIds: async () => {
      const clients = await sw.clients.matchAll({ type: 'all' });
      return clients.map((client) => client.id);
    },
    windowIds: async () => {
      const clients = await sw.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      return clients.map((client) => client.id);
    },
    knownBuilds: async () => {
      const builds = new Set(generationBuildIds(await sw.caches.keys()));
      builds.add(__APP_SHELL__.buildId);
      return builds;
    },
  };
}

async function postLegacyCheck(): Promise<void> {
  try {
    const clients = await sw.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });

    for (const client of clients) {
      try {
        client.postMessage({ type: 'polku-legacy-cloze-check' });
      } catch {
        // One gone client must not stop the others.
      }
    }
  } catch {
    // The check is best-effort.
  }
}

function postToClient(clientId: string, message: unknown): Promise<void> {
  if (!clientId) return Promise.resolve();

  return sw.clients.get(clientId).then((client) => {
    client?.postMessage(message);
  }).catch(() => undefined);
}

async function releaseLookup(
  lang: string,
  release: string,
): Promise<{ lists?: ReleaseLists; manifest?: unknown }> {
  const lists = await releaseLists(lang, release);
  let manifest: unknown;

  try {
    const db = await offlineDb();
    const row = await db.get('snapshots', [lang, release, 'manifest.json']);
    if (row && typeof row.body === 'string') {
      manifest = JSON.parse(row.body);
    }
  } catch {
    manifest = undefined;
  }

  const result: { lists?: ReleaseLists; manifest?: unknown } = {};
  if (lists !== undefined) result.lists = lists;
  if (manifest !== undefined) result.manifest = manifest;
  return result;
}

async function contentCandidates(lang: string): Promise<ReleaseCandidate[]> {
  const db = await offlineDb();
  const pins = await Promise.all([
    db.get('pins', pinKey(lang, 'retained')),
    db.get('pins', pinKey(lang, 'staging')),
    db.get('pins', pinKey(lang, 'discovered')),
  ]);

  const releases: string[] = [];
  for (const value of pins) {
    if (typeof value !== 'string' || value.length === 0) continue;
    if (!releases.includes(value)) releases.push(value);
  }

  const candidates: ReleaseCandidate[] = [];
  for (const release of releases) {
    const lookup = await releaseLookup(lang, release);
    candidates.push({ release, ...lookup });
  }
  return candidates;
}

async function contentServing(lang: string): Promise<ServingInfo | undefined> {
  const release = await selectServingRelease(lang);
  if (release === undefined) return undefined;

  const lookup = await releaseLookup(lang, release);
  return { release, ...lookup };
}

function contentDeps(): ContentDeps {
  return {
    caches: sw.caches,
    fetch: trackedFetch as ContentDeps['fetch'],
    guard: capGuard,
    candidates: contentCandidates,
    serving: contentServing,
    postToClient,
  };
}

function primeDeps(): PrimeDeps {
  const nav = navigationDeps();

  return {
    origin: sw.location.origin,
    buildId: __APP_SHELL__.buildId,
    caches: sw.caches,
    fetch: trackedFetch as PrimeDeps['fetch'],
    families: nav.families,
    redirects: nav.redirects,
    navCache: nav.navCache,
    touch: nav.touch,
    storeDocument: (url, res) => storeDocument(navigationDeps(), url, res),
    contentPresent: async (lang, key) => {
      const cache = await sw.caches.open(contentCacheName(lang));
      return Boolean(await cache.match(key));
    },
    storeContent: (url, res) => storeContent(contentDeps(), url, res),
    recordManifest: recordDiscovered,
  };
}

function pointerDeps(): PointerDeps {
  return {
    fetch: trackedFetch as PointerDeps['fetch'],
    recordDiscovered,
    recordPointer,
    serving: selectServingRelease,
    snapshot: async (lang, path) => {
      const release = await selectServingRelease(lang);
      if (release === undefined) return undefined;

      const row = await snapshotFor(lang, path);
      return row ? { body: row.body, release } : undefined;
    },
  };
}

function readerDeps(): ReaderDeps {
  return {
    caches: sw.caches,
    fetch: trackedFetch as ReaderDeps['fetch'],
    guard: capGuard,
    touch: touchDocument,
  };
}

function staticDeps(): StaticRouteDeps {
  return {
    caches: sw.caches,
    fetch: trackedFetch as StaticRouteDeps['fetch'],
    buildId: __APP_SHELL__.buildId,
    extraFallback: (url) => matchLegacyAsset(sw.caches, url),
    postToClient,
  };
}

sw.addEventListener('install', (event) => {
  const firstInstall = !sw.registration.active;

  event.waitUntil((async () => {
    if (await swOfflineEnabled(offlineDb)) {
      await precache(shellDeps, __APP_SHELL__);
    }
    if (firstInstall) await sw.skipWaiting();
  })());
});

sw.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    if (!(await swOfflineEnabled(offlineDb))) return;

    const pending = Boolean(sw.registration.waiting || sw.registration.installing);
    const live = await liveGenerations(registryDeps());

    await activateGeneration(shellDeps, __APP_SHELL__.buildId, {
      pruneAllowed: !pending && !live.unknownClient,
      liveBuildIds: live.liveBuildIds,
    });

    const navigationPreload = sw.registration.navigationPreload;
    if (navigationPreload) {
      try {
        await navigationPreload.enable();
      } catch {
        // Navigation preload is optional.
      }
    }

    await sw.clients.claim();
    await postLegacyCheck();
  })());
});

sw.addEventListener('message', (event) => {
  const data = event.data as { type?: unknown } | undefined;
  if (!data || typeof data.type !== 'string') return;

  if (data.type === 'polku-status') {
    event.waitUntil((async () => {
      const status = await shellStatus(shellDeps, __APP_SHELL__);
      const port = event.ports?.[0];
      let legacyCleanupDone = false;
      try {
        legacyCleanupDone = !(await legacyCachesPresent(sw.caches));
      } catch {
        legacyCleanupDone = false;
      }
      if (port) {
        port.postMessage({
          ...applyHealth(status, health.lastOk()),
          legacyCleanupDone,
        });
      }
    })());
    return;
  }

  if (data.type === 'polku-hello') {
    const hello = parseHello(data);
    if (!hello) return;

    event.waitUntil((async () => {
      if (!(await swOfflineEnabled(offlineDb))) return;

      const reply = await handleHello(registryDeps(), event.source?.id, hello);
      const target = event.ports?.[0] ?? event.source;
      try {
        target?.postMessage(reply);
      } catch {
        // The requesting page may have gone away.
      }
    })());
    return;
  }

  if (data.type === 'polku-claim') {
    event.waitUntil((async () => {
      if (!(await swOfflineEnabled(offlineDb))) return;

      let rows: Awaited<ReturnType<LegacyDeps['rows']>> = [];
      try {
        const db = await offlineDb();
        rows = await db.getAll('shellClients');
      } catch {
        rows = [];
      }

      const latest = latestRow(rows) as { noclaim?: unknown } | undefined;
      if (latest?.noclaim !== true) {
        try {
          await sw.clients.claim();
        } catch {
          // Cleanup still runs after a failed claim.
        }
      }

      await legacyCleanup(legacyDeps());
    })());
    return;
  }

  if (data.type === 'polku-activate-shell') {
    event.waitUntil((async () => {
      if (!(await swOfflineEnabled(offlineDb))) return;
      await sw.skipWaiting();
    })());
    return;
  }

  if (data.type === 'polku-prime') {
    const req = parsePrime(data, sw.location.origin);
    if (!req) return;

    event.waitUntil((async () => {
      if (!(await swOfflineEnabled(offlineDb))) return;

      const reply = await handlePrime(primeDeps(), req);
      try {
        event.source?.postMessage(reply);
      } catch {
        // The requesting page may have gone away.
      }
    })());
  }
});

sw.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== sw.location.origin) return;

  if (url.pathname.startsWith('/_next/static/') || shellFiles.has(url.pathname)) {
    respond(event, () => handleStatic(staticDeps(), request, event.clientId ?? ''));
    return;
  }

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;

  const content = matchContent(url.pathname);
  if (content) {
    respond(event, () => handleContent(contentDeps(), request, {
      waitUntil: (promise) => event.waitUntil(promise),
      clientId: event.clientId ?? '',
    }));
    return;
  }

  const pointer = matchPointer(url.pathname);
  if (pointer) {
    respond(event, () => handlePointer(pointerDeps(), request, {
      waitUntil: (promise) => event.waitUntil(promise),
    }));
    return;
  }

  if (matchReader(url.pathname)) {
    respond(event, () => handleReader(readerDeps(), request, {
      waitUntil: (promise) => event.waitUntil(promise),
    }));
    return;
  }

  if (request.headers.get('RSC') === '1') {
    respond(event, () => handleRsc(navigationDeps(), request));
    return;
  }

  if (request.mode === 'navigate') {
    respond(event, () => handleNavigation(navigationDeps(), request, {
      preload: event.preloadResponse,
      waitUntil: (promise) => event.waitUntil(promise),
    }));
    return;
  }
});
