import type { RootStatus, UpdaterPort } from './ports';
import { ROOT_POLL_MS, ROOT_WAIT_MS } from './offlinePrime';

export const UPDATE_REQUEST_KEY = 'polku-update-requested';
export const REPLY_TIMEOUT_MS = 5000;
export const PRIME_REPLY_TIMEOUT_MS = 120000;

interface MessagePortLike {
  postMessage(message: unknown): void;
  onmessage?: ((event: { data?: unknown }) => void) | null;
  close?(): void;
}

interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

interface InstallingWorkerLike extends WorkerLike {
  state?: string;
  addEventListener?(type: 'statechange', listener: () => void): void;
  removeEventListener?(type: 'statechange', listener: () => void): void;
}

interface RegistrationLike {
  scope: string;
  active?: WorkerLike | null;
  waiting?: WorkerLike | null;
  installing?: InstallingWorkerLike | null;
  addEventListener?(type: 'updatefound', listener: () => void): void;
  removeEventListener?(type: 'updatefound', listener: () => void): void;
  unregister?(): Promise<boolean>;
}

interface ServiceWorkerContainerLike {
  getRegistrations(): Promise<readonly RegistrationLike[]>;
  register(scriptUrl: string, options?: { scope: string; updateViaCache: 'none' }): Promise<RegistrationLike>;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

export interface WebUpdaterDeps {
  sw?: ServiceWorkerContainerLike;
  origin: string;
  buildId: string;
  nsHash(): string;
  debug(): string[] | undefined;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  reload(): void;
  createChannel(): { port1: MessagePortLike; port2: MessagePortLike };
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  now(): number;
  delay(ms: number): Promise<void>;
}

function healthFailure(): { ok: false; repairedShell: number; missingRefs: unknown[]; refused: unknown[] } {
  return { ok: false, repairedShell: 0, missingRefs: [], refused: [] };
}

async function findRootRegistration(deps: WebUpdaterDeps): Promise<RegistrationLike | undefined> {
  if (!deps.sw) return undefined;

  const registrations = await deps.sw.getRegistrations();
  return registrations.find((registration) => registration.scope === deps.origin + '/');
}

async function waitForRootActive(
  deps: WebUpdaterDeps,
  stopped: () => boolean,
): Promise<RegistrationLike | undefined> {
  if (!deps.sw) return undefined;

  const started = deps.now();
  const maxAttempts = Math.ceil(ROOT_WAIT_MS / ROOT_POLL_MS) + 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (stopped()) return undefined;

    const root = await findRootRegistration(deps);
    if (root?.active) return root;

    const elapsed = deps.now() - started;
    if (elapsed >= ROOT_WAIT_MS) return undefined;

    await deps.delay(Math.min(ROOT_POLL_MS, ROOT_WAIT_MS - elapsed));
    if (stopped()) return undefined;
  }

  return undefined;
}

function askWorker(
  deps: WebUpdaterDeps,
  worker: WorkerLike,
  message: unknown,
  timeoutMs: number,
): Promise<unknown | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: unknown;
    let channel: { port1: MessagePortLike; port2: MessagePortLike } | undefined;

    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        try {
          deps.clearTimer(timer);
        } catch {
          // Timer cancellation is best-effort.
        }
      }
      try {
        channel?.port1.close?.();
      } catch {
        // Closing the reply port is best-effort.
      }
      resolve(value);
    };

    try {
      channel = deps.createChannel();
      channel.port1.onmessage = (event) => finish(event.data);
      timer = deps.setTimer(() => finish(undefined), timeoutMs);
      worker.postMessage(message, [channel.port2 as unknown as Transferable]);
    } catch {
      finish(undefined);
    }
  });
}

