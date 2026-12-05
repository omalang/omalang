import type { ComponentRecord, LedgerRow, Reservation } from '../lib/offline/offlineDb';
import type { LangPins } from '../lib/offline/componentRecords';
import { fileKey, protectedSet } from '../lib/offline/componentRecords';
import {
  PRECACHE_CONCURRENCY,
  activateGeneration,
  assertShellResponse,
  generationCacheName,
  MARKER_CACHE,
  readMarker,
  type ShellCacheDeps,
  type ShellData,
  type ShellStatus,
} from './shellCache';
import { contentCacheName } from './contentRoute';
import { NAV_CACHE } from './navigationRoute';

export interface RepairRef { lang: string; key: string; component: string }

export interface HealthResult {
  ok: boolean;
  repairedShell: number;
  missingRefs: RepairRef[];
  refused: RepairRef[];
}

export interface HealthDeps {
  shell: ShellCacheDeps;
  data: ShellData;
  online(): boolean;
  updateRegistration(): Promise<unknown>;
  records(): Promise<ComponentRecord[]>;
  pins(langs: readonly string[]): Promise<Map<string, LangPins>>;
  reservations(): Promise<Reservation[]>;
  releaseFiles(lang: string, release: string, component: string): Promise<unknown>;
  putRecord(record: ComponentRecord): Promise<void>;
  reserve(ref: RepairRef, bytes: number): Promise<{ ok: true; reservation: Reservation } | { ok: false; reason: 'cap' }>;
  ledgerRows(): Promise<LedgerRow[]>;
  dropRow(key: string): Promise<void>;
  now(): number;
}

type CachesLike = ShellCacheDeps['caches'];

function toHref(key: unknown, origin: string): string | undefined {
  if (typeof key === 'string') {
    try {
      return new URL(key, origin).href;
    } catch {
      return key;
    }
  }

  if (key instanceof URL) return key.href;

  if (key && typeof key === 'object') {
    const url = (key as { url?: unknown }).url;
    if (typeof url === 'string') {
      try {
        return new URL(url, origin).href;
      } catch {
        return url;
      }
    }
  }

  return undefined;
}

async function cacheKeySet(
  caches: CachesLike,
  cacheName: string,
  cacheNames: readonly string[],
  origin: string,
): Promise<Set<string>> {
  const urls = new Set<string>();
  if (!cacheNames.includes(cacheName)) return urls;

  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (const key of keys) {
    const href = toHref(key, origin);
    if (href !== undefined) urls.add(href);
  }

  return urls;
}

function requestedPathname(requestedUrl: string, origin: string): string {
  try {
    return new URL(requestedUrl, origin).pathname;
  } catch {
    return '';
  }
}

function isSentencesRecord(record: ComponentRecord): boolean {
  return typeof record.key === 'string' && record.key.startsWith('sentences:');
}

function audioPrefix(lang: string): string {
  return `polku-audio-v1-${lang}-`;
}

export function missingFromList(
  lang: string,
  component: string,
  files: unknown,
  present: ReadonlySet<string>,
  origin: string,
): { urls: string[]; bytes: number } | undefined {
  if (!files || typeof files !== 'object') return undefined;

  const list = (files as { files?: unknown }).files;
  if (!Array.isArray(list)) return undefined;

  const urls: string[] = [];
  let bytes = 0;

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;

    const rawKey = component === 'audio'
      ? (item as { url?: unknown }).url
      : (item as { path?: unknown }).path;

    if (typeof rawKey !== 'string' || rawKey.length === 0) continue;

    const url = component === 'audio'
      ? rawKey
      : rawKey.startsWith('/')
        ? new URL(rawKey, origin).href
        : new URL('/content/' + lang + '/' + rawKey, origin).href;

    if (present.has(url)) continue;

    urls.push(url);

    const rawBytes = (item as { bytes?: unknown }).bytes;
    if (typeof rawBytes === 'number' && Number.isFinite(rawBytes)) {
      bytes += rawBytes;
    }
  }

  return { urls, bytes };
}

