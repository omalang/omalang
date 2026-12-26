import { measureResponse, type CapGuard } from './capGuard';
import {
  addIntent,
  deleteRecord,
  fileKey,
  getRecord,
  intent,
  listRecords,
  protectedSet,
  removeIntent,
  type LangPins,
} from './componentRecords';
import { getTarget, targetMembership } from './downloadTargets';
import { PREFETCH_NETWORK_POLICY } from './defaults';
import { dropRow, releaseReservation } from './ledger';
import {
  offlineDb,
  type ComponentPurpose,
  type ComponentRecord,
  type ComponentState,
  type FileComponent,
  type LedgerRef,
  type LedgerRow,
} from './offlineDb';
import type { CachePort, NetworkPort } from './ports';
import {
  abandonStaging,
  beginStaging,
  bundleComplete,
  captureBundle,
  getReleaseFiles,
  pinKey,
  releaseLists,
  type Fetcher,
} from './releaseStore';
import { reserveFor } from './storageManager';
import { AUDIO_CLIP_MAX_BYTES } from './planTypes';
import { cacheName as audioCacheName } from '@/lib/audio/store';
import { contentCacheName } from '../../offline-sw/contentRoute';
import { NAV_CACHE } from '../../offline-sw/navigationRoute';

export const DOWNLOAD_CONCURRENCY = 4;
export const DOWNLOAD_NAVIGATION_CACHE = NAV_CACHE;

export interface ReleaseRef {
  lang: string;
  release: string;
  component: FileComponent;
}

export interface ReleaseDownloadApi {
  estimate(ref: ReleaseRef): Promise<{ bytes: number | null; approximate: boolean }>;
  start(ref: ReleaseRef, purpose: ComponentPurpose): Promise<void>;
  pause(ref: ReleaseRef, by?: 'user' | 'system'): void;
  pauseAllForSystem(): Promise<void>;
  resume(ref: ReleaseRef): Promise<void>;
  remove(ref: ReleaseRef): Promise<void>;
  record(ref: ReleaseRef): Promise<ComponentRecord | undefined>;
  subscribe(cb: () => void): () => void;
}

export interface ReleaseDownloadDeps {
  origin: string;
  fetch: (
    url: string,
    init: { signal: AbortSignal; mode?: RequestMode; credentials?: RequestCredentials },
  ) => Promise<Response>;
  cache: CachePort;
  network: NetworkPort;
  guard: CapGuard;
  now: () => number;
  allowMobileData: () => boolean | Promise<boolean>;
  subscribeAllowMobileData?: (cb: () => void) => () => void;
  /**
   * The adapter must use opts.guard when wrapping navigationRoute.storeDocument.
   * Admission has already succeeded; this guard prevents a second admission.
   */
  storeDocument: (
    cacheName: string,
    url: string,
    res: Response,
    opts: { refs: LedgerRef[]; lang: string; guard: CapGuard },
  ) => Promise<boolean>;
}

type LocalComponent = Exclude<FileComponent, 'audio'>;
type TerminalState = 'refused' | 'unavailable';

