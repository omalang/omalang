import {
  deleteRecord,
  getRecord,
  listRecords,
  putRecord,
  removeIntent,
} from './componentRecords';
import {
  scopedBytes,
  type ReleaseDownloadApi,
  type ReleaseRef,
} from './releaseDownloads';
import {
  extendTarget,
  getTarget,
  listTargets,
  removeTarget,
  type DownloadPress,
} from './downloadTargets';
import {
  offlineDb,
  type ComponentRecord,
  type DownloadTarget,
  type FileComponent,
  type Reservation,
} from './offlineDb';
import {
  getReleaseFiles,
  pinKey,
  PromotionRefusedError,
  promoteRelease,
} from './releaseStore';
import { reserveFor } from './storageManager';
import { createCapGuard, type CapGuard } from './capGuard';
import { releaseReservation } from './ledger';
import { sentenceBridge } from '../sentenceBridge';
import type { SentenceMirrorPort } from './ports';
import {
  persistSentenceMirrorEnabled,
  setStoredSentenceMirrorEnabled,
} from '@/lib/settings';
import { clozeOpen as readClozeOpen } from './clozeLock';

export type ComponentKey = FileComponent | 'sentences';

export interface CourseDownloadDisplay {
  release: string;
  record: ComponentRecord;
}

export class NoDiscoveredReleaseError extends Error {
  readonly code = 'no-discovered-release';

  constructor() {
    super('No discovered release');
    this.name = 'NoDiscoveredReleaseError';
  }
}

export class SentenceSizeUnavailableError extends Error {
  readonly code = 'sentence-size-unavailable';

  constructor() {
    super('Sentence size unavailable');
    this.name = 'SentenceSizeUnavailableError';
  }
}

export class SentenceBusyError extends Error {
  readonly code = 'sentence-busy';

  constructor() {
    super('Sentence download busy; reload the page');
    this.name = 'SentenceBusyError';
  }
}

export class CourseRemoveIncompleteError extends Error {
  readonly code = 'course-remove-incomplete';

  constructor() {
    super('Course removal incomplete');
    this.name = 'CourseRemoveIncompleteError';
  }
}

export interface DownloadSize {
  course: number | null;
  audio: number | null;
  saved: number | null;
  adds: number | null;
}

export interface CourseDownloadApi {
  estimate(
    lang: string,
    component: ComponentKey,
  ): Promise<{ bytes: number | null; approximate: boolean }>;
  start(lang: string, component: ComponentKey): Promise<void>;
  pause(lang: string, component: ComponentKey): Promise<void>;
  pauseAllForSystem(): Promise<void>;
  resume(lang: string, component: ComponentKey): Promise<void>;
  remove(lang: string, component: ComponentKey): Promise<void>;
  display(
    lang: string,
    component: ComponentKey,
  ): Promise<CourseDownloadDisplay | undefined>;
  subscribe(cb: () => void): () => void;
  download(lang: string, press: DownloadPress): Promise<void>;
  resumeDownload(lang: string): Promise<void>;
  pauseDownload(lang: string): Promise<void>;
  removeDownload(lang: string): Promise<void>;
  job(lang: string): 'queued' | 'running' | undefined;
  downloadSize(lang: string, press: DownloadPress): Promise<DownloadSize>;
}

type PinName = 'discovered' | 'retained' | 'staging';

type SizeParts = ReadonlyArray<readonly [FileComponent, readonly string[]]>;

// Sum of sizeOf over the parts; any unknown part makes the whole sum null.
async function sumSizes(
  sizeOf: typeof scopedBytes,
  lang: string,
  release: string,
  parts: SizeParts,
): Promise<number | null> {
  const sizes = await Promise.all(
    parts.map(([part, keys]) =>
      keys.length === 0 ? Promise.resolve(0) : sizeOf(lang, release, part, keys),
    ),
  );
  let total = 0;
  for (const size of sizes) {
    if (size === null) return null;
    total += size;
  }
  return total;
}

const SENTENCE_PREFIX = 'sentences:';
const HEX64 = /^[0-9a-f]{64}$/;

