import type { UpdaterPort } from './ports';

export const LEGACY_SW_PATH = '/sentence-shell-sw.js';
export const LEGACY_SCOPE_PATH = '/cloze';
export const ROOT_SW_SUFFIX = '/app-shell-sw.js';
export const PREPARED_POLL_MS = 2000;
export const PREPARED_WAIT_MS = 120000;

interface WorkerLike {
  scriptURL: string;
  postMessage(message: unknown): void;
}

interface RegistrationLike {
  scope: string;
  active?: WorkerLike | null;
  waiting?: WorkerLike | null;
  installing?: WorkerLike | null;
  unregister(): Promise<boolean>;
}

interface ServiceWorkerContainerLike {
  getRegistrations(): Promise<readonly RegistrationLike[]>;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
}

export type MigrationOutcome = 'none' | 'not-prepared' | 'migrated' | 'failed';

export function createLegacyMigration(deps: {
  sw?: ServiceWorkerContainerLike;
  origin: string;
  status: UpdaterPort['status'];
  now(): number;
  delay(ms: number): Promise<void>;
  log(message: string): void;
  debug: boolean;
}): { run(): Promise<MigrationOutcome>; start(): () => void } {
  let inFlight: Promise<MigrationOutcome> | undefined;

  const debugLog = (prefix: string) => {
    if (!deps.debug) return;
    try {
      deps.log(prefix + deps.now());
    } catch {
      // Logging must never affect migration.
    }
  };

  const hasLegacyWorker = (registration: RegistrationLike): boolean => {
    return [registration.active, registration.waiting, registration.installing]
      .some((worker) => worker?.scriptURL === deps.origin + LEGACY_SW_PATH);
  };

  type DeadlineResult<T> =
    | { status: 'value'; value: T }
    | { status: 'error'; error: unknown }
    | { status: 'timeout' };

  const withDeadline = <T>(
    operation: () => Promise<T>,
    remaining: number,
  ): Promise<DeadlineResult<T>> => {
    return new Promise((resolve) => {
      let settled = false;

      const finish = (result: DeadlineResult<T>) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      let pending: Promise<T>;
      try {
        pending = operation();
      } catch (error) {
        finish({ status: 'error', error });
        return;
      }

      pending.then(
        (value) => finish({ status: 'value', value }),
        (error) => finish({ status: 'error', error }),
      );

      Promise.resolve().then(() => {
        if (settled) return;

        let timeout: Promise<void>;
        try {
          timeout = deps.delay(remaining);
        } catch (error) {
          finish({ status: 'error', error });
          return;
        }

        timeout.then(
          () => finish({ status: 'timeout' }),
          (error) => finish({ status: 'error', error }),
        );
      });
    });
  };

  const waitForRootPrepared = async (): Promise<WorkerLike | undefined> => {
    if (!deps.sw) return undefined;

    const sw = deps.sw;
    const started = deps.now();
    let waited = 0;

    while (true) {
      const elapsed = deps.now() - started;
      if (elapsed >= PREPARED_WAIT_MS || waited >= PREPARED_WAIT_MS) return undefined;

      const remaining = PREPARED_WAIT_MS - elapsed;
      if (remaining <= 0) return undefined;

      const registrationsResult = await withDeadline(() => sw.getRegistrations(), remaining);
      if (registrationsResult.status === 'timeout') return undefined;
      if (registrationsResult.status === 'error') throw registrationsResult.error;

      if (deps.now() - started >= PREPARED_WAIT_MS) return undefined;

      const registrations = registrationsResult.value;
      const root = registrations.find((registration) => {
        return registration.scope === deps.origin + '/';
      });
      const active = root?.active;

      if (active && active.scriptURL.endsWith(ROOT_SW_SUFFIX)) {
        const statusRemaining = PREPARED_WAIT_MS - (deps.now() - started);
        if (statusRemaining <= 0) return undefined;

        const statusResult = await withDeadline(() => deps.status(), statusRemaining);
        if (statusResult.status === 'timeout') return undefined;
        if (statusResult.status === 'error') throw statusResult.error;

        if (deps.now() - started >= PREPARED_WAIT_MS) return undefined;

        const current = statusResult.value;
        if (current?.prepared === true) return active;
      }

      const nextElapsed = deps.now() - started;
      if (nextElapsed >= PREPARED_WAIT_MS) return undefined;

      const remainingForPoll = Math.min(
        PREPARED_WAIT_MS - nextElapsed,
        PREPARED_WAIT_MS - waited,
      );
      if (remainingForPoll <= 0) return undefined;

      const delayMs = Math.min(PREPARED_POLL_MS, remainingForPoll);
      waited += delayMs;

      await deps.delay(delayMs);
    }
  };

  const execute = async (): Promise<MigrationOutcome> => {
    if (!deps.sw) return 'none';

    const registrations = await deps.sw.getRegistrations();
    const legacy = registrations.find((registration) => {
      return registration.scope === deps.origin + LEGACY_SCOPE_PATH
        && hasLegacyWorker(registration);
    });

    if (!legacy) return 'none';

    const root = await waitForRootPrepared();
    if (!root) return 'not-prepared';

    debugLog('MIGRATE prepared=');

    let unregistered: boolean;
    try {
      unregistered = await legacy.unregister();
    } catch {
      return 'failed';
    }

    if (!unregistered) return 'failed';

    debugLog('MIGRATE unregister=');

    try {
      root.postMessage({ type: 'polku-claim' });
    } catch {
      return 'failed';
    }

    return 'migrated';
  };

  const run = (): Promise<MigrationOutcome> => {
    if (inFlight) return inFlight;

    const task = execute().catch(() => 'failed' as const);
    const wrapped = task.finally(() => {
      inFlight = undefined;
    });

    inFlight = wrapped;
    return wrapped;
  };

  const start = (): (() => void) => {
    const sw = deps.sw;
    if (!sw) return () => {};

    const listener = (event: { data?: unknown }) => {
      const data = event.data as { type?: unknown } | undefined;
      if (data && data.type === 'polku-legacy-cloze-check') {
        void run();
      }
    };

    try {
      sw.addEventListener('message', listener);
    } catch {
      return () => {};
    }

    return () => {
      try {
        sw.removeEventListener('message', listener);
      } catch {
        // Removal is best-effort.
      }
    };
  };

  return { run, start };
}