interface Location {
  cache: string;
  url: string;
  key: string;
  document: boolean;
  layer?: 'audio';
  audio?: boolean;
  bytes?: number | null;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function clearPausedBy(record: ComponentRecord): ComponentRecord {
  if (record.state === 'paused' || record.pausedBy === undefined) return record;
  const next = { ...record };
  delete next.pausedBy;
  return next;
}

function localComponent(value: unknown): value is LocalComponent {
  return value === 'lessons' || value === 'search' || value === 'grammar';
}

function fileComponent(value: unknown): value is FileComponent {
  return localComponent(value) || value === 'audio';
}

function operationKey(ref: ReleaseRef): string {
  return JSON.stringify([ref.lang, ref.release, ref.component]);
}

function location(lang: string, path: string, origin: string): Location {
  const base = new URL(origin);
  const document = path.startsWith('/');
  const resolved = new URL(document ? path : `/content/${lang}/${path}`, base.origin);
  if (base.origin === 'null' || resolved.origin !== base.origin) {
    throw new Error(`Cross-origin release path: ${path}`);
  }
  return {
    cache: document ? DOWNLOAD_NAVIGATION_CACHE : contentCacheName(lang),
    url: `${resolved.pathname}${resolved.search}`,
    key: resolved.href,
    document,
  };
}

function locationKey(item: Location): string {
  return JSON.stringify([item.cache, item.key]);
}

interface AudioListFile {
  url: string;
  bytes: number | null;
}

interface AudioList {
  cache: string;
  origin: string;
  files: AudioListFile[];
}

interface AudioBody {
  body: ArrayBuffer;
  contentType: string;
  length: number;
}

function audioByteLength(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  return undefined;
}

async function measureAudioBody(res: Response): Promise<number> {
  return (await res.clone().arrayBuffer()).byteLength;
}

async function audioList(
  lang: string,
  release: string,
  raw: unknown,
  summary: unknown,
): Promise<AudioList> {
  if (
    !object(summary) ||
    summary.language !== lang ||
    summary.release !== release ||
    !object(summary.components)
  ) {
    throw new Error(`Missing or unreadable audio summary for ${lang}/${release}`);
  }

  const component: unknown = summary.components.audio;
  if (!object(component)) {
    throw new Error(`Unreadable audio component for ${lang}/${release}`);
  }
  const origin = component.origin;
  const audioRelease = component.audioRelease;
  if (!nonEmpty(origin) || !nonEmpty(audioRelease)) {
    throw new Error(`Unreadable audio component for ${lang}/${release}`);
  }

  if (!object(raw) || !Array.isArray(raw.files)) {
    throw new Error(`Missing or unreadable audio list for ${lang}/${release}`);
  }

  const files: AudioListFile[] = [];
  for (const item of raw.files as unknown[]) {
    if (!object(item) || !nonEmpty(item.url)) {
      throw new Error(`Unreadable audio list for ${lang}/${release}`);
    }
    const bytes = audioByteLength(item.bytes);
    if (bytes === undefined) {
      throw new Error(`Unreadable audio list for ${lang}/${release}`);
    }
    let parsed: URL;
    try {
      parsed = new URL(item.url);
    } catch {
      throw new Error(`Unreadable audio list for ${lang}/${release}`);
    }
    if (parsed.protocol !== 'https:' || parsed.origin !== origin) {
      throw new Error(`Unreadable audio list for ${lang}/${release}`);
    }
    files.push({ url: item.url, bytes });
  }

  const lists = await releaseLists(lang, release);
  const urls = lists?.audio;
  if (
    urls === undefined ||
    urls.length !== files.length ||
    urls.some((url, index) => url !== files[index].url)
  ) {
    throw new Error(`Unreadable audio list for ${lang}/${release}`);
  }

  return {
    cache: audioCacheName(lang, audioRelease),
    origin,
    files,
  };
}

// Shared by engine instances. These promises serialize work, not download state.
const languageLocks = new Map<string, Promise<void>>();

async function withLanguage<T>(lang: string, work: () => Promise<T>): Promise<T> {
  const previous = languageLocks.get(lang) ?? Promise.resolve<void>(undefined);
  let unlock: () => void = () => undefined;
  const held: Promise<void> = new Promise<void>((resolve) => { unlock = resolve; });
  const tail: Promise<void> = previous.then((): Promise<void> => held);
  languageLocks.set(lang, tail);
  await previous;
  try {
    return await work();
  } finally {
    unlock();
    if (languageLocks.get(lang) === tail) languageLocks.delete(lang);
  }
}

function mergeRefs(refs: readonly LedgerRef[]): LedgerRef[] {
  const merged = new Map<string, LedgerRef>();
  for (const item of refs) {
    merged.set(JSON.stringify([item.key, item.component]), item);
  }
  return [...merged.values()];
}

async function mergeLedger(
  item: Location,
  lang: string,
  bytes: number,
  refs: readonly LedgerRef[],
  now: number,
  removed?: ReleaseRef,
): Promise<void> {
  const db = await offlineDb();
  const tx = db.transaction('ledger', 'readwrite');
  const done = tx.done;
  void done.catch(() => undefined);
  try {
    const store = tx.objectStore('ledger');
    const current = await store.get(item.key);
    const legacy = await store.get(item.url);
    const previous = current ?? legacy;
    const keep = (row: LedgerRow): LedgerRef[] => row.refs.filter((other) => !(
      removed &&
      row.lang === removed.lang &&
      other.key === removed.release &&
      other.component === removed.component
    ));
    const row: LedgerRow = {
      ...previous,
      key: item.key,
      layer: item.layer ?? (item.document ? 'document' : 'content'),
      lang: previous?.lang ?? lang,
      refs: mergeRefs([
        ...(current ? keep(current) : []),
        ...(legacy && item.url !== item.key ? keep(legacy) : []),
        ...refs,
      ]),
      bytes,
      lastUsed: now,
    };
    await store.put(row);
    if (legacy && item.url !== item.key) await store.delete(item.url);
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

async function localPaths(
  lang: string,
  release: string,
  component: LocalComponent,
  allowMissing = false,
): Promise<readonly string[]> {
  const raw: unknown = await getReleaseFiles(lang, release, component);
  if (raw === undefined && allowMissing) return [];

  if (!object(raw) || !Array.isArray(raw.files)) {
    throw new Error(`Missing or unreadable ${component} list for ${lang}/${release}`);
  }

  const expected: string[] = [];
  for (const item of raw.files as unknown[]) {
    if (!object(item) || !nonEmpty(item.path)) {
      throw new Error(`Unreadable ${component} list for ${lang}/${release}`);
    }
    expected.push(item.path);
  }

  const lists = await releaseLists(lang, release);
  const paths = lists?.[component];
  if (
    paths === undefined ||
    paths.length !== expected.length ||
    paths.some((path, index) => path !== expected[index])
  ) {
    throw new Error(`Unreadable ${component} list for ${lang}/${release}`);
  }
  return paths;
}

interface LocalListEntry {
  path: string;
  bytes: number | null;
}

function listByteLength(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  return null;
}

async function localListEntries(
  lang: string,
  release: string,
  component: LocalComponent,
): Promise<LocalListEntry[]> {
  const raw: unknown = await getReleaseFiles(lang, release, component);
  if (!object(raw) || !Array.isArray(raw.files)) {
    throw new Error(`Missing or unreadable ${component} list for ${lang}/${release}`);
  }

  const expected: string[] = [];
  const entries: LocalListEntry[] = [];
  for (const item of raw.files as unknown[]) {
    if (!object(item) || !nonEmpty(item.path)) {
      throw new Error(`Unreadable ${component} list for ${lang}/${release}`);
    }
    expected.push(item.path);
    entries.push({ path: item.path, bytes: listByteLength(item.bytes) });
  }

  const lists = await releaseLists(lang, release);
  const paths = lists?.[component];
  if (
    paths === undefined ||
    paths.length !== expected.length ||
    paths.some((path, index) => path !== expected[index])
  ) {
    throw new Error(`Unreadable ${component} list for ${lang}/${release}`);
  }
  return entries;
}

function scopedFiles<T>(
  items: readonly T[],
  membership: ReadonlySet<string>,
  keyOf: (item: T) => string,
  component: FileComponent,
): T[] {
  const present = new Set(items.map((item) => keyOf(item)));
  for (const key of membership) {
    if (!present.has(key)) {
      throw new Error('Missing target file in ' + component + ' list');
    }
  }
  return items.filter((item) => membership.has(keyOf(item)));
}

function scopedEstimate(
  bytes: readonly (number | null)[],
): { bytes: number | null; approximate: boolean } {
  let total = 0;
  for (const value of bytes) {
    if (value === null) return { bytes: null, approximate: false };
    total += value;
  }
  return { bytes: total, approximate: false };
}

// Sum of the list bytes of exactly these keys (each counted once). Null when any key
// is absent from the list or has unknown bytes, or when the list is missing or
// unreadable. Never throws.
export async function scopedBytes(
  lang: string,
  release: string,
  component: FileComponent,
  keys: readonly string[],
): Promise<number | null> {
  const wanted = new Set(keys);
  if (wanted.size === 0) return 0;
  try {
    const sizes = new Map<string, number | null>();
    if (component === 'audio') {
      const raw: unknown = await getReleaseFiles(lang, release, 'audio');
      const summary: unknown = await getReleaseFiles(lang, release, 'summary');
      const list = await audioList(lang, release, raw, summary);
      for (const file of list.files) sizes.set(file.url, file.bytes);
    } else {
      const entries = await localListEntries(lang, release, component);
      for (const entry of entries) sizes.set(entry.path, entry.bytes);
    }

    let total = 0;
    for (const key of wanted) {
      const bytes = sizes.get(key);
      if (bytes === undefined || bytes === null) return null;
      total += bytes;
    }
    return total;
  } catch {
    return null;
  }
}

async function scopedMembership(
  ref: ReleaseRef,
): Promise<'all' | ReadonlySet<string>> {
  const target = await getTarget(ref.lang, ref.release);
  const intended = await intent(ref.lang);
  return targetMembership(target, intended).get(ref.component) ?? 'all';
}

function summaryEstimate(
  summary: unknown,
  ref: ReleaseRef,
): { bytes: number | null; approximate: boolean } {
  if (
    !object(summary) ||
    summary.language !== ref.lang ||
    summary.release !== ref.release ||
    !object(summary.components)
  ) {
    return { bytes: null, approximate: true };
  }

  const component: unknown = summary.components[ref.component];
  if (!object(component)) return { bytes: null, approximate: true };

  if (ref.component === 'audio') {
    if (component.case !== 'C1') return { bytes: null, approximate: true };
    const bytes: unknown = component.estimatedBytes;
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) {
      return { bytes: null, approximate: true };
    }
    return { bytes, approximate: component.approximate === true };
  }

  const bytes: unknown = component.rawBytes;
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) {
    return { bytes: null, approximate: true };
  }
  return { bytes, approximate: false };
}

interface GateOptions<T> {
  stopped: () => boolean;
  waiting: () => Promise<void>;
  ready: () => Promise<void>;
  prepare?: () => Promise<boolean>;
  request: () => T;
}

export interface ReleaseDownloadGate {
  wake(): void;
  dispatch<T>(
    options: GateOptions<T>,
  ): Promise<{ value: T } | { cached: true } | undefined>;
}

/**
 * A separately testable network gate. Its request callback runs synchronously
 * after the final connectivity check; returned promises are wrapped, not awaited.
 */
export function createReleaseDownloadGate(
  deps: Pick<
    ReleaseDownloadDeps,
    'network' | 'allowMobileData' | 'subscribeAllowMobileData'
  >,
): ReleaseDownloadGate {
  const waiters = new Set<() => void>();

  function wake(): void {
    for (const waiter of [...waiters]) waiter();
  }

  function allowed(mobile: boolean): boolean {
    if (!deps.network.online()) return false;
    return (
      PREFETCH_NETWORK_POLICY !== 'unmetered-only' ||
      deps.network.metered() !== true ||
      mobile
    );
  }

  deps.network.subscribe(wake);
  deps.subscribeAllowMobileData?.(wake);

  return {
    wake,
    async dispatch<T>(
      options: GateOptions<T>,
    ): Promise<{ value: T } | { cached: true } | undefined> {
      while (!options.stopped()) {
        let resolveWake: () => void = () => undefined;
        const awakened: Promise<void> = new Promise<void>((resolve) => {
          resolveWake = resolve;
        });
        // Register before settings or persistence can yield.
        waiters.add(resolveWake);
        try {
          const mobile: boolean = await deps.allowMobileData();
          if (options.stopped()) return undefined;

          if (allowed(mobile)) {
            await options.ready();
            if (options.stopped()) return undefined;

            if (options.prepare && await options.prepare()) {
              return { cached: true };
            }

            const latestMobile: boolean = await deps.allowMobileData();
            if (options.stopped()) return undefined;
            // No await separates the final connectivity check from dispatch.
            if (allowed(latestMobile)) return { value: options.request() };
          }

          await options.waiting();
          if (options.stopped()) return undefined;
          const latestMobile: boolean = await deps.allowMobileData();
          if (options.stopped()) return undefined;
          if (allowed(latestMobile)) continue;
          await awakened;
        } finally {
          waiters.delete(resolveWake);
        }
      }
      return undefined;
    },
  };
}

/**
 * Cleanup without lifecycle scheduling. The API serializes this operation with
 * runs; this seam independently tests protection and failure behavior.
 * Errors deliberately propagate to the API's persistence boundary.
 */
export async function removeReleaseDownload(
  ref: ReleaseRef,
  deps: ReleaseDownloadDeps,
): Promise<void> {
  const component = ref.component;
  await withLanguage(ref.lang, async (): Promise<void> => {
    const target = await getRecord(ref.lang, ref.release, component);
    if (!target) return;

    const db = await offlineDb();
    const records = await listRecords();
    const ledger = await db.getAll('ledger');
    const pinKeys = await db.getAllKeys('pins');
    const languages = new Set<string>([ref.lang, ...records.map((row) => row.lang)]);

    for (const key of pinKeys) {
      if (typeof key !== 'string' || !key.startsWith('course:')) continue;
      for (const suffix of [':retained', ':staging', ':intent']) {
        if (key.endsWith(suffix)) {
          languages.add(key.slice('course:'.length, -suffix.length));
        }
      }
    }

    const pins = new Map<string, LangPins>();
    for (const lang of languages) {
      const retained: unknown = await db.get('pins', pinKey(lang, 'retained'));
      const staging: unknown = await db.get('pins', pinKey(lang, 'staging'));
      pins.set(lang, {
        retained: nonEmpty(retained) ? retained : undefined,
        staging: nonEmpty(staging) ? staging : undefined,
        intent: await intent(lang),
      });
    }

    const protection = protectedSet(pins, records, [], {});
    const ownKey = fileKey(ref.lang, ref.release, component);
    const candidates = new Map<string, { lang: string; release: string; component: string }>();

    for (const row of records) {
      candidates.set(fileKey(row.lang, row.key, row.component), {
        lang: row.lang,
        release: row.key,
        component: row.component,
      });
    }
    for (const [lang, languagePins] of pins) {
      for (const otherComponent of languagePins.intent) {
        for (const release of [languagePins.retained, languagePins.staging]) {
          if (nonEmpty(release)) {
            candidates.set(fileKey(lang, release, otherComponent), {
              lang,
              release,
              component: otherComponent,
            });
          }
        }
      }
    }

    const cleanup = async (): Promise<void> => {
      // The lock covers the protection snapshot, deletions and intent cleanup.
      if (target.purpose === 'download') {
        const remaining = await removeIntent(ref.lang, component, deps.now());
        if (remaining.length === 0) await abandonStaging(ref.lang, deps.now());
      }
      if (target.reservationId) await releaseReservation(target.reservationId);
      await deleteRecord(ref.lang, ref.release, component);
    };

    if (component === 'audio') {
      const raw: unknown = await getReleaseFiles(ref.lang, ref.release, 'audio');
      if (raw !== undefined) {
        const summary: unknown = await getReleaseFiles(ref.lang, ref.release, 'summary');
        const own = await audioList(ref.lang, ref.release, raw, summary);
        const shared = new Map<string, LedgerRef[]>();

        for (const [key, candidate] of candidates) {
          if (key === ownKey || !protection.files.has(key) || candidate.component !== 'audio') {
            continue;
          }
          const otherRaw: unknown = await getReleaseFiles(candidate.lang, candidate.release, 'audio');
          const otherSummary: unknown = await getReleaseFiles(
            candidate.lang,
            candidate.release,
            'summary',
          );
          const other = await audioList(
            candidate.lang,
            candidate.release,
            otherRaw,
            otherSummary,
          );
          for (const file of other.files) {
            shared.set(file.url, mergeRefs([
              ...(shared.get(file.url) ?? []),
              { key: candidate.release, component: 'audio' },
            ]));
          }
        }

        const rows = new Map(ledger.map((row) => [row.key, row]));
        const rowsFor = (url: string): LedgerRow[] => {
          const row = rows.get(url);
          return row ? [row] : [];
        };

        const deletions: string[] = [];
        const kept: string[] = [];
        for (const file of own.files) {
          const ledgerProtected = rowsFor(file.url).some((row) => row.refs.some((other) => {
            const key = fileKey(row.lang, other.key, other.component);
            return key !== ownKey && protection.files.has(key);
          }));
          if (shared.has(file.url) || ledgerProtected) {
            kept.push(file.url);
          } else {
            deletions.push(file.url);
          }
        }

        for (const url of deletions) {
          await deps.cache.deleteEntry(own.cache, url);
          await dropRow(url);
        }
        for (const url of kept) {
          const cached = await deps.cache.match(url, own.cache);
          const row = rowsFor(url)[0];
          const bytes = cached ? await measureAudioBody(cached) : row?.bytes;
          if (bytes !== undefined) {
            await mergeLedger(
              { cache: own.cache, url, key: url, document: false, layer: 'audio' },
              ref.lang,
              bytes,
              shared.get(url) ?? [],
              deps.now(),
              ref,
            );
          }
        }
      }
      await cleanup();
      return;
    }

    const sharedLocations = new Map<string, LedgerRef[]>();
    for (const [key, candidate] of candidates) {
      if (key === ownKey || !protection.files.has(key)) continue;
      // Audio has its own store. Its ledger refs still protect below.
      if (!localComponent(candidate.component)) continue;
      const paths = await localPaths(
        candidate.lang,
        candidate.release,
        candidate.component,
      );
      for (const path of paths) {
        const key = locationKey(location(candidate.lang, path, deps.origin));
        sharedLocations.set(key, mergeRefs([
          ...(sharedLocations.get(key) ?? []),
          { key: candidate.release, component: candidate.component },
        ]));
      }
    }

    // Only the removal target may lack a list after a failed capture.
    const paths = await localPaths(ref.lang, ref.release, component, true);
    const ledgerByKey = new Map(ledger.map((row) => [row.key, row]));
    const rowsFor = (item: Location): LedgerRow[] => {
      const rows: LedgerRow[] = [];
      const current = ledgerByKey.get(item.key);
      const legacy = ledgerByKey.get(item.url);
      if (current) rows.push(current);
      if (legacy) rows.push(legacy);
      return rows;
    };

    // Establish all protection before deleting any entry.
    const deletions: Location[] = [];
    const kept: Location[] = [];
    for (const path of paths) {
      const item = location(ref.lang, path, deps.origin);
      const ledgerProtected = rowsFor(item).some((row) => row.refs.some((other) => {
        const key = fileKey(row.lang, other.key, other.component);
        return key !== ownKey && protection.files.has(key);
      }));
      if (sharedLocations.has(locationKey(item)) || ledgerProtected) {
        kept.push(item);
      } else {
        deletions.push(item);
      }
    }

    for (const item of deletions) {
      // A thrown deletion retains both forms of the ledger key for retry.
      await deps.cache.deleteEntry(item.cache, item.url);
      await dropRow(item.key);
      await dropRow(item.url);
    }
    for (const item of kept) {
      const cached = await deps.cache.match(item.url, item.cache);
      const bytes = cached
        ? await measureResponse(cached.clone())
        : rowsFor(item)[0]?.bytes;
      if (bytes !== undefined) {
        await mergeLedger(
          item,
          ref.lang,
          bytes,
          sharedLocations.get(locationKey(item)) ?? [],
          deps.now(),
          ref,
        );
      }
    }

    await cleanup();
  });
}

class Stopped extends Error {}

interface Operation {
  ref: ReleaseRef;
  kind: 'run' | 'pause' | 'remove';
  initial: boolean;
  purpose: ComponentPurpose;
  promise: Promise<void>;
  writes: Promise<void>;
  tasks: Set<Promise<void>>;
  controller: AbortController;
  record?: ComponentRecord;
  persisted: boolean;
  reservationId?: string;
  restartPurpose?: ComponentPurpose;
  paused: boolean;
  pausedBy?: 'user' | 'system';
  cancelled: boolean;
  removing: boolean;
  restart: boolean;
  failed: boolean;
  fileFailed: boolean;
  terminal?: TerminalState;
  allowSupersededIncomplete: boolean;
  firstRun: boolean;
}

export function createReleaseDownloads(
  deps: ReleaseDownloadDeps,
): ReleaseDownloadApi & {
  handleHealth(missingRefs: unknown[]): Promise<void>;
  idle(): Promise<void>;
} {
  const operations = new Map<string, Operation>();
  const subscribers = new Set<() => void>();
  const gate = createReleaseDownloadGate(deps);

  async function summaryForEstimate(
    ref: ReleaseRef,
    stop: () => boolean = () => false,
    signal?: AbortSignal,
  ): Promise<unknown> {
    let summary: unknown = await getReleaseFiles(ref.lang, ref.release, 'summary');
    if (summary !== undefined) return summary;

    const controller = new AbortController();
    let blocked = false;
    const sent = await gate.dispatch<Promise<Response>>({
      stopped: () => blocked || stop(),
      waiting: async (): Promise<void> => { blocked = true; },
      ready: async (): Promise<void> => undefined,
      request: () => deps.fetch(
        `/content/${ref.lang}/release-size.${ref.release}.json`,
        { signal: signal ?? controller.signal },
      ),
    });
    if (!sent || 'cached' in sent) return undefined;
    const res = await sent.value;
    if (!res.ok || res.redirected) return undefined;
    try {
      return await res.json() as unknown;
    } catch {
      return undefined;
    }
  }

  function notify(): void {
    for (const cb of [...subscribers]) {
      try { cb(); } catch { /* subscriber failures cannot affect persistence */ }
    }
  }

  function stopped(op: Operation): boolean {
    return op.paused || op.cancelled || op.failed || op.terminal !== undefined;
  }

  function stopStagingSiblings(op: Operation): void {
    if (op.record?.purpose !== 'staging') return;
    for (const other of operations.values()) {
      if (
        other !== op &&
        other.ref.lang === op.ref.lang &&
        other.ref.release === op.ref.release &&
        (other.record?.purpose ?? other.purpose) === 'staging'
      ) {
        other.cancelled = true;
        other.restart = false;
        other.controller.abort();
      }
    }
    gate.wake();
  }

  function terminal(op: Operation, state: TerminalState): void {
    if (state === 'unavailable' || op.terminal === undefined) op.terminal = state;
    if (state === 'unavailable') stopStagingSiblings(op);
    gate.wake();
  }

  function relinquish(op: Operation): never {
    op.cancelled = true;
    op.restart = false;
    gate.wake();
    throw new Stopped();
  }

  async function current(op: Operation): Promise<ComponentRecord> {
    if (op.cancelled) throw new Stopped();
    const row = await getRecord(op.ref.lang, op.ref.release, op.ref.component);
    if (
      !row ||
      row.state === 'superseded' ||
      row.reservationId !== op.reservationId
    ) {
      return relinquish(op);
    }
    return row;
  }

  function save(
    op: Operation,
    update: (record: ComponentRecord) => ComponentRecord,
    allowSuperseded = false,
  ): Promise<void> {
    if (!op.record) return Promise.reject<void>(new Error('Missing component record'));
    // Retain completed counts across a transient persistence failure.
    op.record = clearPausedBy({ ...update(op.record), updatedAt: deps.now() });
    const snapshot = op.record;
    const write: Promise<void> = op.writes.then(async (): Promise<void> => {
      const db = await offlineDb();
      const tx = db.transaction('components', 'readwrite');
      const done = tx.done;
      void done.catch(() => undefined);
      try {
        const store = tx.objectStore('components');
        const row = await store.get([op.ref.lang, op.ref.release, op.ref.component]);
        if (
          op.cancelled ||
          (op.persisted && !row) ||
          (!op.persisted && row !== undefined) ||
          (row?.state === 'superseded' && !allowSuperseded) ||
          row?.reservationId !== op.reservationId
        ) {
          relinquish(op);
        }
        let next = clearPausedBy({
          ...update(row ?? snapshot),
          updatedAt: snapshot.updatedAt,
        });
        if (
          op.pausedBy === 'system' &&
          next.state === 'paused' &&
          row &&
          row.state === 'paused' &&
          row.pausedBy !== 'system'
        ) {
          op.pausedBy = 'user';
          op.record = row;
          next = row;
        }
        await store.put(next);
        await done;
        op.persisted = true;
        op.reservationId = next.reservationId;
        notify();
      } catch (error) {
        try { tx.abort(); } catch { /* transaction already finished */ }
        await done.catch(() => undefined);
        throw error;
      }
    });
    op.writes = write;
    void write.catch((error: unknown): void => {
      if (!(error instanceof Stopped)) op.failed = true;
      gate.wake();
    });
    return write;
  }

  async function setState(op: Operation, state: ComponentState): Promise<void> {
    await op.writes;
    if (stopped(op)) return;
    // Even an unchanged state validates ownership in the transaction.
    await save(op, (row) => ({ ...row, state }));
  }

  async function incomplete(op: Operation): Promise<void> {
    await op.writes.catch(() => undefined);
    const snapshot = op.record;
    if (!snapshot || !op.persisted || op.cancelled) return;
    op.writes = Promise.resolve<void>(undefined);
    try {
      await save(op, (row) => ({
        ...row,
        state: 'incomplete',
        filesDone: snapshot.filesDone,
        filesTotal: snapshot.filesTotal,
        reservationId: snapshot.reservationId,
      }), op.allowSupersededIncomplete);
    } catch {
      // A deleted, superseded or newly owned record must remain untouched.
    }
  }

  function fetcher(op: Operation): Fetcher {
    return async (path: string): Promise<Response> => {
      const sent = await gate.dispatch<Promise<Response>>({
        stopped: () => stopped(op),
        waiting: async (): Promise<void> => setState(op, 'waiting-network'),
        ready: async (): Promise<void> => setState(op, 'downloading'),
        request: () => deps.fetch(`/content/${op.ref.lang}/${path}`, {
          signal: op.controller.signal,
        }),
      });
      if (!sent || 'cached' in sent) throw new Stopped();

      const res = await sent.value;
      if (res.status === 404 || res.status === 410) {
        terminal(op, 'unavailable');
        throw new Error(`Release resource unavailable: ${path}`);
      }
      if (!res.ok || res.redirected) {
        throw new Error(`Release resource failed: ${path} (${res.status})`);
      }
      return res;
    };
  }

  async function writeFile(
    op: Operation,
    item: Location,
    response: Promise<Response>,
  ): Promise<void> {
    let res: Response;
    try {
      res = await response;
    } catch {
      if (!op.cancelled) op.fileFailed = true;
      return;
    }
    if (op.cancelled) return;

    if (res.status === 404 || res.status === 410) {
      terminal(op, 'unavailable');
      return;
    }
    if (!res.ok || res.redirected) {
      op.fileFailed = true;
      return;
    }
    if (item.document) {
      const contentType = res.headers.get('content-type');
      if (
        contentType?.toLowerCase().split(';')[0].trim() !== 'text/html' ||
        (res.url && new URL(res.url).pathname === '/login')
      ) {
        op.fileFailed = true;
        return;
      }
    }

    const bytes = await measureResponse(res.clone());
    if (op.cancelled) return;
    await withLanguage(op.ref.lang, async (): Promise<void> => {
      await current(op);
      const layer = item.document ? 'document' : 'content';
      const reservationId = op.record?.reservationId;
      if (!reservationId) throw new Error('Missing reservation before write');

      // CapGuard consumes the reservation and admits its overrun exactly once.
      const admission = await deps.guard.admitWrite(layer, bytes, { reservationId });
      await current(op);
      if (!admission.ok) {
        terminal(op, 'refused');
        return;
      }

      const db = await offlineDb();
      const previous = await db.get('ledger', item.key);
      const legacy = await db.get('ledger', item.url);
      const refs = mergeRefs([
        ...(previous?.refs ?? []),
        ...(legacy?.refs ?? []),
        { key: op.ref.release, component: op.ref.component },
      ]);
      let written = false;
      try {
        if (item.document) {
          const documentGuard: CapGuard = {
            ...deps.guard,
            admitWrite: async (): Promise<{ ok: boolean }> => ({ ok: true }),
            noteWritten: (
              documentLayer,
              key,
              size,
              documentRefs,
              opts,
            ): Promise<void> => deps.guard.noteWritten(
              documentLayer,
              key,
              size,
              documentRefs,
              opts,
            ),
          };
          written = await deps.storeDocument(item.cache, item.url, res.clone(), {
            refs,
            lang: op.ref.lang,
            guard: documentGuard,
          });
          if (!written) {
            op.fileFailed = true;
            return;
          }
        } else {
          await deps.cache.put(item.cache, item.url, res.clone());
          written = true;
          await deps.guard.noteWritten('content', item.key, bytes, refs, {
            lang: op.ref.lang,
          });
        }
        await mergeLedger(item, op.ref.lang, bytes, refs, deps.now());
      } finally {
        if (written) {
          await save(op, (row) => ({ ...row, filesDone: row.filesDone + 1 }));
        }
      }
    });
  }

  function track(
    op: Operation,
    item: Location,
    response: Promise<Response>,
  ): void {
    const task: Promise<void> = writeFile(op, item, response)
      .catch((error: unknown): void => {
        if (!(error instanceof Stopped)) op.failed = true;
      })
      .finally((): void => {
        op.tasks.delete(task);
        gate.wake();
      });
    op.tasks.add(task);
  }

  async function readAudioBody(
    res: Response,
    expected: number | null,
  ): Promise<AudioBody | null> {
    if (!res.ok || res.redirected) return null;
    const contentType = res.headers.get('content-type') ?? '';
    let body: ArrayBuffer;
    try {
      body = await res.arrayBuffer();
    } catch {
      return null;
    }
    const length = body.byteLength;
    if (expected !== null) {
      if (length !== expected) return null;
    } else {
      if (!contentType.toLowerCase().startsWith('audio/')) return null;
      if (!(length > 0 && length <= AUDIO_CLIP_MAX_BYTES)) return null;
    }
    return { body, contentType, length };
  }

  async function writeAudio(
    op: Operation,
    item: Location,
    body: AudioBody,
  ): Promise<void> {
    await withLanguage(op.ref.lang, async (): Promise<void> => {
      await current(op);
      const reservationId = op.record?.reservationId;
      if (!reservationId) throw new Error('Missing reservation before write');

      const admission = await deps.guard.admitWrite('audio', body.length, { reservationId });
      await current(op);
      if (!admission.ok) {
        terminal(op, 'refused');
        return;
      }

      const db = await offlineDb();
      const previous = await db.get('ledger', item.key);
      const legacy = await db.get('ledger', item.url);
      const refs = mergeRefs([
        ...(previous?.refs ?? []),
        ...(legacy && item.url !== item.key ? legacy.refs ?? [] : []),
        { key: op.ref.release, component: 'audio' },
      ]);
      const headers = new Headers();
      if (body.contentType) headers.set('content-type', body.contentType);
      await deps.cache.put(item.cache, item.url, new Response(body.body, { headers }));
      await deps.guard.noteWritten('audio', item.url, body.length, refs, {
        lang: op.ref.lang,
      });
      await mergeLedger(item, op.ref.lang, body.length, refs, deps.now());
      await save(op, (row) => ({ ...row, filesDone: row.filesDone + 1 }));
    });
  }

  function dispatchAudio(
    op: Operation,
    item: Location,
  ): Promise<{ value: Promise<Response> } | { cached: true } | undefined> {
    return gate.dispatch<Promise<Response>>({
      stopped: () => stopped(op),
      waiting: async (): Promise<void> => setState(op, 'waiting-network'),
      ready: async (): Promise<void> => setState(op, 'downloading'),
      prepare: (): Promise<boolean> => withLanguage(
        op.ref.lang,
        async (): Promise<boolean> => {
          await current(op);
          const cached = await deps.cache.match(item.url, item.cache);
          if (!cached) return false;
          await mergeLedger(
            item,
            op.ref.lang,
            await measureAudioBody(cached),
            [{ key: op.ref.release, component: 'audio' }],
            deps.now(),
          );
          await save(op, (row) => ({ ...row, filesDone: row.filesDone + 1 }));
          return true;
        },
      ),
      request: (): Promise<Response> => {
        try {
          return deps.fetch(item.url, {
            signal: op.controller.signal,
            mode: 'cors',
            credentials: 'omit',
          });
        } catch (error) {
          return Promise.reject<Response>(error);
        }
      },
    });
  }

  function trackAudio(
    op: Operation,
    item: Location,
    first: Promise<Response>,
  ): void {
    const task: Promise<void> = (async (): Promise<void> => {
      let response = first;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let res: Response;
        try {
          res = await response;
        } catch {
          if (op.cancelled) return;
          if (attempt > 0) {
            op.fileFailed = true;
            return;
          }
          const sent = await dispatchAudio(op, item);
          if (!sent || 'cached' in sent) return;
          response = sent.value;
          continue;
        }
        if (op.cancelled) return;
        if (res.status === 404 || res.status === 410) {
          terminal(op, 'unavailable');
          return;
        }

        const body = await readAudioBody(res, item.bytes ?? null);
        if (op.cancelled) return;
        if (body === null) {
          if (attempt > 0) {
            op.fileFailed = true;
            return;
          }
          const sent = await dispatchAudio(op, item);
          if (!sent || 'cached' in sent) return;
          response = sent.value;
          continue;
        }

        await writeAudio(op, item, body);
        return;
      }
    })().catch((error: unknown): void => {
      if (!(error instanceof Stopped)) op.failed = true;
    }).finally((): void => {
      op.tasks.delete(task);
      gate.wake();
    });
    op.tasks.add(task);
  }

