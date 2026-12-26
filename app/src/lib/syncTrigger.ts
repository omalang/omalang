export const SYNC_TRIGGER_DEBOUNCE_MS = 2_000;
export const SYNC_BACKOFF_MS = [5_000, 30_000, 120_000, 600_000];

export interface SyncTriggerDeps {
  sync(): Promise<void> | void;
  namespace(): string;
  bindingStamp?(): string | null;
  onRetryDue?(): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  random(): number;
}

export interface SyncTrigger {
  fire(): void;
  status(status: string): void;
  stop(): void;
}

export function createSyncTrigger(deps: SyncTriggerDeps): SyncTrigger {
  let debounceTimer: unknown = null;
  let retryTimer: unknown = null;
  let stopped = false;
  let attempt = 0;
  let lastStatus: string | null = null;
  let currentNamespace = deps.namespace();
  let currentBinding = deps.bindingStamp?.();
  let retryNamespace: string | null = null;

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      deps.clearTimer(debounceTimer);
      debounceTimer = null;
    }
  };

  const clearRetry = () => {
    if (retryTimer !== null) {
      deps.clearTimer(retryTimer);
      retryTimer = null;
    }
  };

  const runSync = () => {
    try {
      const result = deps.sync();
      if (result && typeof (result as Promise<void>).then === 'function') {
        Promise.resolve(result).catch(() => {});
      }
    } catch {
      // A failed sync must never escape the trigger.
    }
  };

  const scheduleRetry = () => {
    const index = Math.min(attempt, SYNC_BACKOFF_MS.length - 1);
    const base = SYNC_BACKOFF_MS[index] ?? 600_000;
    const delay = Math.round(base * (0.8 + 0.4 * deps.random()));

    const binding = deps.bindingStamp?.();
    if (binding === null) return;
    retryNamespace = deps.namespace();
    attempt += 1;
    clearRetry();
    retryTimer = deps.setTimer(() => {
      retryTimer = null;
      if (stopped) return;
      if (deps.namespace() !== retryNamespace || binding !== deps.bindingStamp?.()) {
        attempt = 0;
        retryNamespace = null;
        return;
      }
      deps.onRetryDue?.();
      runSync();
    }, delay);
  };

  return {
    fire() {
      const binding = deps.bindingStamp?.();
      if (stopped || binding === null) return;
      clearRetry();
      retryNamespace = null;
      clearDebounce();
      debounceTimer = deps.setTimer(() => {
        debounceTimer = null;
        if (stopped || binding !== deps.bindingStamp?.()) return;
        runSync();
      }, SYNC_TRIGGER_DEBOUNCE_MS);
    },

    status(status: string) {
      if (stopped) return;

      const namespace = deps.namespace();
      const binding = deps.bindingStamp?.();
      if (namespace !== currentNamespace || binding !== currentBinding) {
        currentBinding = binding;
        if (deps.bindingStamp) clearDebounce();
        currentNamespace = namespace;
        attempt = 0;
        lastStatus = null;
        retryNamespace = null;
        clearRetry();
      }

      const previous = lastStatus;
      lastStatus = status;

      if (deps.bindingStamp && (status === 'off' || status === 'terminal' ||
          (status === 'paused' && previous === 'syncing'))) {
        attempt = 0;
        clearDebounce();
        clearRetry();
        return;
      }

      if (status === 'syncing') {
        if (deps.bindingStamp) clearDebounce();
        clearRetry();
        return;
      }

      if (status === 'needs-sign-in') {
        attempt = 0;
        retryNamespace = null;
        clearRetry();
        return;
      }

      if (status === 'error' || status === 'offline') {
        if (deps.bindingStamp) clearDebounce();
        if (previous !== 'error' && previous !== 'offline') {
          scheduleRetry();
        }
        return;
      }

      if ((status === 'idle' || status === 'off') && previous === 'syncing') {
        attempt = 0;
        clearRetry();
      }
    },

    stop() {
      stopped = true;
      clearDebounce();
      clearRetry();
    },
  };
}
