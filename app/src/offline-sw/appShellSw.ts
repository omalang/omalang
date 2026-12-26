import { createCapGuard } from '../lib/offline/capGuard';
import { postCapPressure } from './capPressure';
import type { PressureClients } from './capPressure';
import { NETWORK_RESTORED_MESSAGE, trackNetwork } from './networkRestored';
import { dropRow, recordFile } from '../lib/offline/ledger';
import { offlineDb } from '../lib/offline/offlineDb';
import { passThrough, swOfflineEnabled } from './offlineGate';
import { intent, listRecords, putRecord, type LangPins } from '../lib/offline/componentRecords';
import { reserveFor } from '../lib/offline/storageManager';
import { OMALANG_LANGUAGE_ALLOWLIST } from '../lib/productConfig';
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
  classifyFamily,
  handleNavigation,
  handleRsc,
  NAV_CACHE,
  storeDocument,
  type NavigationDeps,
} from './navigationRoute';
import { createDocumentStoreDeps } from './documentStore';
import { grammarArtifactDigest, grammarPeer, grammarRequest, GRAMMAR_IDENTITY_MESSAGE, GRAMMAR_IDENTITY_VERSION,
  isPublicGrammarReferenceLocation, matchGrammarAsset, type GrammarIdentityTable } from '../lib/offline/grammarIdentity';
import {
  getReleaseFiles,
  pinKey,
  recordDiscovered,
  recordPointer,
  releaseLists,
  selectServingRelease,
  snapshotForBuild,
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
  publishedReaderPath,
  type ReaderDeps,
  type ReaderPublication,
} from './runtimeCaches';
import {
  handlePrime,
  parsePrime,
  type PrimeDeps,
} from './primeRoute';

declare const __APP_SHELL__: ShellData & {
  omalang?: { languages: readonly string[]; reader: ReaderPublication };
  grammar?: GrammarIdentityTable;
};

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
  active?: Pick<ServiceWorker, 'postMessage'> | null;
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
const omalang = __APP_SHELL__.omalang;
const grammar = __APP_SHELL__.grammar ?? {};
const routeFamilies = (__APP_SHELL__.families as NavigationDeps['families']) ?? [];

const ASSET_NAMESPACE = /^\/(content|sections)(?:\/|$)/i;

function admitsAsset(url: URL): boolean {
  if (!omalang) return true;
  const { pathname } = url;
  // Recognize encoded, case-folded and separator aliases before routing. Only
  // canonical asset paths may reach either caches or the static host.
  const decoded = pathname.replace(/%(?:25)*([0-9a-f]{2})/gi, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );
  const normalized = new URL(url.origin + decoded.replace(/[/\\]+/g, '/')).pathname;
  const namespace = ASSET_NAMESPACE.exec(pathname)?.[1] ?? ASSET_NAMESPACE.exec(normalized)?.[1];
  if (!namespace) return true;
  if (pathname !== normalized || pathname.includes('%')) return false;
  if (namespace === 'sections') return publishedReaderPath(omalang.reader, pathname);
  if (namespace !== 'content') return false;

  const [, , course, ...rest] = pathname.split('/');
  // Shared content files are top-level JSON. Course files have a language directory.
  if (rest.length === 0 && course?.endsWith('.json')) return true;
  return omalang.languages.includes(course);
}

function admitsPrime(url: URL, document: boolean): boolean {
  if (url.origin !== sw.location.origin || !admitsAsset(url)) return false;
  const grammarPath = grammarRequest(url.pathname);
  if (grammarPath && !admitsGrammarPath(url, grammarPath)) return false;
  if (!omalang || !document) return true;
  if (isPublicGrammarReferenceLocation(url.pathname, url.searchParams)) {
    const markers = url.searchParams.getAll('reference');
    if (markers.length !== 1 || !omalang.languages.includes(markers[0])) return false;
  }
  if (url.searchParams.getAll('lang').some((lang) => !omalang.languages.includes(lang))) return false;

  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname).replace(/\/$/, '');
  } catch {
    return false;
  }
  if (pathname === '/reader' || pathname.startsWith('/reader/')) {
    if (!omalang.languages.some((lang) => lang === 'fi' || lang === 'sv')) return false;
    // Imported documents live on the device. Their addresses carry no course
    // identity and do not need a network or navigation-cache copy.
    if (classifyFamily(routeFamilies, pathname)?.family === '/reader/[documentId]') return false;
    const reader = /^\/reader\/(section|document)\/([^/]+)$/.exec(pathname);
    if (reader) {
      const [, kind, id] = reader;
      return publishedReaderPath(omalang.reader, `/sections/${id}${kind === 'document' ? '.manifest' : ''}.json`);
    }
  }

  const search = pathname === '/search' && !url.searchParams.has('lang')
    ? rawSearchLanguage(url.searchParams.get('g'))
    : undefined;
  const session = /^\/(?:session|library)\/([^/]+)$/.exec(pathname);
  const grammar = /^\/grammar\/(?:lessons|concepts|practice)\/([a-z]{2})-/.exec(pathname);
  const course = search ?? (session && rawSessionLanguage(session[1])) ?? grammar?.[1];
  return course === undefined || omalang.languages.includes(course);
}