  async function runOnce(op: Operation): Promise<void> {
    try {
      if (op.cancelled) return;
      if (op.firstRun && op.ref.component === 'audio') {
        const membership = await scopedMembership(op.ref);
        if (membership === 'all') {
          let summary: unknown;
          try {
            summary = await summaryForEstimate(
              op.ref,
              () => op.cancelled,
              op.controller.signal,
            );
          } catch (error) {
            if (op.cancelled) throw new Stopped();
            throw error;
          }
          if (op.cancelled) throw new Stopped();
          if (summaryEstimate(summary, op.ref).bytes === null) {
            const existing = await getRecord(op.ref.lang, op.ref.release, op.ref.component);
            if (!existing) return;
          }
        }
      }
      let skip = false;
      await withLanguage(op.ref.lang, async (): Promise<void> => {
        op.record = await getRecord(op.ref.lang, op.ref.release, op.ref.component);
        op.persisted = op.record !== undefined;
        op.reservationId = op.record?.reservationId;
        const supersededDownloadStart =
          op.firstRun &&
          op.purpose === 'download' &&
          op.record?.state === 'superseded';
        if (
          (op.initial && op.record?.state === 'done') ||
          (!op.initial && !op.record) ||
          (op.record?.state === 'superseded' && !supersededDownloadStart)
        ) {
          skip = true;
          return;
        }

        const fresh = op.record === undefined;
        const downloadStart = op.initial && op.purpose === 'download';
        const alreadyIntended = downloadStart
          ? (await intent(op.ref.lang)).includes(op.ref.component)
          : false;
        const storedTarget = downloadStart
          ? await getTarget(op.ref.lang, op.ref.release)
          : undefined;
        const targetCoversComponent =
          (storedTarget?.fileKeys[op.ref.component]?.length ?? 0) > 0;
        const addThisIntent = downloadStart && (alreadyIntended || !targetCoversComponent);
        try {
          if (addThisIntent) {
            await addIntent(op.ref.lang, op.ref.component, deps.now());
          }
          if (fresh) {
            op.record = {
              lang: op.ref.lang,
              key: op.ref.release,
              component: op.ref.component,
              purpose: op.purpose,
              state: 'queued',
              filesDone: 0,
              filesTotal: 0,
              updatedAt: deps.now(),
            };
            await save(op, (row) => row);
          } else if (supersededDownloadStart) {
            const oldReservation = op.record?.reservationId;
            await save(op, (row) => ({
              ...row,
              state: 'queued',
              filesDone: 0,
              filesTotal: 0,
              purpose: 'download',
              reservationId: undefined,
            }), true);
            if (oldReservation) await releaseReservation(oldReservation);
          } else if (downloadStart) {
            await save(op, (row) => ({ ...row, purpose: 'download' }));
          }
        } catch (error) {
          if (
            fresh &&
            addThisIntent &&
            !alreadyIntended &&
            !op.persisted &&
            !(error instanceof Stopped)
          ) {
            await removeIntent(op.ref.lang, op.ref.component, deps.now());
          }
          throw error;
        }
      });
      if (skip) return;
      if (stopped(op)) throw new Stopped();

      // Only a complete stored bundle permits skipping capture.
      if (!(await bundleComplete(op.ref.lang, op.ref.release))) {
        await captureBundle(op.ref.lang, op.ref.release, fetcher(op));
      }
      if (stopped(op)) throw new Stopped();
      if (!(await bundleComplete(op.ref.lang, op.ref.release))) {
        throw new Error('Release bundle is incomplete');
      }

      if (op.record?.purpose === 'download') {
        await withLanguage(op.ref.lang, async (): Promise<void> => {
          await current(op);
          const db = await offlineDb();
          const retained: unknown = await db.get('pins', pinKey(op.ref.lang, 'retained'));
          if (nonEmpty(retained) && retained !== op.ref.release) {
            await beginStaging(op.ref.lang, op.ref.release, fetcher(op));
          }
        });
      }
      if (stopped(op)) throw new Stopped();
      const summary: unknown = await getReleaseFiles(op.ref.lang, op.ref.release, 'summary');
      const membership = await scopedMembership(op.ref);
      let audioForScope: AudioList | undefined;
      let localEntriesForScope: LocalListEntry[] | undefined;
      let estimate: { bytes: number | null; approximate: boolean };
      if (membership === 'all') {
        estimate = summaryEstimate(summary, op.ref);
      } else if (op.ref.component === 'audio') {
        const raw: unknown = await getReleaseFiles(op.ref.lang, op.ref.release, 'audio');
        audioForScope = await audioList(op.ref.lang, op.ref.release, raw, summary);
        const kept = scopedFiles(audioForScope.files, membership, (file) => file.url, 'audio');
        estimate = scopedEstimate(kept.map((file) => file.bytes));
      } else {
        localEntriesForScope = await localListEntries(
          op.ref.lang,
          op.ref.release,
          op.ref.component,
        );
        const kept = scopedFiles(
          localEntriesForScope,
          membership,
          (entry) => entry.path,
          op.ref.component,
        );
        estimate = scopedEstimate(kept.map((entry) => entry.bytes));
      }
      if (estimate.bytes === null) {
        if (op.ref.component === 'audio' && op.firstRun && !op.record) return;
        throw new Error('Missing component estimate');
      }

      const pending: Location[] = [];
      let cachedBytes = 0;
      let filesDone = 0;
      let filesTotal = 0;
      if (op.ref.component === 'audio') {
        const audio = audioForScope ?? (await (async (): Promise<AudioList> => {
          const raw: unknown = await getReleaseFiles(op.ref.lang, op.ref.release, 'audio');
          return audioList(op.ref.lang, op.ref.release, raw, summary);
        })());
        const files = membership === 'all'
          ? audio.files
          : scopedFiles(audio.files, membership, (file) => file.url, 'audio');
        filesTotal = files.length;
        await withLanguage(op.ref.lang, async (): Promise<void> => {
          await current(op);
          for (const file of files) {
            const item: Location = {
              cache: audio.cache,
              url: file.url,
              key: file.url,
              document: false,
              layer: 'audio',
              audio: true,
              bytes: file.bytes,
            };
            const cached = await deps.cache.match(item.url, item.cache);
            if (cached) {
              const bytes = await measureAudioBody(cached);
              await mergeLedger(item, op.ref.lang, bytes, [{
                key: op.ref.release,
                component: 'audio',
              }], deps.now());
              filesDone += 1;
              cachedBytes += bytes;
            } else {
              pending.push(item);
            }
          }
          await save(op, (row) => ({ ...row, filesDone, filesTotal }));
        });
      } else {
        let entries: readonly LocalListEntry[];
        if (membership === 'all') {
          const paths = await localPaths(op.ref.lang, op.ref.release, op.ref.component);
          entries = paths.map((path) => ({ path, bytes: null }));
        } else {
          const all = localEntriesForScope ?? (await localListEntries(
            op.ref.lang,
            op.ref.release,
            op.ref.component,
          ));
          entries = scopedFiles(
            all,
            membership,
            (entry) => entry.path,
            op.ref.component,
          );
        }
        filesTotal = entries.length;
        await withLanguage(op.ref.lang, async (): Promise<void> => {
          await current(op);
          for (const entry of entries) {
            const item = location(op.ref.lang, entry.path, deps.origin);
            const cached = await deps.cache.match(item.url, item.cache);
            if (cached) {
              const bytes = await measureResponse(cached.clone());
              await mergeLedger(item, op.ref.lang, bytes, [{
                key: op.ref.release,
                component: op.ref.component,
              }], deps.now());
              filesDone += 1;
              cachedBytes += bytes;
            } else {
              pending.push(item);
            }
          }
          await save(op, (row) => ({ ...row, filesDone, filesTotal }));
        });
      }
      if (stopped(op)) throw new Stopped();

      if (!op.record?.reservationId) {
        const reserved = await reserveFor(
          { lang: op.ref.lang, key: op.ref.release, component: op.ref.component },
          Math.max(0, estimate.bytes - cachedBytes),
          op.record?.purpose ?? op.purpose,
          { guard: deps.guard },
        );
        if (!reserved.ok) {
          terminal(op, 'refused');
          throw new Stopped();
        }
        // Reservation ownership must be persisted before any file request.
        try {
          await save(op, (row) => ({ ...row, reservationId: reserved.reservation.id }));
        } catch (error) {
          if (error instanceof Stopped) {
            await releaseReservation(reserved.reservation.id);
          }
          throw error;
        }
      }

      let index = 0;
      while (index < pending.length && !stopped(op)) {
        if (op.tasks.size >= DOWNLOAD_CONCURRENCY) {
          await Promise.race([...op.tasks]);
          continue;
        }

        const item = pending[index];
        if (item.audio) {
          const sent = await dispatchAudio(op, item);
          index += 1;
          if (!sent) break;
          if ('value' in sent) trackAudio(op, item, sent.value);
          continue;
        }
        const sent = await gate.dispatch<Promise<Response>>({
          stopped: () => stopped(op),
          waiting: async (): Promise<void> => setState(op, 'waiting-network'),
          ready: async (): Promise<void> => setState(op, 'downloading'),
          prepare: (): Promise<boolean> => withLanguage(
            op.ref.lang,
            async (): Promise<boolean> => {
              await current(op);
              const cached = await deps.cache.match(item.url, item.cache);
              if (!cached) return false;
              await mergeLedger(
                item,
                op.ref.lang,
                await measureResponse(cached.clone()),
                [{ key: op.ref.release, component: op.ref.component }],
                deps.now(),
              );
              await save(op, (row) => ({ ...row, filesDone: row.filesDone + 1 }));
              return true;
            },
          ),
          request: (): Promise<Response> => {
            try {
              return deps.fetch(item.url, { signal: op.controller.signal });
            } catch (error) {
              return Promise.reject<Response>(error);
            }
          },
        });
        if (!sent) break;
        index += 1;
        if ('value' in sent) track(op, item, sent.value);
      }
    } catch (error) {
      if (!(error instanceof Stopped)) op.failed = true;
    }

    try {
      await Promise.all([...op.tasks]);
      if (op.cancelled) {
        await op.writes.catch(() => undefined);
        return;
      }
      await op.writes;
      if (!op.record) return;
      await current(op);

      // Observed terminal failures take precedence over a concurrent pause.
      if (op.terminal === 'unavailable') {
        await withLanguage(op.ref.lang, async (): Promise<void> => {
          await current(op);
          if (op.record?.purpose === 'staging') {
            stopStagingSiblings(op);
            await abandonStaging(op.ref.lang, deps.now());
            // abandonStaging supersedes this row too; only its failing owner
            // may restore unavailable, with its reservation still unchanged.
            op.allowSupersededIncomplete = true;
            await save(op, (row) => ({ ...row, state: 'unavailable' }), true);
          } else {
            await save(op, (row) => ({ ...row, state: 'unavailable' }));
          }
        });
      } else if (op.terminal === 'refused') {
        await save(op, (row) => ({ ...row, state: 'refused' }));
      } else if (op.failed) {
        await incomplete(op);
      } else if (op.paused) {
        await save(op, (row) => ({
          ...row,
          state: 'paused',
          pausedBy: op.pausedBy ?? 'user',
        }));
      } else if (op.fileFailed || op.record.filesDone !== op.record.filesTotal) {
        await save(op, (row) => ({ ...row, state: 'incomplete' }));
      } else {
        if (op.record.reservationId) {
          await releaseReservation(op.record.reservationId);
        }
        await save(op, (row) => ({
          ...row,
          state: 'done',
          filesDone: row.filesTotal,
          reservationId: undefined,
        }));
      }
    } catch (error) {
      if (!(error instanceof Stopped)) {
        op.failed = true;
        await incomplete(op);
      }
    }
  }

