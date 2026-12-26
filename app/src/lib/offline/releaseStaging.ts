import type { ComponentRecord, FileComponent } from './offlineDb';
import { offlineDb } from './offlineDb';
import type { IdlePort } from './ports';
import type { ReleaseDownloadApi } from './releaseDownloads';
import { intent, putRecord } from './componentRecords';
import {
  abandonStaging,
  beginStaging,
  getReleaseFiles,
  pinKey,
  promoteRelease,
  type Fetcher,
} from './releaseStore';

export interface StagingRunner {
  start(): void;
  wake(): void;
  stop(): void;
  settled(): Promise<void>;
}

type TickMode = 'normal' | 'promotion';

interface PendingIdle {
  handle?: number;
  mode: TickMode;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function audioRelease(summary: unknown): string | undefined {
  if (summary === null || typeof summary !== 'object') return undefined;
  const components = (summary as { components?: unknown }).components;
  if (components === null || typeof components !== 'object') return undefined;
  const audio = (components as Record<string, unknown>).audio;
  if (audio === null || typeof audio !== 'object') return undefined;
  return nonEmpty((audio as Record<string, unknown>).audioRelease);
}

export function createStagingRunner(deps: {
  engine: Pick<ReleaseDownloadApi, 'start' | 'record' | 'subscribe'>;
  idle: IdlePort;
  fetcher: (lang: string) => Fetcher;
  nostage: () => boolean;
  networkAllowed: () => boolean | Promise<boolean>;
  now?: () => number;
  companion?: ReturnType<typeof import('./alphaGuided').companion>;
  promote?: (lang: string, target: string) => Promise<void>;
}): StagingRunner {
  const now = deps.now ?? Date.now;
  const promote = deps.promote ?? promoteRelease;

  const attempted = new Set<string>();
  const pending = new Map<string, PendingIdle>();
  const running = new Set<string>();
  const rerun = new Map<string, TickMode>();
  const settledWaiters: (() => void)[] = [];

  let started = false;
  let stopped = false;
  const cancellation = new AbortController();
  let unsubscribe: (() => void) | undefined;
  let discoveries = 0;

  function attemptKey(lang: string, release: string, component: FileComponent): string {
    return `${lang}|${release}|${component}`;
  }

  function checkSettled(): void {
    if (running.size === 0 && pending.size === 0 && discoveries === 0) {
      const waiters = settledWaiters.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  async function intentLanguages(): Promise<string[]> {
    const db = await offlineDb();
    const keys = await db.getAllKeys('pins');
    const langs = new Set<string>();
    for (const key of keys) {
      if (typeof key !== 'string') continue;
      if (!key.startsWith('course:') || !key.endsWith(':intent')) continue;
      const lang = key.slice('course:'.length, -':intent'.length);
      if (lang.length > 0) langs.add(lang);
    }
    return [...langs];
  }

  function schedule(lang: string, mode: TickMode): void {
    if (stopped) return;

    if (running.has(lang)) {
      const existing = rerun.get(lang);
      if (existing !== 'normal') rerun.set(lang, mode);
      return;
    }

    const existingPending = pending.get(lang);
    if (existingPending) {
      if (mode === 'normal') existingPending.mode = 'normal';
      return;
    }

    const token: PendingIdle = { mode };
    pending.set(lang, token);
    token.handle = deps.idle.request(() => {
      const current = pending.get(lang);
      if (current !== token) return;
      pending.delete(lang);
      if (stopped) {
        checkSettled();
        return;
      }
      startTick(lang, token.mode);
    }, { timeoutMs: 5000 });
  }

  function scheduleAll(mode: TickMode): void {
    discoveries += 1;
    void intentLanguages()
      .then((langs) => {
        if (stopped) return;
        for (const lang of langs) schedule(lang, mode);
      })
      .catch(() => undefined)
      .finally(() => {
        discoveries -= 1;
        checkSettled();
      });
  }

  function startTick(lang: string, mode: TickMode): void {
    if (stopped) {
      checkSettled();
      return;
    }

    if (running.has(lang)) {
      const existing = rerun.get(lang);
      if (existing !== 'normal') rerun.set(lang, mode);
      return;
    }

    running.add(lang);
    void (async () => {
      try {
        await runTick(lang, mode);
      } catch {
        // A tick never throws out to the idle callback.
      } finally {
        running.delete(lang);
        const next = rerun.get(lang);
        rerun.delete(lang);
        if (next !== undefined && !stopped) schedule(lang, next);
        checkSettled();
      }
    })();
  }

  async function runTick(lang: string, mode: TickMode): Promise<void> {
    if (stopped || deps.nostage()) return;

    const db = await offlineDb();
    if (stopped || deps.nostage()) return;
    const [discoveredValue, retainedValue, stagingValue, components] = await Promise.all([
      db.get('pins', pinKey(lang, 'discovered')),
      db.get('pins', pinKey(lang, 'retained')),
      db.get('pins', pinKey(lang, 'staging')),
      intent(lang),
    ]);
    if (stopped || deps.nostage()) return;

    const discovered = nonEmpty(discoveredValue);
    const retained = nonEmpty(retainedValue);
    const staging = nonEmpty(stagingValue);

    if (components.length === 0) return;
    if (discovered === undefined) return;
    if (discovered === retained) return;

    for (const component of components) {
      if (stopped || deps.nostage()) return;
      const record = await deps.engine.record({ lang, release: discovered, component });
      if (stopped || deps.nostage()) return;
      if (record?.state === 'unavailable') return;
    }

    if (mode === 'promotion') {
      if (staging !== discovered) return;
    } else {
      if (staging !== discovered) {
        const allowed = await deps.networkAllowed();
        if (stopped || deps.nostage()) return;
        if (!allowed) return;

        if (staging !== undefined) {
          await abandonStaging(lang, now());
          if (stopped || deps.nostage()) return;
        }
      }

      try {
        await beginStaging(lang, discovered, deps.fetcher(lang));
      } catch {
        return;
      }
      if (stopped || deps.nostage()) return;

      for (const component of components) {
        if (stopped || deps.nostage()) return;

        const currentRecord = await deps.engine.record({
          lang,
          release: discovered,
          component,
        });
        if (stopped || deps.nostage()) return;
        if (currentRecord?.state === 'unavailable') return;
        if (currentRecord?.state === 'done') continue;
        if (currentRecord?.state === 'paused') continue;

        const key = attemptKey(lang, discovered, component);
        if (attempted.has(key)) continue;
        attempted.add(key);

        if (component === 'audio' && retained !== undefined) {
          const retainedAudio = await deps.engine.record({
            lang,
            release: retained,
            component: 'audio',
          });
          if (stopped || deps.nostage()) return;

          if (retainedAudio?.state === 'done') {
            const targetSummary = await getReleaseFiles(lang, discovered, 'summary');
            if (stopped || deps.nostage()) return;
            const retainedSummary = await getReleaseFiles(lang, retained, 'summary');
            if (stopped || deps.nostage()) return;

            const targetAudioRelease = audioRelease(targetSummary);
            const retainedAudioRelease = audioRelease(retainedSummary);
            if (
              targetAudioRelease !== undefined &&
              retainedAudioRelease !== undefined &&
              targetAudioRelease === retainedAudioRelease
            ) {
              if (stopped || deps.nostage()) return;
              await putRecord({
                lang,
                key: discovered,
                component: 'audio',
                purpose: 'staging',
                state: 'done',
                filesDone: retainedAudio.filesDone,
                filesTotal: retainedAudio.filesTotal,
                updatedAt: now(),
              });
              if (stopped || deps.nostage()) return;
              continue;
            }
          }
        }

        if (stopped || deps.nostage()) return;
        try {
          await deps.engine.start(
            { lang, release: discovered, component },
            'staging',
          );
        } catch {
          // A rejection stops this component only.
        }
        if (stopped || deps.nostage()) return;
      }
    }

    if (stopped || deps.nostage()) return;

    let allDone = true;
    for (const component of components) {
      if (stopped || deps.nostage()) return;
      const record: ComponentRecord | undefined = await deps.engine.record({
        lang,
        release: discovered,
        component,
      });
      if (stopped || deps.nostage()) return;
      if (record?.state !== 'done') {
        allDone = false;
        break;
      }
    }

    if (!allDone) return;
    if (stopped || deps.nostage()) return;
    try {
      if (deps.companion && components.includes('lessons')) {
        if (!await deps.networkAllowed() || stopped || deps.nostage()) return;
        await deps.companion.install(lang, discovered, cancellation.signal);
        if (stopped || deps.nostage() || !await deps.companion.ready(lang, discovered)) return;
      }
      await promote(lang, discovered);
    } catch {
      // Promotion refusal and other promotion errors are swallowed.
    }
  }

  return {
    start(): void {
      if (started || stopped) return;
      if (deps.nostage()) return;

      started = true;
      unsubscribe = deps.engine.subscribe(() => {
        if (stopped) return;
        scheduleAll('promotion');
      });
      scheduleAll('normal');
    },

    wake(): void {
      attempted.clear();
      if (stopped) return;
      scheduleAll('normal');
    },

    stop(): void {
      if (!stopped) {
        stopped = true;
        cancellation.abort();
        for (const token of pending.values()) {
          if (token.handle !== undefined) deps.idle.cancel(token.handle);
        }
        pending.clear();
        if (unsubscribe !== undefined) {
          unsubscribe();
          unsubscribe = undefined;
        }
      }
      checkSettled();
    },

    settled(): Promise<void> {
      if (running.size === 0 && pending.size === 0 && discoveries === 0) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        settledWaiters.push(resolve);
      });
    },
  };
}
