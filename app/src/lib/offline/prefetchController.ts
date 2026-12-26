import { PREFETCH_BURST_BYTES, collectPlanInput } from './planInputs';
import { computePlan } from './prefetchPlan';
import type { MaterializedPlanInput, PlanItem } from './planTypes';
import { PREFETCH_NETWORK_POLICY } from './defaults';
import type { BatteryPort, IdlePort, NetworkPort } from './ports';
import type { CapGuard } from './capGuard';
import { createCapGuard, measureResponse } from './capGuard';
import { offlineDb, type LedgerRow } from './offlineDb';
import { recordFile } from './ledger';
import {
  createWebBatteryPort,
  createWebCachePort,
  createWebIdlePort,
  createWebNetworkPort,
} from './webAdapters';
import { findRootActive } from './offlinePrime';
import { contentCacheName } from '../../offline-sw/contentRoute';
import { getStoredLanguage } from '../content';
import { referenceBuildEnabled } from '../grammarReferenceLinks';
import { isPublicGrammarReferenceLocation } from './grammarIdentity';
import {
  getStoredOfflineAllowMobileData,
  getStoredOfflinePrefetchEnabled,
} from '../settings';

export const PREFETCH_BYTES_PER_HOUR = 20 * 1024 * 1024;
export const PREFETCH_CONCURRENCY = 2;
export const FOREGROUND_PAUSE_MS = 10_000;
export const SESSION_END_DELAY_MS = 5_000;
export const PREFETCH_IDLE_TIMEOUT_MS = 30_000;
export const PRIME_REPLY_TIMEOUT_MS = 30_000;

export interface PrefetchStoreResult {
  stored: boolean;
  bytes: number;
  reason?: 'cap' | 'auth' | 'network' | 'http' | 'no-worker' | 'timeout' | 'aborted';
}

export interface PrefetchStores {
  content(item: PlanItem, signal: AbortSignal): Promise<PrefetchStoreResult>;
  document(item: PlanItem, signal: AbortSignal): Promise<PrefetchStoreResult>;
  warm(item: PlanItem, signal: AbortSignal): Promise<PrefetchStoreResult>;
  audio?: (item: PlanItem, signal: AbortSignal) => Promise<PrefetchStoreResult>;
}

export interface PrefetchStats {
  prefetchedBytes: number;
  /** hits: candidates whose key was already cached when the plan was read. */
  hits: number;
  /** misses: items in this run's plan, whether or not they were dispatched. */
  misses: number;
  aborts: number;
  skips: Record<string, number>;
  bucket?: { tokens: number; at: number };
}

export interface PrefetchDeps {
  network: Pick<NetworkPort, 'online' | 'saveData' | 'effectiveType' | 'metered'>;
  battery: BatteryPort;
  idle: Pick<IdlePort, 'request' | 'cancel'>;
  visible(): boolean;
  events: {
    addEventListener(type: string, cb: () => void, opts?: unknown): void;
    removeEventListener(type: string, cb: () => void, opts?: unknown): void;
  };
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  settings(): { prefetchEnabled: boolean; allowMobileData: boolean };
  language(): string;
  collect(lang: string): Promise<MaterializedPlanInput>;
  guard: Pick<CapGuard, 'admitWrite'>;
  stores: PrefetchStores;
  stats: {
    read(): Promise<PrefetchStats | undefined>;
    write(stats: PrefetchStats): Promise<void>;
  };
  log(line: string): void;
  debug: boolean;
  /** Set by the web wiring so the first real route change compares against the opening path. */
  initialPathname?: string;
}

export interface PrefetchController {
  start(): void;
  routeChanged(pathname: string): void;
  stop(): void;
  idle(): Promise<void>;
}

const INPUT_LISTENER_OPTS = { passive: true, capture: true } as const;

function emptyStats(): PrefetchStats {
  return {
    prefetchedBytes: 0,
    hits: 0,
    misses: 0,
    aborts: 0,
    skips: {},
  };
}