  function launch(
    ref: ReleaseRef,
    kind: Operation['kind'],
    initial = false,
    purpose: ComponentPurpose = 'download',
    by?: 'user' | 'system',
  ): Promise<void> {
    const key = operationKey(ref);
    const op: Operation = {
      ref: { ...ref },
      kind,
      initial,
      purpose,
      promise: Promise.resolve<void>(undefined),
      writes: Promise.resolve<void>(undefined),
      tasks: new Set<Promise<void>>(),
      controller: new AbortController(),
      persisted: false,
      paused: kind === 'pause',
      pausedBy: kind === 'pause' ? by : undefined,
      cancelled: kind === 'remove',
      removing: kind === 'remove',
      restart: false,
      failed: false,
      fileFailed: false,
      allowSupersededIncomplete: false,
      firstRun: kind === 'run' && initial,
    };
    // Own the ref before the operation's first await, including initialization.
    operations.set(key, op);
    op.promise = Promise.resolve<void>(undefined).then(async (): Promise<void> => {
      try {
        try {
          if (kind === 'pause') {
            op.record = await getRecord(ref.lang, ref.release, ref.component);
            op.persisted = op.record !== undefined;
            op.reservationId = op.record?.reservationId;
            if (op.record && (
              op.record.state === 'queued' ||
              op.record.state === 'waiting-network' ||
              op.record.state === 'downloading' ||
              op.record.state === 'incomplete'
            )) {
              await save(op, (row) => ({
                ...row,
                state: 'paused',
                pausedBy: op.pausedBy ?? 'user',
              }));
            } else if (
              op.record?.state === 'paused' &&
              (op.pausedBy ?? 'user') === 'user' &&
              op.record.pausedBy !== 'user'
            ) {
              await save(op, (row) => ({
                ...row,
                state: 'paused',
                pausedBy: 'user',
              }));
            }
          } else if (kind === 'run') {
            await runOnce(op);
            op.firstRun = false;
          }
        } catch {
          await incomplete(op);
        }

        // A failed drain must not discard an already requested restart.
        while (op.restart && !op.removing && !op.cancelled) {
          op.restart = false;
          op.paused = false;
          op.pausedBy = undefined;
          op.failed = false;
          op.fileFailed = false;
          op.terminal = undefined;
          op.allowSupersededIncomplete = false;
          op.initial = op.restartPurpose !== undefined;
          op.purpose = op.restartPurpose ?? op.purpose;
          op.restartPurpose = undefined;
          op.kind = 'run';
          op.firstRun = op.initial && op.ref.component === 'audio';
          op.writes = Promise.resolve<void>(undefined);
          try {
            await runOnce(op);
          } catch {
            await incomplete(op);
          }
        }

        if (op.removing) {
          try {
            op.record = await getRecord(ref.lang, ref.release, ref.component);
            op.persisted = op.record !== undefined;
            op.reservationId = op.record?.reservationId;
            await removeReleaseDownload(ref, deps);
            op.record = undefined;
            notify();
          } catch {
            // Removal cancellation must not suppress its persistence boundary.
            op.cancelled = false;
            await incomplete(op);
          }
        }
      } finally {
        if (operations.get(key) === op) operations.delete(key);
      }
    });
    return op.promise;
  }