function admitsGrammarPath(url: URL, path: NonNullable<ReturnType<typeof grammarRequest>>): boolean {
  if (!path.canonical) return false;
  return path.pointer
    ? url.pathname === `/content/${path.lang}/grammar/catalog.pointer.json`
    : grammarArtifactDigest(grammar[path.lang], url.pathname) !== undefined;
}

// Match linkedSearchLanguage in searchIdentity.ts without loading the
// Search client and its content modules into the worker.
function rawSearchLanguage(group: string | null): string | undefined {
  if (!group) return undefined;
  try {
    const key: unknown = JSON.parse(group);
    if (!Array.isArray(key)) return undefined;
    if (key[2] === 'card' && typeof key[0] === 'string') return key[0];
    if (key[0] === 'error' && typeof key[1] === 'string') return key[1];
  } catch {
    // Older and malformed selections carry no course identity.
  }
}

// Keep the raw identity from lessonLinkLanguage in content.ts. The page's
// admitted-default fallback would hide the course named in the prime target.
function rawSessionLanguage(id: string): string | undefined {
  const [kind, course] = id.split(':', 2);
  if (['custom', 'reading', 'daily'].includes(kind) && course !== undefined) return course;
  const separator = id.lastIndexOf(':');
  if (separator < 0) return undefined;
  const suffix = id.slice(separator + 1);
  return OMALANG_LANGUAGE_ALLOWLIST.find((code) => code === suffix);
}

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

function respond(
  event: FetchEventLike,
  handler: Response | (() => Promise<Response>),
  networkOnly = () => passThrough(event.request, event.preloadResponse, (r) => sw.fetch(r)),
): void {
  const response = typeof handler === 'function'
    ? swOfflineEnabled(offlineDb).then((on) => on ? handler() : networkOnly())
    : handler;
  event.respondWith(response);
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
    families: routeFamilies,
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
    grammar,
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
      const url = new URL(key);
      const digest = grammarArtifactDigest(grammar[lang], url.pathname);
      if (digest) return Boolean(await matchGrammarAsset((entry) => cache.match(entry), url, digest));
      return Boolean(await cache.match(key));
    },
    storeContent: (url, res) => storeContent(contentDeps(), url, res),
    recordManifest: recordDiscovered,
    admits: admitsPrime,
  };
}

function pointerDeps(): PointerDeps {
  return {
    fetch: trackedFetch as PointerDeps['fetch'],
    grammar,
    recordDiscovered,
    recordPointer: (lang, path, body) => recordPointer(lang, path, body, __APP_SHELL__.buildId, grammar[lang]),
    serving: selectServingRelease,
    snapshot: (lang, path) => snapshotForBuild(lang, path, __APP_SHELL__.buildId, grammar[lang]),
  };
}

function readerDeps(): ReaderDeps {
  return {
    caches: sw.caches,
    fetch: trackedFetch as ReaderDeps['fetch'],
    guard: capGuard,
    touch: touchDocument,
    publication: omalang?.reader,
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
  const data = event.data as { type?: unknown; lang?: unknown } | undefined;
  if (!data || typeof data.type !== 'string') return;

  if (data.type === GRAMMAR_IDENTITY_MESSAGE) {
    const identity = typeof data.lang === 'string' ? grammar[data.lang] : undefined;
    event.ports?.[0]?.postMessage({ version: GRAMMAR_IDENTITY_VERSION, buildId: __APP_SHELL__.buildId,
      pointerSha256: identity?.pointerSha256 });
    return;
  }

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
      const incumbent = sw.registration.active;
      if (incumbent && (!await grammarPeer(incumbent) || sw.registration.active !== incumbent)) return;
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
  if (request.method !== 'GET' && (!omalang || request.method !== 'HEAD')) return;

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== sw.location.origin) return;

  if (!admitsAsset(url)) {
    respond(event, new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } }));
    return;
  }

  const grammarPath = grammarRequest(url.pathname);
  if (grammarPath && !admitsGrammarPath(url, grammarPath)) {
    respond(event, async () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } }));
    return;
  }

  if (matchReader(url.pathname)) {
    const ctx = { waitUntil: (promise: Promise<unknown>) => event.waitUntil(promise) };
    respond(
      event,
      () => handleReader(readerDeps(), request, ctx),
      omalang ? () => handleReader(readerDeps(), request, ctx, false) : undefined,
    );
    return;
  }

  if (request.method !== 'GET') return;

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