export async function healthCheck(deps: HealthDeps): Promise<HealthResult> {
  let ok = false;
  let repairedShell = 0;
  const missingRefs: RepairRef[] = [];
  const refused: RepairRef[] = [];

  const origin = deps.shell.origin;

  try {
    const names = await deps.shell.caches.keys();
    const marker = names.includes(MARKER_CACHE)
      ? await readMarker(deps.shell)
      : undefined;
    const generation = generationCacheName(deps.data.buildId);
    const markerGeneration = marker ? generationCacheName(marker.buildId) : undefined;
    const markerBad = !marker || markerGeneration === undefined || !names.includes(markerGeneration);
    const markerGoodOther = Boolean(
      marker
      && marker.buildId !== deps.data.buildId
      && names.includes(generationCacheName(marker.buildId)),
    );

    if (markerGoodOther) {
      ok = false;
    } else {
      let present = new Set<string>();
      if (names.includes(generation)) {
        present = await cacheKeySet(deps.shell.caches, generation, names, origin);
      }

      const remaining = new Set<string>();
      for (const entry of deps.data.entries) {
        const url = new URL(entry.url, origin).href;
        if (!present.has(url)) remaining.add(url);
      }

      let updateCalled = false;

      if (deps.online() && remaining.size > 0) {
        const cache = await deps.shell.caches.open(generation);
        const urls = Array.from(remaining);

        for (let start = 0; start < urls.length; start += PRECACHE_CONCURRENCY) {
          const chunk = urls.slice(start, start + PRECACHE_CONCURRENCY);

          await Promise.all(chunk.map(async (url) => {
            try {
              const response = await deps.shell.fetch(url, {
                credentials: 'same-origin',
                cache: 'no-store',
              });

              const pathname = requestedPathname(url, origin);
              if (response.status === 404 && pathname.startsWith('/_next/') && !updateCalled) {
                updateCalled = true;
                try {
                  await deps.updateRegistration();
                } catch {
                  // A failed update must not stop the repair.
                }
              }

              assertShellResponse(response, origin);
              if (response.body === null) throw new Error('shell-empty-response');

              await cache.put(url, response.clone());
              remaining.delete(url);
              repairedShell += 1;
            } catch {
              // Leave this entry missing and continue with the others.
            }
          }));
        }
      }

      if (repairedShell > 0) {
        await deps.shell.record({
          key: 'shell:' + deps.data.buildId,
          layer: 'shell',
          lang: '',
          refs: [],
          bytes: deps.data.encodedBytes,
          lastUsed: deps.now(),
        });
      }

      let markerCurrent = marker?.buildId === deps.data.buildId;

      if (markerBad && remaining.size === 0 && deps.online()) {
        await activateGeneration(deps.shell, deps.data.buildId, {
          pruneAllowed: false,
          liveBuildIds: [],
        });
        markerCurrent = true;
      }

      ok = markerCurrent && remaining.size === 0;
    }
  } catch {
    ok = false;
  }

  try {
    const records = await deps.records();
    const langs = Array.from(new Set(records.map((record) => record.lang)));
    const pins = await deps.pins(langs);
    const reservations = await deps.reservations();
    const prot = protectedSet(pins, records, reservations, {});
    const cacheNames = await deps.shell.caches.keys();
    const cacheKeyCache = new Map<string, Set<string>>();

    const presentFor = async (lang: string, component: string): Promise<Set<string>> => {
      const wanted: string[] = [];

      if (component === 'audio') {
        const prefix = audioPrefix(lang);
        for (const name of cacheNames) {
          if (name.startsWith(prefix)) wanted.push(name);
        }
      } else {
        wanted.push(contentCacheName(lang));
      }

      const result = new Set<string>();

      for (const name of wanted) {
        if (!cacheNames.includes(name)) continue;

        let keys = cacheKeyCache.get(name);
        if (!keys) {
          keys = await cacheKeySet(deps.shell.caches, name, cacheNames, origin);
          cacheKeyCache.set(name, keys);
        }

        for (const key of keys) result.add(key);
      }

      return result;
    };

    for (const record of records) {
      if (
        record.state !== 'done'
        && record.state !== 'incomplete'
        && record.state !== 'refused'
      ) {
        continue;
      }

      if (isSentencesRecord(record)) continue;

      const key = fileKey(record.lang, record.key, record.component);
      if (!prot.files.has(key)) continue;

      try {
        const files = await deps.releaseFiles(record.lang, record.key, record.component);
        const present = await presentFor(record.lang, record.component);
        const missing = missingFromList(
          record.lang,
          record.component,
          files,
          present,
          origin,
        );

        if (!missing || missing.urls.length === 0) continue;

        const ref: RepairRef = {
          lang: record.lang,
          key: record.key,
          component: record.component,
        };

        if (record.state === 'incomplete') {
          missingRefs.push(ref);
          continue;
        }

        if (!deps.online()) {
          if (record.state === 'refused') refused.push(ref);
          else missingRefs.push(ref);
          continue;
        }

        try {
          const reserved = await deps.reserve(ref, missing.bytes);

          if (reserved.ok) {
            await deps.putRecord({
              ...record,
              state: 'incomplete',
              reservationId: reserved.reservation.id,
              updatedAt: deps.now(),
            });
            missingRefs.push(ref);
          } else {
            await deps.putRecord({
              ...record,
              state: 'refused',
              updatedAt: deps.now(),
            });
            refused.push(ref);
          }
        } catch {
          missingRefs.push(ref);
        }
      } catch {
        // A single component failure must not stop the others.
      }
    }
  } catch {
    // Component inspection is best-effort.
  }

  try {
    if (deps.online()) {
      const rows = await deps.ledgerRows();
      const cacheNames = await deps.shell.caches.keys();
      const cacheKeyCache = new Map<string, Set<string>>();

      const keysFor = async (cacheName: string): Promise<Set<string> | undefined> => {
        if (!cacheNames.includes(cacheName)) return undefined;

        let keys = cacheKeyCache.get(cacheName);
        if (!keys) {
          keys = await cacheKeySet(deps.shell.caches, cacheName, cacheNames, origin);
          cacheKeyCache.set(cacheName, keys);
        }

        return keys;
      };

      for (const row of rows) {
        try {
          let shouldDrop = false;

          if (row.layer === 'content') {
            const keys = await keysFor(`polku-content-${row.lang}`);
            const href = toHref(row.key, origin);
            shouldDrop = !keys || href === undefined || !keys.has(href);
          } else if (row.layer === 'document') {
            const keys = await keysFor(NAV_CACHE);
            const href = toHref(row.key, origin);
            shouldDrop = !keys || href === undefined || !keys.has(href);
          } else if (row.layer === 'reader') {
            const keys = await keysFor('polku-reader-sections');
            const href = toHref(row.key, origin);
            shouldDrop = !keys || href === undefined || !keys.has(href);
          } else if (row.layer === 'audio') {
            const href = toHref(row.key, origin);
            let found = false;

            if (href !== undefined) {
              for (const name of cacheNames) {
                if (!name.startsWith('polku-audio-v1-')) continue;
                const keys = await keysFor(name);
                if (keys?.has(href)) {
                  found = true;
                  break;
                }
              }
            }

            shouldDrop = !found;
          } else if (row.layer === 'shell') {
            if (typeof row.key === 'string' && row.key.startsWith('shell:')) {
              const id = row.key.slice('shell:'.length);
              shouldDrop = !cacheNames.includes(generationCacheName(id));
            }
          }

          if (shouldDrop) await deps.dropRow(row.key);
        } catch {
          // One failed drop must not stop the others.
        }
      }
    }
  } catch {
    // Ledger cleanup is best-effort.
  }

  return { ok, repairedShell, missingRefs, refused };
}

export function createHealthRunner(deps: () => HealthDeps): {
  run(): Promise<HealthResult>;
  lastOk(): boolean | undefined;
} {
  let pending: Promise<HealthResult> | undefined;
  let last: boolean | undefined;

  return {
    run() {
      if (pending) return pending;

      const currentDeps = deps();
      const promise = healthCheck(currentDeps).then((result) => {
        last = result.ok;
        return result;
      });

      pending = promise;
      void promise.then(
        () => {
          if (pending === promise) pending = undefined;
        },
        () => {
          if (pending === promise) pending = undefined;
        },
      );

      return promise;
    },
    lastOk() {
      return last;
    },
  };
}

export function applyHealth(status: ShellStatus, lastOk: boolean | undefined): ShellStatus {
  if (lastOk === undefined) return status;

  return {
    ...status,
    healthOk: lastOk,
    prepared: status.markerOk && status.precacheComplete && lastOk,
  };
}