  const api: ReleaseDownloadApi & {
    handleHealth(missingRefs: unknown[]): Promise<void>;
    idle(): Promise<void>;
  } = {
    async estimate(ref: ReleaseRef): Promise<{ bytes: number | null; approximate: boolean }> {
      try {
        return summaryEstimate(await summaryForEstimate(ref), ref);
      } catch {
        return { bytes: null, approximate: true };
      }
    },

    start(ref: ReleaseRef, purpose: ComponentPurpose): Promise<void> {
      const op = operations.get(operationKey(ref));
      if (op) {
        if (!op.removing && (op.paused || op.kind === 'pause')) {
          op.restart = true;
          op.restartPurpose = purpose;
          return op.promise;
        }
        return Promise.resolve<void>(undefined);
      }
      return launch(ref, 'run', true, purpose);
    },

    pause(ref: ReleaseRef, by: 'user' | 'system' = 'user'): void {
      try {
        const op = operations.get(operationKey(ref));
        if (!op) {
          void launch(ref, 'pause', false, 'download', by);
          return;
        }
        if (op.removing) return;
        if (
          by === 'system' &&
          (
            (op.paused && op.pausedBy === 'user') ||
            (op.record?.state === 'paused' && op.record.pausedBy !== 'system')
          )
        ) {
          return;
        }
        op.paused = true;
        op.pausedBy = by;
        op.restart = false;
        gate.wake();
        if (op.record) {
          void save(op, (row) => (
            op.terminal
              ? row
              : { ...row, state: 'paused', pausedBy: op.pausedBy ?? 'user' }
          )).catch(() => undefined);
        }
      } catch {
        // Async writes are tracked by the operation and its failure boundary.
      }
    },

    async pauseAllForSystem(): Promise<void> {
      const active = new Set<ComponentState>([
        'queued',
        'waiting-network',
        'downloading',
        'incomplete',
      ]);
      const touched = new Set<Operation>();

      const pauseActive = (op: Operation): void => {
        touched.add(op);
        if (op.removing || op.terminal !== undefined) return;
        op.restart = false;
        op.restartPurpose = undefined;
        api.pause(op.ref, 'system');
        op.paused = true;
        gate.wake();
      };

      for (const op of [...operations.values()]) pauseActive(op);

      for (const row of await listRecords()) {
        if (!active.has(row.state) || !fileComponent(row.component)) continue;
        const target: ReleaseRef = {
          lang: row.lang,
          release: row.key,
          component: row.component,
        };
        const key = operationKey(target);
        const existing = operations.get(key);
        if (existing) {
          pauseActive(existing);
          continue;
        }
        api.pause(target, 'system');
        const launched = operations.get(key);
        if (launched) touched.add(launched);
      }

      await Promise.allSettled([...touched].map((op) => op.promise));

      for (const op of touched) {
        let tail: Promise<void> | undefined;
        do {
          tail = op.writes;
          await tail.catch(() => undefined);
        } while (tail !== op.writes);
      }
    },

    resume(ref: ReleaseRef): Promise<void> {
      const op = operations.get(operationKey(ref));
      if (op) {
        if (op.removing) return Promise.resolve<void>(undefined);
        if (op.paused || op.kind === 'pause') {
          op.restart = true;
        }
        return op.promise;
      }
      return launch(ref, 'run');
    },

    remove(ref: ReleaseRef): Promise<void> {
      const op = operations.get(operationKey(ref));
      if (op) {
        op.removing = true;
        op.cancelled = true;
        op.restart = false;
        op.controller.abort();
        gate.wake();
        return op.promise;
      }
      return launch(ref, 'remove');
    },

    record(ref: ReleaseRef): Promise<ComponentRecord | undefined> {
      return getRecord(ref.lang, ref.release, ref.component);
    },

    subscribe(cb: () => void): () => void {
      subscribers.add(cb);
      return (): void => { subscribers.delete(cb); };
    },

    async handleHealth(missingRefs: unknown[]): Promise<void> {
      const repairs: Promise<void>[] = [];
      for (const value of missingRefs) {
        try {
          if (
            object(value) &&
            nonEmpty(value.lang) &&
            nonEmpty(value.key) &&
            fileComponent(value.component)
          ) {
            repairs.push(api.resume({
              lang: value.lang,
              release: value.key,
              component: value.component,
            }));
          }
        } catch {
          // Ignore malformed objects, including throwing property accessors.
        }
      }
      await Promise.all(repairs);
    },

    async idle(): Promise<void> {
      await Promise.all([...operations.values()].map((op) => op.promise));
    },
  };

  return api;
}