export function createWebUpdater(deps: WebUpdaterDeps): UpdaterPort {
  let disabled = false;
  const inflight = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    inflight.add(p as Promise<unknown>);
    void p.then(
      () => {
        inflight.delete(p as Promise<unknown>);
      },
      () => {
        inflight.delete(p as Promise<unknown>);
      },
    );
    return p;
  };

  let controllerChangeListener: (() => void) | undefined;
  if (deps.sw) {
    const sw = deps.sw;
    const onControllerChange = () => {
      let requested: string | null = null;
      try {
        requested = deps.storage.getItem(UPDATE_REQUEST_KEY);
      } catch {
        requested = null;
      }
      if (requested !== '1') return;

      try {
        sw.removeEventListener('controllerchange', onControllerChange);
      } catch {
        // Removing the listener is best-effort.
      }
      try {
        deps.storage.removeItem(UPDATE_REQUEST_KEY);
      } catch {
        // The reload still needs to happen.
      }
      deps.reload();
    };

    controllerChangeListener = onControllerChange;
    try {
      sw.addEventListener('controllerchange', onControllerChange);
    } catch {
      // Controller-change support is best-effort.
    }
  }

  return {
    async registerShell(scriptUrl: string, scope: string): Promise<void> {
      if (disabled) return;
      if (!deps.sw) return;
      await track(deps.sw.register(scriptUrl, { scope, updateViaCache: 'none' }));
    },

    async status(): Promise<RootStatus | undefined> {
      if (disabled) return undefined;

      return track((async (): Promise<RootStatus | undefined> => {
        try {
          const root = await findRootRegistration(deps);
          if (disabled) return undefined;
          if (!root?.active) return undefined;

          const reply = await askWorker(
            deps,
            root.active,
            { type: 'polku-status' },
            REPLY_TIMEOUT_MS,
          );
          return reply as RootStatus | undefined;
        } catch {
          return undefined;
        }
      })());
    },

    async hello(): Promise<{ ok: boolean; repairedShell: number; missingRefs: unknown[]; refused: unknown[] }> {
      if (disabled) return healthFailure();

      return track((async () => {
        if (!deps.sw) return healthFailure();

        try {
          const root = await waitForRootActive(deps, () => disabled);
          if (disabled) return healthFailure();
          if (!root?.active) return healthFailure();

          const registrations = await deps.sw.getRegistrations();
          const legacyClozeRegistered = registrations.some(
            (registration) =>
              registration.scope === deps.origin + '/cloze'
              || registration.scope === deps.origin + '/cloze/',
          );
          const debug = deps.debug();
          const payload: Record<string, unknown> = {
            type: 'polku-hello',
            buildId: deps.buildId,
            legacyClozeRegistered,
            nsHash: deps.nsHash(),
          };
          if (debug !== undefined) payload.debug = debug;

          const reply = await askWorker(deps, root.active, payload, REPLY_TIMEOUT_MS);
          if (!reply || typeof reply !== 'object') return healthFailure();

          const result = reply as Record<string, unknown>;
          return {
            ok: result.ok === true,
            repairedShell: typeof result.repairedShell === 'number' ? result.repairedShell : 0,
            missingRefs: Array.isArray(result.missingRefs) ? result.missingRefs : [],
            refused: Array.isArray(result.refused) ? result.refused : [],
          };
        } catch {
          return healthFailure();
        }
      })());
    },

    async prime(url: string, resources: string[]): Promise<{ ok: boolean; reason?: string }> {
      if (disabled) return { ok: false, reason: 'disabled' };

      return track((async (): Promise<{ ok: boolean; reason?: string }> => {
        if (!deps.sw) return { ok: false, reason: 'no-root' };

        const sw = deps.sw;
        let root: RegistrationLike | undefined;
        try {
          root = await waitForRootActive(deps, () => disabled);
        } catch {
          return { ok: false, reason: 'no-root' };
        }
        if (disabled) return { ok: false, reason: 'disabled' };
        if (!root?.active) return { ok: false, reason: 'no-root' };

        return new Promise((resolve) => {
          let settled = false;
          let timer: unknown;

          const listener = (event: { data?: unknown }) => {
            const data = event.data;
            if (!data || typeof data !== 'object') return;

            const message = data as { type?: unknown; url?: unknown; ok?: unknown; reason?: unknown };
            if (message.type !== 'polku-prime' || message.url !== url) return;

            if (message.ok === true) {
              finish({ ok: true });
            } else {
              const reason = typeof message.reason === 'string' ? message.reason : undefined;
              finish(reason === undefined ? { ok: false } : { ok: false, reason });
            }
          };

          const cleanup = () => {
            if (timer !== undefined) {
              try {
                deps.clearTimer(timer);
              } catch {
                // Timer cancellation is best-effort.
              }
            }
            try {
              sw.removeEventListener('message', listener);
            } catch {
              // Removing the listener is best-effort.
            }
          };

          const finish = (value: { ok: boolean; reason?: string }) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(value);
          };

          try {
            sw.addEventListener('message', listener);
            timer = deps.setTimer(() => finish({ ok: false, reason: 'timeout' }), PRIME_REPLY_TIMEOUT_MS);
            root.active!.postMessage({ type: 'polku-prime', url, resources });
          } catch {
            finish({ ok: false, reason: 'no-root' });
          }
        });
      })());
    },

    onUpdateReady(cb: () => void): () => void {
      if (disabled) return () => undefined;
      if (!deps.sw) return () => undefined;

      const sw = deps.sw;
      let active = true;
      let root: RegistrationLike | undefined;
      let installing: InstallingWorkerLike | undefined;
      let stateListener: (() => void) | undefined;

      const onMessage = (event: { data?: unknown }) => {
        if (!active) return;
        const data = event.data;
        if (
          data
          && typeof data === 'object'
          && (data as { type?: unknown }).type === 'polku-asset-missing'
        ) {
          cb();
        }
      };

      const onUpdateFound = () => {
        if (!active || !root) return;

        const nextInstalling = root.installing;
        if (!nextInstalling) return;

        installing = nextInstalling;
        let fired = false;
        stateListener = () => {
          if (!active || fired) return;
          if (nextInstalling.state === 'installed' && root?.active) {
            fired = true;
            cb();
          }
        };

        try {
          nextInstalling.addEventListener?.('statechange', stateListener);
          stateListener();
        } catch {
          // The installing worker may have disappeared.
        }
      };

      sw.addEventListener('message', onMessage);

      void (async () => {
        try {
          const registrations = await sw.getRegistrations();
          if (!active) return;

          root = registrations.find((registration) => registration.scope === deps.origin + '/');
          if (!root) return;

          if (root.waiting && root.active) cb();
          root.addEventListener?.('updatefound', onUpdateFound);
          onUpdateFound();
        } catch {
          // Update notices are best-effort.
        }
      })();

      return () => {
        active = false;
        try {
          sw.removeEventListener('message', onMessage);
        } catch {
          // Removing the listener is best-effort.
        }
        try {
          root?.removeEventListener?.('updatefound', onUpdateFound);
        } catch {
          // Removing the listener is best-effort.
        }
        try {
          if (installing && stateListener) {
            installing.removeEventListener?.('statechange', stateListener);
          }
        } catch {
          // Removing the listener is best-effort.
        }
      };
    },

    applyUpdate(): void {
      if (disabled) return;

      void (async () => {
        let root: RegistrationLike | undefined;
        try {
          root = await findRootRegistration(deps);
        } catch {
          root = undefined;
        }
        if (disabled) return;

        if (root?.waiting) {
          try {
            deps.storage.setItem(UPDATE_REQUEST_KEY, '1');
          } catch {
            // The activation message still needs to be posted.
          }
          try {
            root.waiting.postMessage({ type: 'polku-activate-shell' });
          } catch {
            // The worker may have gone away.
          }
          return;
        }

        deps.reload();
      })();
    },

    async disable(): Promise<void> {
      disabled = true;
      if (controllerChangeListener) {
        try {
          deps.sw?.removeEventListener('controllerchange', controllerChangeListener);
        } catch {
          // Removing the listener is best-effort.
        }
        controllerChangeListener = undefined;
      }
      await Promise.allSettled([...inflight]);
    },

    async unregister(): Promise<void> {
      let root: RegistrationLike | undefined;
      try {
        root = await findRootRegistration(deps);
      } catch {
        root = undefined;
      }
      if (root?.unregister) {
        try {
          await root.unregister();
        } catch {
          // Unregistration is best-effort.
        }
      }
    },
  };
}