function mergeStats(stored: PrefetchStats | undefined): PrefetchStats {
  return {
    prefetchedBytes: stored?.prefetchedBytes ?? 0,
    hits: stored?.hits ?? 0,
    misses: stored?.misses ?? 0,
    aborts: stored?.aborts ?? 0,
    skips: { ...(stored?.skips ?? {}) },
    ...(stored?.bucket ? { bucket: { ...stored.bucket } } : {}),
  };
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

const ABORTED = Symbol('aborted');

async function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof ABORTED> {
  if (signal.aborted) return ABORTED;

  return new Promise<T | typeof ABORTED>((resolve, reject) => {
    let settled = false;

    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      run();
    };

    const onAbort = (): void => finish(() => resolve(ABORTED));

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

export function createPrefetchController(deps: PrefetchDeps): PrefetchController {
  let started = false;
  let stopped = false;
  let running = false;
  let activeRun: Promise<void> | null = null;
  let activeStats: PrefetchStats | null = null;
  let runAbort: AbortController | null = null;
  let idlePending = false;
  let idleHandle: number | null = null;
  let sessionTimer: unknown = null;
  let previousPathname: string | undefined = deps.initialPathname;
  let pauseUntil = 0;
  let runPendingAborts = 0;
  const sleepCancels = new Set<() => void>();

  const log = (line: string): void => {
    if (deps.debug) deps.log(`[prefetch] ${line}`);
  };

  const sleep = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      let settled = false;
      let handle: unknown;

      const done = (): void => {
        if (settled) return;
        settled = true;
        sleepCancels.delete(cancel);
        deps.clearTimer(handle);
        resolve();
      };

      const cancel = (): void => done();
      handle = deps.setTimer(done, ms);
      sleepCancels.add(cancel);
    });

  const waitWhilePaused = async (signal: AbortSignal): Promise<boolean> => {
    while (!stopped && !signal.aborted) {
      const remaining = pauseUntil - deps.now();
      if (remaining <= 0) return true;
      // More than one pause away means the clock moved backwards: end the pause.
      if (remaining > FOREGROUND_PAUSE_MS) {
        pauseUntil = 0;
        return true;
      }
      await sleep(remaining);
    }
    return false;
  };

  const readStatsSafe = async (): Promise<PrefetchStats> => {
    try {
      return mergeStats(await deps.stats.read());
    } catch {
      return emptyStats();
    }
  };

  const writeStatsSafe = async (stats: PrefetchStats): Promise<void> => {
    try {
      await deps.stats.write(stats);
    } catch {
      // Prefetch accounting must never affect the page.
    }
  };

  const recordGateSkip = async (reason: string): Promise<void> => {
    const stats = await readStatsSafe();
    stats.aborts += runPendingAborts;
    runPendingAborts = 0;
    stats.skips[reason] = (stats.skips[reason] ?? 0) + 1;
    log(`SKIP ${reason}`);
    await writeStatsSafe(stats);
  };

  const checkGates = async (): Promise<string | undefined> => {
    const settings = deps.settings();

    if (!settings.prefetchEnabled) return 'disabled';
    if (!deps.network.online()) return 'offline';
    if (deps.network.saveData()) return 'save-data';

    const effectiveType = deps.network.effectiveType();
    if (
      effectiveType === 'slow-2g' ||
      effectiveType === '2g' ||
      effectiveType === '3g'
    ) {
      return 'slow-network';
    }

    if ((PREFETCH_NETWORK_POLICY as string) === 'unmetered-only') {
      const metered = deps.network.metered();
      if (metered === true && !settings.allowMobileData) return 'metered';
    }

    try {
      const level = await deps.battery.level();
      if (level !== undefined && level < 0.2) {
        const charging = await deps.battery.charging();
        if (charging !== true) return 'battery';
      }
    } catch {
      // A battery read that rejects passes, as the worker gate does.
    }

    if (!deps.visible()) return 'hidden';

    return undefined;
  };

  const pauseFor = (reason: 'input' | 'route'): void => {
    const now = deps.now();
    if (pauseUntil > now) {
      // Extending the current pause must not count or log again.
      pauseUntil = now + FOREGROUND_PAUSE_MS;
      return;
    }

    pauseUntil = now + FOREGROUND_PAUSE_MS;
    log(`ABORT ${reason}`);
    if (!running) return;
    if (activeStats !== null) activeStats.aborts += 1;
    else runPendingAborts += 1;
  };

  const abortHidden = (): void => {
    if (runAbort === null || runAbort.signal.aborted) return;
    runAbort.abort();
    if (activeStats !== null) activeStats.aborts += 1;
    else runPendingAborts += 1;
    log('ABORT hidden');
    for (const cancel of [...sleepCancels]) cancel();
  };

  const onInput = (): void => {
    pauseFor('input');
  };

  const onPageHide = (): void => {
    abortHidden();
  };

  const onVisibilityChange = (): void => {
    if (!deps.visible()) abortHidden();
  };

  const requestIdleRun = (): void => {
    if (stopped || running || idlePending) return;
    idlePending = true;

    try {
      idleHandle = deps.idle.request(() => {
        idlePending = false;
        idleHandle = null;
        if (stopped || running) return;

        running = true;
        activeRun = executeRun()
          .catch(() => undefined)
          .finally(() => {
            running = false;
            activeRun = null;
          });
      }, { timeoutMs: PREFETCH_IDLE_TIMEOUT_MS });
    } catch {
      idlePending = false;
      idleHandle = null;
    }
  };

  const scheduleSessionEnd = (): void => {
    if (stopped || sessionTimer !== null) return;

    sessionTimer = deps.setTimer(() => {
      sessionTimer = null;
      if (stopped || running) return;
      requestIdleRun();
    }, SESSION_END_DELAY_MS);
  };

  const routeStore = async (
    item: PlanItem,
    signal: AbortSignal,
  ): Promise<PrefetchStoreResult | { skip: string }> => {
    switch (item.layer) {
      case 'content':
        return deps.stores.content(item, signal);
      case 'document':
        return deps.stores.document(item, signal);
      case 'sentence-warm':
        return deps.stores.warm(item, signal);
      case 'audio':
        if (deps.stores.audio === undefined) return { skip: 'audio-no-route' };
        return deps.stores.audio(item, signal);
      case 'reader':
        return { skip: 'no-route' };
      default:
        return { skip: 'no-route' };
    }
  };

  const executeRun = async (): Promise<void> => {
    if (stopped) return;

    const controller = new AbortController();
    runAbort = controller;
    const signal = controller.signal;
    let stats: PrefetchStats | null = null;
    let wroteStats = false;

    const writeStatsOnce = async (): Promise<void> => {
      if (wroteStats || stats === null) return;
      wroteStats = true;
      await writeStatsSafe(stats);
    };

    try {
      const initialGate = await checkGates();

      if (stopped || signal.aborted) {
        stats = await readStatsSafe();
        stats.aborts += runPendingAborts;
        runPendingAborts = 0;
        await writeStatsSafe(stats);
        wroteStats = true;
        return;
      }

      if (initialGate !== undefined) {
        stats = await readStatsSafe();
        stats.aborts += runPendingAborts;
        runPendingAborts = 0;
        stats.skips[initialGate] = (stats.skips[initialGate] ?? 0) + 1;
        log(`SKIP ${initialGate}`);
        await writeStatsSafe(stats);
        wroteStats = true;
        return;
      }

      stats = await readStatsSafe();
      stats.aborts += runPendingAborts;
      runPendingAborts = 0;
      activeStats = stats;

      if (stopped || signal.aborted) {
        await writeStatsOnce();
        return;
      }

      let input: MaterializedPlanInput;
      try {
        input = await deps.collect(deps.language());
      } catch {
        stats.skips.collect = (stats.skips.collect ?? 0) + 1;
        log('SKIP collect');
        return;
      }

      if (stopped || signal.aborted) return;

      const bucketNow = deps.now();
      let tokens: number;

      if (stats.bucket !== undefined) {
        let elapsedMs = bucketNow - stats.bucket.at;
        if (!Number.isFinite(elapsedMs) || elapsedMs < 0) elapsedMs = 0;
        tokens = Math.min(
          PREFETCH_BURST_BYTES,
          stats.bucket.tokens +
            (elapsedMs / 3_600_000) * PREFETCH_BYTES_PER_HOUR,
        );
      } else {
        tokens = PREFETCH_BURST_BYTES;
      }

      stats.bucket = { tokens, at: bucketNow };

      const planned = computePlan({
        ...input,
        burstBytes: Math.min(input.burstBytes, Math.floor(tokens)),
      });
      const totalBytes = planned.reduce((sum, item) => sum + item.estBytes, 0);

      log(`PLAN ${planned.length} items ${totalBytes}`);

      stats.hits += input.candidates.filter((candidate) =>
        input.cachedKeys.has(candidate.key),
      ).length;
      stats.misses += planned.length;

      let next = 0;
      let reserved = 0;
      let stopRequested = false;
      let gateFailureCounted = false;
      let bucketCounted = false;
      const active = new Set<Promise<void>>();

      if (planned.length < computePlan(input).length) {
        bucketCounted = true;
        stats.skips.bucket = (stats.skips.bucket ?? 0) + 1;
        log('SKIP bucket');
      }

      const markGateFailure = (reason: string): void => {
        if (!gateFailureCounted) {
          gateFailureCounted = true;
          stats!.skips[reason] = (stats!.skips[reason] ?? 0) + 1;
          log(`SKIP ${reason}`);
        }
        stopRequested = true;
      };

      const markBucketFailure = (): void => {
        if (!bucketCounted) {
          bucketCounted = true;
          stats!.skips.bucket = (stats!.skips.bucket ?? 0) + 1;
          log('SKIP bucket');
        }
        stopRequested = true;
      };

      const startStore = (item: PlanItem): void => {
        reserved += item.estBytes;

        let task: Promise<void>;
        task = (async () => {
          let outcome: PrefetchStoreResult | { skip: string };
          try {
            outcome = await routeStore(item, signal);
          } catch {
            outcome = { stored: false, bytes: 0 };
          }

          reserved -= item.estBytes;

          if ('skip' in outcome) {
            stats!.skips[outcome.skip] = (stats!.skips[outcome.skip] ?? 0) + 1;
            log(`SKIP ${outcome.skip} ${item.key}`);
            return;
          }

          if (outcome.stored) {
            stats!.prefetchedBytes += outcome.bytes;
            tokens = Math.max(0, tokens - outcome.bytes);
            stats!.bucket = { tokens, at: bucketNow };
            log(`FETCH ${item.key} ${outcome.bytes}`);
          } else if (outcome.reason !== 'aborted') {
            const reason = outcome.reason ?? 'failed';
            stats!.skips[reason] = (stats!.skips[reason] ?? 0) + 1;
            log(`SKIP ${reason} ${item.key}`);
          }
        })()
          .catch(() => undefined)
          .finally(() => {
            active.delete(task);
          });

        active.add(task);
      };

      while (!stopped && !signal.aborted && !stopRequested && next < planned.length) {
        if (active.size >= PREFETCH_CONCURRENCY) {
          await Promise.race(active);
          continue;
        }

        const item = planned[next]!;

        const mayContinue = await waitWhilePaused(signal);
        if (!mayContinue || stopRequested) break;

        if (stopped || signal.aborted || stopRequested) break;

        const gate = await checkGates();
        if (gate !== undefined) {
          markGateFailure(gate);
          break;
        }

        if (stopped || signal.aborted || stopRequested) break;

        if (tokens - reserved < item.estBytes) {
          markBucketFailure();
          break;
        }

        let admitted = false;
        try {
          admitted = (await deps.guard.admitWrite(item.layer, item.estBytes)).ok;
        } catch {
          admitted = false;
        }

        if (stopped || signal.aborted || stopRequested) break;

        if (!admitted) {
          stats.skips.cap = (stats.skips.cap ?? 0) + 1;
          log(`SKIP cap ${item.key}`);
          next += 1;
          continue;
        }

        let readyToStart = false;

        while (true) {
          if (stopped || signal.aborted || stopRequested) break;

          if (pauseUntil !== 0 && pauseUntil > deps.now()) {
            const resumed = await waitWhilePaused(signal);
            if (!resumed) break;

            const gateAfterPause = await checkGates();
            if (gateAfterPause !== undefined) {
              markGateFailure(gateAfterPause);
              break;
            }

            if (stopped || signal.aborted || stopRequested) break;
            continue;
          }

          if (tokens - reserved < item.estBytes) {
            markBucketFailure();
            break;
          }

          readyToStart = true;
          break;
        }

        if (!readyToStart) break;

        startStore(item);
        next += 1;
      }

      await Promise.all(active);
    } finally {
      if (runAbort === controller) runAbort = null;
      if (stats !== null) {
        stats.aborts += runPendingAborts;
        runPendingAborts = 0;
        if (!wroteStats) {
          wroteStats = true;
          await writeStatsSafe(stats);
        }
        if (activeStats === stats) activeStats = null;
      } else {
        runPendingAborts = 0;
        activeStats = null;
      }
    }
  };

  const start = (): void => {
    if (started || stopped) return;
    started = true;

    try {
      deps.events.addEventListener('pointerdown', onInput, INPUT_LISTENER_OPTS);
      deps.events.addEventListener('keydown', onInput, INPUT_LISTENER_OPTS);
      deps.events.addEventListener('pagehide', onPageHide, { capture: true });
      deps.events.addEventListener(
        'visibilitychange',
        onVisibilityChange,
        { capture: true },
      );
    } catch {
      // Listener installation is best-effort; prefetch never affects the page.
    }

    requestIdleRun();
  };

  const routeChanged = (pathname: string): void => {
    if (stopped) return;

    const previous = previousPathname;
    previousPathname = pathname;

    pauseFor('route');

    if (
      previous !== undefined &&
      previous.startsWith('/session') &&
      !pathname.startsWith('/session')
    ) {
      scheduleSessionEnd();
    }
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;

    try {
      deps.events.removeEventListener('pointerdown', onInput, INPUT_LISTENER_OPTS);
      deps.events.removeEventListener('keydown', onInput, INPUT_LISTENER_OPTS);
      deps.events.removeEventListener('pagehide', onPageHide, { capture: true });
      deps.events.removeEventListener(
        'visibilitychange',
        onVisibilityChange,
        { capture: true },
      );
    } catch {
      // Listener removal is best-effort.
    }

    if (idleHandle !== null) {
      deps.idle.cancel(idleHandle);
      idleHandle = null;
      idlePending = false;
    }

    if (sessionTimer !== null) {
      deps.clearTimer(sessionTimer);
      sessionTimer = null;
    }

    for (const cancel of [...sleepCancels]) cancel();
    pauseUntil = 0;

    if (runAbort !== null && !runAbort.signal.aborted) runAbort.abort();
  };

  const idle = (): Promise<void> => {
    if (activeRun === null) return Promise.resolve();
    return activeRun.then(() => undefined);
  };

  return { start, routeChanged, stop, idle };
}

interface StatsLedgerRow extends LedgerRow {
  stats?: PrefetchStats;
}

interface SentenceBridgeLike {
  warmCards(
    lang: string,
    cardIds: string[],
  ): Promise<{ stored: number; bytes: number }>;
}

// The idle study plan includes the default course's pointer even without a
// guest pick. A public reader needs only the independent resource primer.
// Check the current query on each run, including after query-only navigation.
export function webPrefetchEnabled({ pathname, search }: Pick<Location, 'pathname' | 'search'>): boolean {
  if (referenceBuildEnabled() && isPublicGrammarReferenceLocation(pathname, new URLSearchParams(search))) return false;
  return getStoredOfflinePrefetchEnabled();
}

export function createWebPrefetchController(): PrefetchController {
  const network = createWebNetworkPort();
  const battery = createWebBatteryPort();
  const idle = createWebIdlePort();
  const cache = createWebCachePort();
  const guard = createCapGuard();

  const events = {
    addEventListener(type: string, cb: () => void, opts?: unknown): void {
      const target = type === 'visibilitychange' ? document : window;
      target.addEventListener(type, cb as EventListener, opts as AddEventListenerOptions);
    },
    removeEventListener(type: string, cb: () => void, opts?: unknown): void {
      const target = type === 'visibilitychange' ? document : window;
      target.removeEventListener(
        type,
        cb as EventListener,
        opts as AddEventListenerOptions,
      );
    },
  };

  let debug = false;
  try {
    debug = window.localStorage.getItem('polku-offline-debug') === '1';
  } catch {
    debug = false;
  }

  const statsStore = {
    async read(): Promise<PrefetchStats | undefined> {
      const db = await offlineDb();
      const row = (await db.get('ledger', 'stats')) as StatsLedgerRow | undefined;
      return row?.stats;
    },
    async write(stats: PrefetchStats): Promise<void> {
      const row: StatsLedgerRow = {
        key: 'stats',
        layer: 'meta',
        lang: '',
        refs: [],
        bytes: 0,
        lastUsed: Date.now(),
        stats,
      };
      await recordFile(row);
    },
  };

  let sentenceBridgePromise: Promise<SentenceBridgeLike> | null = null;
  const getSentenceBridge = (): Promise<SentenceBridgeLike> => {
    if (sentenceBridgePromise === null) {
      sentenceBridgePromise = import('../sentenceBridge').then(
        (module) => module.createSentenceBridge() as SentenceBridgeLike,
      );
    }
    return sentenceBridgePromise;
  };

  const stores: PrefetchStores = {
    async content(item, signal) {
      try {
        const res = await fetch(item.key, {
          credentials: 'same-origin',
          signal,
        });

        if (!res.ok || res.redirected) {
          return { stored: false, bytes: 0, reason: 'http' };
        }

        const bytes = await measureResponse(res.clone());
        const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;

        if (sw?.controller !== null && sw?.controller !== undefined) {
          // The fetch went through the worker's content route. That route
          // stores the response and writes the ledger; the page cannot see
          // that store's result, so this is the best visible outcome.
          return { stored: true, bytes };
        }

        const admission = await guard.admitWrite('content', bytes);
        if (!admission.ok) return { stored: false, bytes: 0, reason: 'cap' };

        if (signal.aborted) {
          return { stored: false, bytes: 0, reason: 'aborted' };
        }

        const keyUrl = new URL(item.key, window.location.href);
        keyUrl.search = '';

        await cache.put(contentCacheName(item.lang), keyUrl.href, res.clone());
        await guard.noteWritten('content', keyUrl.href, bytes, [], {
          lang: item.lang,
        });

        return { stored: true, bytes };
      } catch (error) {
        if (signal.aborted || isAbortError(error)) {
          return { stored: false, bytes: 0, reason: 'aborted' };
        }
        return { stored: false, bytes: 0, reason: 'network' };
      }
    },

    async document(item, signal) {
      const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
      if (sw === null) return { stored: false, bytes: 0, reason: 'no-worker' };

      const target = await findRootActive(
        sw as unknown as Parameters<typeof findRootActive>[0],
        location.origin,
      );
      if (target === undefined) {
        return { stored: false, bytes: 0, reason: 'no-worker' };
      }

      const url = new URL(item.key, location.origin);
      const primeUrl = url.pathname + url.search;

      return new Promise<PrefetchStoreResult>((resolve) => {
        let settled = false;
        let timer: number | null = null;

        const cleanup = (): void => {
          if (timer !== null) {
            window.clearTimeout(timer);
            timer = null;
          }
          sw.removeEventListener('message', onMessage);
          signal.removeEventListener('abort', onAbort);
        };

        const finish = (result: PrefetchStoreResult): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(result);
        };

        const onMessage = (event: MessageEvent): void => {
          const data: unknown = event.data;
          if (typeof data !== 'object' || data === null) return;

          const message = data as {
            type?: string;
            url?: string;
            ok?: boolean;
            reason?: 'auth' | 'cap' | 'network';
          };

          if (message.type !== 'polku-prime' || message.url !== primeUrl) {
            return;
          }

          if (message.ok === true) {
            // The reply carries no size; use the plan estimate.
            finish({ stored: true, bytes: item.estBytes });
          } else {
            finish({
              stored: false,
              bytes: 0,
              reason: message.reason ?? 'network',
            });
          }
        };

        const onAbort = (): void => {
          finish({ stored: false, bytes: 0, reason: 'aborted' });
        };

        if (signal.aborted) {
          onAbort();
          return;
        }

        sw.addEventListener('message', onMessage);
        signal.addEventListener('abort', onAbort, { once: true });

        timer = window.setTimeout(() => {
          finish({ stored: false, bytes: 0, reason: 'timeout' });
        }, PRIME_REPLY_TIMEOUT_MS);

        try {
          target.postMessage({
            type: 'polku-prime',
            url: primeUrl,
            resources: [],
          });
        } catch {
          finish({ stored: false, bytes: 0, reason: 'network' });
        }
      });
    },

    async warm(item, signal) {
      const match = /^card:([^:]+):(.+)$/.exec(item.key);
      if (match === null) return { stored: false, bytes: 0 };

      const lang = match[1]!;
      const id = match[2]!;

      try {
        const bridgeOrAborted = await raceWithAbort(getSentenceBridge(), signal);
        if (bridgeOrAborted === ABORTED) {
          return { stored: false, bytes: 0, reason: 'aborted' };
        }
        if (signal.aborted) {
          return { stored: false, bytes: 0, reason: 'aborted' };
        }

        const raced = await raceWithAbort(
          bridgeOrAborted.warmCards(lang, [id]),
          signal,
        );

        if (raced === ABORTED) {
          return { stored: false, bytes: 0, reason: 'aborted' };
        }

        if (raced.stored > 0) {
          return { stored: true, bytes: raced.bytes };
        }

        return { stored: false, bytes: 0, reason: 'cap' };
      } catch {
        return { stored: false, bytes: 0, reason: 'network' };
      }
    },

    // Audio stays absent: a planned clip is keyed by URL, while the audio
    // store's clip needs a pointer and an AudioEntry from a lesson manifest.
    // The planner does not include audio.
  };

  return createPrefetchController({
    network,
    battery,
    idle,
    visible: () => document.visibilityState === 'visible',
    events,
    now: () => Date.now(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    settings: () => ({
      prefetchEnabled: webPrefetchEnabled(window.location),
      allowMobileData: getStoredOfflineAllowMobileData(),
    }),
    language: () => getStoredLanguage(),
    collect: (lang) => collectPlanInput(lang),
    guard,
    stores,
    stats: statsStore,
    log: (line) => console.info(line),
    debug,
    initialPathname: window.location.pathname,
  });
}