async function readPin(lang: string, name: PinName): Promise<string | undefined> {
  const db = await offlineDb();
  const value: unknown = await db.get('pins', pinKey(lang, name));
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function ref(lang: string, release: string, component: FileComponent): ReleaseRef {
  return { lang, release, component };
}

function isHex64(value: unknown): value is string {
  return typeof value === 'string' && HEX64.test(value);
}

function clearPausedBy(record: ComponentRecord): ComponentRecord {
  const next = { ...record };
  delete next.pausedBy;
  return next;
}

async function defaultSetSentencesEnabled(lang: string, on: boolean): Promise<void> {
  setStoredSentenceMirrorEnabled(lang, on);
  await persistSentenceMirrorEnabled(lang, on);
}

export function createCourseDownload(deps: {
  engine: ReleaseDownloadApi;
  companion?: ReturnType<typeof import('./alphaGuided').companion>;
  promote?: (lang: string, target: string) => Promise<void>;
  now?: () => number;
  mirror?: Pick<
    SentenceMirrorPort,
    'start' | 'pause' | 'resume' | 'prune' | 'roots' | 'onAccounting' | 'quiesce'
  > & { settled?: () => Promise<void> };
  guard?: Pick<CapGuard, 'admitWrite'>;
  fetch?: (
    url: string,
    init?: { cache?: RequestCache; signal?: AbortSignal },
  ) => Promise<Response>;
  setSentencesEnabled?: (lang: string, on: boolean) => Promise<void>;
  clozeOpen?: (lang: string) => Promise<boolean>;
  sentenceLimitMs?: number;
  sizeOf?: typeof scopedBytes;
}): CourseDownloadApi {
  const promote = deps.promote ?? promoteRelease;
  const now = deps.now ?? Date.now;
  const mirror = deps.mirror ?? sentenceBridge;
  const setSentencesEnabled = deps.setSentencesEnabled ?? defaultSetSentencesEnabled;
  const clozeOpen = deps.clozeOpen ?? readClozeOpen;
  const sizeOf = deps.sizeOf ?? scopedBytes;
  const fetchImpl =
    deps.fetch ??
    ((url: string, init?: { cache?: RequestCache; signal?: AbortSignal }) =>
      globalThis.fetch(url, init));

  let guard: Pick<CapGuard, 'admitWrite'> | undefined;
  const sentenceQueues = new Map<string, Promise<void>>();
  const sentenceControllers = new Map<string, AbortController>();
  const sentenceRuns = new Map<string, Promise<void>>();
  const sentenceListeners = new Set<() => void>();
  const limitMs = deps.sentenceLimitMs ?? 60_000;

  function getGuard(): Pick<CapGuard, 'admitWrite'> {
    guard ??= deps.guard ?? createCapGuard();
    return guard;
  }

  function notifySentences(): void {
    for (const listener of [...sentenceListeners]) {
      try {
        listener();
      } catch {
        // A listener never breaks sentence state writes.
      }
    }
  }

  function controllerFor(lang: string): AbortController {
    let controller = sentenceControllers.get(lang);
    if (!controller) {
      controller = new AbortController();
      sentenceControllers.set(lang, controller);
    }
    return controller;
  }

  function abortAndReplace(lang: string): void {
    sentenceControllers.get(lang)?.abort();
    sentenceControllers.set(lang, new AbortController());
  }

  function abortError(): Error {
    const error = new Error('Aborted');
    error.name = 'AbortError';
    return error;
  }

  function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        cleanup();
        reject(abortError());
      };
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        value => {
          cleanup();
          resolve(value);
        },
        error => {
          cleanup();
          reject(error);
        },
      );
    });
  }

  function enqueueSentences<T>(
    lang: string,
    work: () => Promise<T>,
    overdue: () => Error,
  ): Promise<T> {
    const previous = sentenceQueues.get(lang) ?? Promise.resolve();
    let expired = false;
    const ran = previous.then(() => (expired ? (undefined as T) : work()));
    const tail = ran.then(
      () => undefined,
      () => undefined,
    );
    sentenceQueues.set(lang, tail);
    void tail.then(() => {
      if (sentenceQueues.get(lang) === tail) sentenceQueues.delete(lang);
    });
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        expired = true;
        reject(overdue());
      }, limitMs);
      ran.then(
        value => {
          clearTimeout(timer);
          resolve(value);
        },
        error => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  async function sentenceSize(
    lang: string,
    target: string,
    signal?: AbortSignal,
  ): Promise<{ rawBytes: number; root: string } | undefined> {
    try {
      const stored = getReleaseFiles(lang, target, 'summary');
      let summary: unknown = signal
        ? await untilAborted(stored, signal)
        : await stored;
      if (summary === undefined) {
        const url = `/content/${lang}/release-size.${target}.json`;
        const init = { cache: 'no-store' as RequestCache, signal };
        const response = signal
          ? await untilAborted(fetchImpl(url, init), signal)
          : await fetchImpl(url, init);
        if (!response.ok) return undefined;
        const body = response.json();
        summary = signal ? await untilAborted(body, signal) : await body;
      }

      if (!summary || typeof summary !== 'object') return undefined;
      const value = summary as Record<string, unknown>;
      if (value.language !== lang || value.release !== target) return undefined;

      const components = value.components;
      if (!components || typeof components !== 'object') return undefined;
      const sentences = (components as Record<string, unknown>).sentences;
      if (!sentences || typeof sentences !== 'object') return undefined;

      const component = sentences as Record<string, unknown>;
      const rawBytes = component.rawBytes;
      const root = component.root;
      if (
        typeof rawBytes !== 'number' ||
        !Number.isSafeInteger(rawBytes) ||
        rawBytes < 0
      ) {
        return undefined;
      }
      if (!isHex64(root)) return undefined;

      return { rawBytes, root };
    } catch {
      return undefined;
    }
  }

  async function liveSentenceRoot(
    lang: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    try {
      const url = `/content/${lang}/sentences/manifest.json`;
      const init = { cache: 'no-store' as RequestCache, signal };
      const response = signal
        ? await untilAborted(fetchImpl(url, init), signal)
        : await fetchImpl(url, init);
      if (!response.ok) return undefined;
      const body = response.json();
      const manifest: unknown = signal ? await untilAborted(body, signal) : await body;
      if (!manifest || typeof manifest !== 'object') return undefined;
      const root = (manifest as Record<string, unknown>).root;
      return isHex64(root) ? root : undefined;
    } catch {
      return undefined;
    }
  }

  async function dropStaleSentences(lang: string, keepKey: string): Promise<void> {
    const db = await offlineDb();
    const tx = db.transaction(['components', 'reservations'], 'readwrite');
    const components = tx.objectStore('components');
    const reservations = tx.objectStore('reservations');
    const done = tx.done;
    void done.catch(() => undefined);
    let deleted = false;
    try {
      const rows = (await components.getAll()) as ComponentRecord[];
      for (const row of rows) {
        if (row.lang !== lang || row.component !== 'sentences') continue;
        if (row.key === keepKey) continue;
        if (row.state === 'done' || row.state === 'superseded') continue;
        if (row.reservationId) {
          await reservations.delete(row.reservationId);
        }
        await components.delete([row.lang, row.key, row.component]);
        deleted = true;
      }
      await done;
      if (deleted) notifySentences();
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // The transaction already finished.
      }
      await done.catch(() => undefined);
      throw error;
    }
  }

  async function updateSentenceRecord(
    lang: string,
    key: string,
    condition: (record: ComponentRecord | undefined) => boolean,
    update: (record: ComponentRecord) => ComponentRecord,
  ): Promise<boolean> {
    const db = await offlineDb();
    const tx = db.transaction('components', 'readwrite');
    const store = tx.objectStore('components');
    const done = tx.done;
    void done.catch(() => undefined);
    try {
      const record = (await store.get([lang, key, 'sentences'])) as
        | ComponentRecord
        | undefined;
      if (!record || !condition(record)) {
        await done;
        return false;
      }
      await store.put(update(record));
      await done;
      return true;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // The transaction already finished.
      }
      await done.catch(() => undefined);
      throw error;
    }
  }

  function pauseSentences(
    lang: string,
    by: 'user' | 'system' = 'user',
  ): Promise<void> {
    mirror.pause(lang, by === 'system' ? 'system' : 'user');
    abortAndReplace(lang);

    return enqueueSentences(
      lang,
      async () => {
        const records = await listRecords(lang);
        for (const record of records) {
          if (record.component !== 'sentences') continue;
          const changed = await updateSentenceRecord(
            lang,
            record.key,
            row =>
              !!row &&
              (row.state === 'downloading' ||
                row.state === 'waiting-network' ||
                row.state === 'queued'),
            row => ({
              ...row,
              state: 'paused',
              pausedBy: by,
              updatedAt: now(),
            }),
          );
          if (changed) notifySentences();
        }
      },
      () => new SentenceBusyError(),
    );
  }

  async function sweepSentences(lang: string): Promise<void> {
    const db = await offlineDb();
    const reservations = (await db.getAll('reservations')) as Reservation[];
    for (const reservation of reservations) {
      if (reservation.lang === lang && reservation.key.startsWith(SENTENCE_PREFIX)) {
        await releaseReservation(reservation.id);
      }
    }

    const records = await listRecords(lang);
    for (const record of records) {
      if (record.component === 'sentences') {
        await deleteRecord(lang, record.key, 'sentences');
        notifySentences();
      }
    }
  }

  async function deleteSentenceLedger(
    lang: string,
    keepRoot: string | undefined,
  ): Promise<void> {
    try {
      const db = await offlineDb();
      const tx = db.transaction('ledger', 'readwrite');
      const done = tx.done;
      void done.catch(() => undefined);
      try {
        const prefix = `sentences:${lang}:`;
        const rows = await tx.store.getAll();
        for (const row of rows) {
          if (
            row.lang === lang &&
            typeof row.key === 'string' &&
            row.key.startsWith(prefix)
          ) {
            const root = row.key.slice(prefix.length);
            if (root !== keepRoot) await tx.store.delete(row.key);
          }
        }
        await done;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // The transaction already finished.
        }
        await done.catch(() => undefined);
      }
    } catch {
      // A failed delete does not fail Remove; the next enforcement corrects the sum.
    }
  }

  function removeSentences(lang: string): Promise<void> {
    abortAndReplace(lang);
    sentenceRuns.delete(lang);
    mirror.pause(lang, 'user');

    return enqueueSentences(
      lang,
      async () => {
        let active: string | undefined;
        try {
          active = (await mirror.roots(lang)).active;
        } catch {
          active = undefined;
        }

        let open: boolean;
        try {
          open = await clozeOpen(lang);
        } catch {
          open = true;
        }

        const keepRoot = open && active ? active : undefined;

        await sweepSentences(lang);
        await setSentencesEnabled(lang, false);

        try {
          await mirror.prune(lang, {
            keepRoots: keepRoot ? [keepRoot] : [],
            dropActive: !open,
          });
        } catch {
          throw new CourseRemoveIncompleteError();
        }

        await mirror.settled?.();
        await sweepSentences(lang);
        await deleteSentenceLedger(lang, keepRoot);
      },
      () => new CourseRemoveIncompleteError(),
    );
  }

  async function settleSentenceRun(
    lang: string,
    key: string | undefined,
    reservationId: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return;
    if (!key || !reservationId) return;
    const changed = await updateSentenceRecord(
      lang,
      key,
      row =>
        !!row &&
        !signal.aborted &&
        row.state === 'downloading' &&
        row.reservationId === reservationId,
      row => ({
        ...clearPausedBy(row),
        state: 'incomplete',
        updatedAt: now(),
      }),
    );
    if (changed) notifySentences();
  }

  interface SentenceSetupResult {
    stop: boolean;
    key?: string;
    reservationId?: string;
  }

  async function setupSentences(
    lang: string,
    signal: AbortSignal,
  ): Promise<SentenceSetupResult> {
    try {
      if (signal.aborted) return { stop: true };

      const target = await readPin(lang, 'discovered');
      if (signal.aborted) return { stop: true };
      if (!target) throw new NoDiscoveredReleaseError();

      const size = await sentenceSize(lang, target, signal);
      if (signal.aborted) return { stop: true };
      if (!size) throw new SentenceSizeUnavailableError();

      const live = await liveSentenceRoot(lang, signal);
      if (signal.aborted) return { stop: true };
      const root = live ?? size.root;
      const key = `${SENTENCE_PREFIX}${root}`;

      await dropStaleSentences(lang, key);
      if (signal.aborted) return { stop: true };

      const record = await getRecord(lang, key, 'sentences');
      if (signal.aborted) return { stop: true };

      if (record?.state === 'done') {
        // A completed root needs no reservation and no record change.
      } else if (record?.reservationId) {
        const reservationId = record.reservationId;
        const changed = await updateSentenceRecord(
          lang,
          key,
          row =>
            !!row &&
            row.state !== 'done' &&
            row.reservationId === reservationId,
          row => ({
            ...clearPausedBy(row),
            state: 'downloading',
            updatedAt: now(),
          }),
        );
        if (changed) notifySentences();
        if (signal.aborted) return { stop: true };
      } else {
        const result = await reserveFor(
          { lang, key, component: 'sentences' },
          size.rawBytes,
          'download',
          {
            guard: {
              admitWrite: (...args: Parameters<CapGuard['admitWrite']>) =>
                untilAborted(getGuard().admitWrite(...args), signal),
            },
          },
        );

        if (signal.aborted) return { stop: true };

        if (!result.ok) {
          await putRecord({
            lang,
            key,
            component: 'sentences',
            purpose: 'download',
            state: 'refused',
            filesDone: 0,
            filesTotal: 0,
            updatedAt: now(),
          });
          notifySentences();
          return { stop: true };
        }

        const reservationId = result.reservation.id;
        const next: ComponentRecord = {
          lang,
          key,
          component: 'sentences',
          purpose: record?.purpose ?? 'download',
          state: 'downloading',
          filesDone: record?.filesDone ?? 0,
          filesTotal: record?.filesTotal ?? 0,
          reservationId,
          updatedAt: now(),
        };

        try {
          await putRecord(next);
        } catch (error) {
          if (signal.aborted) return { stop: true };
          await releaseReservation(reservationId).catch(() => undefined);
          throw error;
        }
        notifySentences();
        if (signal.aborted) return { stop: true };
      }

      await setSentencesEnabled(lang, true);
      if (signal.aborted) return { stop: true };

      const current = await getRecord(lang, key, 'sentences');
      if (signal.aborted) return { stop: true };
      return { stop: false, key, reservationId: current?.reservationId };
    } catch (error) {
      if (signal.aborted) return { stop: true };
      throw error;
    }
  }

  function runSentences(lang: string, mode: 'start' | 'resume'): Promise<void> {
    const existing = sentenceRuns.get(lang);
    if (existing) return existing;

    const signal = controllerFor(lang).signal;

    const run = (async (): Promise<void> => {
      let setup: SentenceSetupResult;
      try {
        setup = await enqueueSentences(
          lang,
          () => setupSentences(lang, signal),
          () => new SentenceBusyError(),
        );
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }

      if (setup.stop || signal.aborted) return;

      try {
        if (mode === 'start') {
          await mirror.start(lang);
        } else {
          await mirror.resume(lang);
        }
      } catch {
        // The row settles as incomplete below; the reservation stays for Resume.
      }

      await settleSentenceRun(lang, setup.key, setup.reservationId, signal);
    })();

    let tracked!: Promise<void>;
    tracked = run.finally(() => {
      if (sentenceRuns.get(lang) === tracked) sentenceRuns.delete(lang);
    });
    sentenceRuns.set(lang, tracked);
    return tracked;
  }

  const installs = new Map<string, Set<AbortController>>();
  function cancel(lang: string) {
    for (const controller of installs.get(lang) ?? []) controller.abort();
  }
  async function displayRecord(lang: string, release: string, record: ComponentRecord) {
    if (deps.companion && record.component === 'lessons' && record.state === 'done' &&
        !await deps.companion.ready(lang, release)) {
      return { release, record: { ...record, state: 'incomplete' as const } };
    }
    return { release, record };
  }

  async function complete(
    lang: string,
    target: string,
    component: FileComponent,
    stopped: () => boolean = () => false,
  ): Promise<void> {
    const record = await deps.engine.record(ref(lang, target, component));
    if (!record || record.state !== 'done' || stopped()) return;
    if (deps.companion) {
      if (component === 'lessons') {
        const controller = new AbortController();
        const active = installs.get(lang) ?? new Set<AbortController>();
        installs.set(lang, active);
        active.add(controller);
        try {
          await deps.companion.install(lang, target, controller.signal);
        } catch (error) {
          if (controller.signal.aborted) return;
          throw error;
        } finally {
          active.delete(controller);
          if (!active.size) installs.delete(lang);
          notifyJobs();
        }
      }
      if (stopped() || !await deps.companion.ready(lang, target) ||
          (await deps.engine.record(ref(lang, target, 'lessons')))?.state !== 'done' ||
          await readPin(lang, 'discovered') !== target || stopped()) return;
    }

    const retained = await readPin(lang, 'retained');
    if (retained !== undefined && retained !== target) return;

    try {
      await promote(lang, target);
    } catch (error) {
      if (error instanceof PromotionRefusedError) return;
      throw error;
    }
  }

  function uniqueReleases(list: readonly (string | undefined)[]): string[] {
    const seen = new Set<string>();
    const releases: string[] = [];
    for (const release of list) {
      if (!release || seen.has(release)) continue;
      seen.add(release);
      releases.push(release);
    }
    return releases;
  }

  async function pinnedReleases(lang: string): Promise<string[]> {
    const discovered = await readPin(lang, 'discovered');
    const staging = await readPin(lang, 'staging');
    const retained = await readPin(lang, 'retained');
    return uniqueReleases([discovered, staging, retained]);
  }

  // The r6 per-release removal. The engine can settle with intent still set: a record
  // with purpose staging, or a start that hadn't written its record. So every caller
  // clears the component's intent itself after this resolves.
  async function removeReleases(
    lang: string,
    component: FileComponent,
    releases: readonly string[],
  ): Promise<void> {
    for (const release of releases) {
      await deps.engine.remove(ref(lang, release, component));
    }

    for (const release of releases) {
      const record = await deps.engine.record(ref(lang, release, component));
      if (record) throw new CourseRemoveIncompleteError();
    }
  }

  interface DownloadJob {
    lang: string;
    press: DownloadPress | undefined;
    stopped: boolean;
    release: string | undefined;
    current: ReleaseRef | undefined;
    waiters: Array<() => void>;
    resolve: () => void;
    reject: (error: unknown) => void;
  }

  const JOB_PARTS: readonly FileComponent[] = ['lessons', 'search', 'grammar', 'audio'];
  const jobQueue: DownloadJob[] = [];
  const jobListeners = new Set<() => void>();
  let runningJob: DownloadJob | undefined;

  function notifyJobs(): void {
    for (const listener of [...jobListeners]) {
      try {
        listener();
      } catch {
        // A listener never breaks job state.
      }
    }
  }

  async function runJob(job: DownloadJob): Promise<void> {
    const release = await readPin(job.lang, 'discovered');
    if (!release) throw new NoDiscoveredReleaseError();
    job.release = release;
    // A stopped job (Pause or Remove) saves no target. No await sits between this
    // check and the extendTarget call below.
    if (job.stopped) return;

    const target: DownloadTarget | undefined = job.press
      ? (await extendTarget(job.lang, release, job.press, now())).target
      : await getTarget(job.lang, release);
    if (!target) return;

    for (const part of JOB_PARTS) {
      if (job.stopped) return;
      const keys = target.fileKeys[part];
      if (!keys || keys.length === 0) continue;

      const partRef = ref(job.lang, release, part);
      const existing = await deps.engine.record(partRef);
      if (job.stopped) return;

      // No await between this point and the engine call, so a pause either
      // lands before it (stopped) or finds `current` set.
      job.current = partRef;
      try {
        if (!existing || existing.state === 'superseded') {
          await deps.engine.start(partRef, 'download');
        } else {
          await deps.engine.resume(partRef);
        }
      } finally {
        job.current = undefined;
      }

      const record = await deps.engine.record(partRef);
      if (record?.state !== 'done') return;
      await complete(job.lang, release, part, () => job.stopped);
    }
  }

  function advanceJobs(): void {
    if (runningJob) return;
    const next = jobQueue.shift();
    if (!next) return;
    runningJob = next;
    void runJob(next).then(
      () => settleJob(next, true, undefined),
      (error: unknown) => settleJob(next, false, error),
    );
  }

  function settleJob(job: DownloadJob, ok: boolean, error: unknown): void {
    if (runningJob === job) runningJob = undefined;
    advanceJobs();
    notifyJobs();
    if (ok) job.resolve();
    else job.reject(error);
    for (const waiter of job.waiters.splice(0)) waiter();
  }

  function enqueueJob(lang: string, press: DownloadPress | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      jobQueue.push({
        lang,
        press,
        stopped: false,
        release: undefined,
        current: undefined,
        waiters: [],
        resolve,
        reject,
      });
      advanceJobs();
      notifyJobs();
    });
  }

  function dropQueuedJobs(lang?: string): void {
    const dropped: DownloadJob[] = [];
    for (let index = jobQueue.length - 1; index >= 0; index -= 1) {
      if (lang === undefined || jobQueue[index].lang === lang) {
        dropped.unshift(jobQueue[index]);
        jobQueue.splice(index, 1);
      }
    }
    if (dropped.length === 0) return;
    notifyJobs();
    for (const job of dropped) job.resolve();
  }

  function stopAllJobs(): void {
    if (runningJob) runningJob.stopped = true;
    dropQueuedJobs();
  }

  return {
    async estimate(
      lang: string,
      component: ComponentKey,
    ): Promise<{ bytes: number | null; approximate: boolean }> {
      if (component === 'sentences') {
        try {
          const target = await readPin(lang, 'discovered');
          if (!target) return { bytes: null, approximate: true };

          const size = await sentenceSize(lang, target);
          if (!size) return { bytes: null, approximate: true };

          const live = await liveSentenceRoot(lang);
          return { bytes: size.rawBytes, approximate: live !== size.root };
        } catch {
          return { bytes: null, approximate: true };
        }
      }

      const target = await readPin(lang, 'discovered');
      if (!target) return { bytes: null, approximate: true };
      return deps.engine.estimate(ref(lang, target, component));
    },

    start(lang: string, component: ComponentKey): Promise<void> {
      if (component === 'sentences') return runSentences(lang, 'start');

      return (async () => {
        const target = await readPin(lang, 'discovered');
        if (!target) throw new NoDiscoveredReleaseError();
        const targetRef = ref(lang, target, component);
        await deps.engine.start(targetRef, 'download');
        await complete(lang, target, component);
      })();
    },

    async pause(lang: string, component: ComponentKey): Promise<void> {
      if (component === 'sentences') return pauseSentences(lang);
      if (component === 'lessons') cancel(lang);

      const target = await readPin(lang, 'discovered');
      if (!target) return;
      deps.engine.pause(ref(lang, target, component));
    },

    async pauseAllForSystem(): Promise<void> {
      stopAllJobs();
      for (const lang of installs.keys()) cancel(lang);
      await deps.engine.pauseAllForSystem();

      const records = await listRecords();
      const languages = new Set<string>();
      for (const record of records) {
        if (record.component !== 'sentences') continue;
        if (
          record.state === 'downloading' ||
          record.state === 'waiting-network' ||
          record.state === 'queued'
        ) {
          languages.add(record.lang);
        }
      }
      for (const lang of sentenceRuns.keys()) languages.add(lang);
      const runs = [...sentenceRuns.values()];

      await Promise.allSettled(
        [...languages].map(lang =>
          Promise.resolve().then(() => pauseSentences(lang, 'system')),
        ),
      );
      await Promise.allSettled(runs);
      await mirror.quiesce?.();
      await mirror.settled?.();
    },

    resume(lang: string, component: ComponentKey): Promise<void> {
      if (component === 'sentences') return runSentences(lang, 'resume');

      return (async () => {
        const target = await readPin(lang, 'discovered');
        if (!target) throw new NoDiscoveredReleaseError();
        const targetRef = ref(lang, target, component);
        await deps.engine.resume(targetRef);
        await complete(lang, target, component);
      })();
    },

    async remove(lang: string, component: ComponentKey): Promise<void> {
      if (component === 'sentences') {
        await removeSentences(lang);
        return;
      }

      if (component === 'lessons') {
        cancel(lang);
        await deps.companion?.remove(lang);
      }
      const releases = await pinnedReleases(lang);
      await removeReleases(lang, component, releases);
      await removeIntent(lang, component, now());
    },

    async display(
      lang: string,
      component: ComponentKey,
    ): Promise<CourseDownloadDisplay | undefined> {
      if (component === 'sentences') {
        const records = (await listRecords(lang)).filter(
          record => record.component === 'sentences',
        );
        const newest = (rows: ComponentRecord[]): ComponentRecord | undefined =>
          rows.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0];

        const done = newest(records.filter(record => record.state === 'done'));
        if (done) {
          return { release: done.key.slice(SENTENCE_PREFIX.length), record: done };
        }

        const live = newest(records.filter(record => record.state !== 'superseded'));
        if (live) {
          return { release: live.key.slice(SENTENCE_PREFIX.length), record: live };
        }

        return undefined;
      }

      const retained = await readPin(lang, 'retained');
      const discovered = await readPin(lang, 'discovered');

      if (retained) {
        const record = await deps.engine.record(ref(lang, retained, component));
        if (record?.state === 'done') return displayRecord(lang, retained, record);
      }

      if (discovered) {
        const record = await deps.engine.record(ref(lang, discovered, component));
        if (record) return displayRecord(lang, discovered, record);
      }

      return undefined;
    },

    download(lang: string, press: DownloadPress): Promise<void> {
      return enqueueJob(lang, press);
    },

    resumeDownload(lang: string): Promise<void> {
      return enqueueJob(lang, undefined);
    },

    async pauseDownload(lang: string): Promise<void> {
      cancel(lang);
      dropQueuedJobs(lang);
      const running = runningJob;
      if (running && running.lang === lang) {
        running.stopped = true;
        if (running.current) deps.engine.pause(running.current);
      }
    },

    async removeDownload(lang: string): Promise<void> {
      // Everything up to the first await runs synchronously, so a Download pressed
      // just before is already the running job and sees `stopped` before it saves.
      cancel(lang);
      dropQueuedJobs(lang);
      const running = runningJob;
      let jobRelease: string | undefined;
      if (running && running.lang === lang) {
        running.stopped = true;
        if (running.current) deps.engine.pause(running.current);
        await new Promise<void>(resolve => {
          running.waiters.push(resolve);
        });
        jobRelease = running.release;
      }

      let failed = false;
      let firstError: unknown;

      await deps.companion?.remove(lang);
      const targets = await listTargets(lang);
      if (targets.length > 0) {
        const parts = JOB_PARTS.filter(part =>
          targets.some(target => (target.fileKeys[part]?.length ?? 0) > 0),
        );
        const releases = uniqueReleases([
          ...(await pinnedReleases(lang)),
          ...targets.map(target => target.release),
          jobRelease,
        ]);

        for (const part of parts) {
          try {
            await removeReleases(lang, part, releases);
            await removeIntent(lang, part, now());
          } catch (error) {
            if (!failed) {
              failed = true;
              firstError = error;
            }
          }
        }

        // The targets go last: after an error they stay, so Remove can be pressed again.
        if (!failed) {
          try {
            for (const target of targets) {
              await removeTarget(lang, target.release);
            }
          } catch (error) {
            failed = true;
            firstError = error;
          }
        }
      }

      notifyJobs();
      if (failed) throw firstError;
    },

    async downloadSize(lang: string, press: DownloadPress): Promise<DownloadSize> {
      const release = await readPin(lang, 'discovered');
      if (!release) return { course: null, audio: null, saved: null, adds: null };

      const stored = await getTarget(lang, release);
      const courseParts: readonly FileComponent[] = ['lessons', 'search', 'grammar'];
      const pressed = (part: FileComponent): string[] => [
        ...new Set(press.fileKeys[part] ?? []),
      ];
      const savedKeys = (part: FileComponent): string[] => [
        ...new Set(stored?.fileKeys[part] ?? []),
      ];

      const course = await sumSizes(
        sizeOf,
        lang,
        release,
        courseParts.map((part): [FileComponent, string[]] => [part, pressed(part)]),
      );
      const audio = await sumSizes(sizeOf, lang, release, [['audio', pressed('audio')]]);
      const saved = await sumSizes(
        sizeOf,
        lang,
        release,
        JOB_PARTS.map((part): [FileComponent, string[]] => [part, savedKeys(part)]),
      );
      const adds = await sumSizes(
        sizeOf,
        lang,
        release,
        JOB_PARTS.map((part): [FileComponent, string[]] => {
          const have = new Set(savedKeys(part));
          return [part, pressed(part).filter(key => !have.has(key))];
        }),
      );

      const extra = deps.companion?.size(lang, release) ?? 0;
      const include = (size: number | null, yes: boolean) => size === null ? null : size + (yes ? extra : 0);
      const requested = pressed('lessons').length > 0;
      const included = savedKeys('lessons').length > 0;
      return { course: include(course, requested), audio, saved: include(saved, included), adds: include(adds, requested && !included) };
    },

    job(lang: string): 'queued' | 'running' | undefined {
      if (runningJob && runningJob.lang === lang) return 'running';
      if (jobQueue.some(queued => queued.lang === lang)) return 'queued';
      return undefined;
    },

    subscribe(cb: () => void): () => void {
      const engineUnsubscribe = deps.engine.subscribe(cb);
      const mirrorUnsubscribe = mirror.onAccounting(() => cb());
      sentenceListeners.add(cb);
      jobListeners.add(cb);

      return () => {
        engineUnsubscribe();
        mirrorUnsubscribe();
        sentenceListeners.delete(cb);
        jobListeners.delete(cb);
      };
    },
  };
}
