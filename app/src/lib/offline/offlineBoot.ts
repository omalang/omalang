import type { IdlePort } from "./ports";
import type { OfflineSettings } from "./offlineSettings";

export const OFFLINE_DEBUG_KEY = "polku-offline-debug";
export const OFFLINE_DEBUG_FLAGS_KEY = "polku-offline-debug-flags";
export const SHELL_SW_URL = "/app-shell-sw.js";
export const SHELL_SW_SCOPE = "/";
export const BOOT_IDLE_TIMEOUT_MS = 30000;

interface DebugFlags {
  enabled: boolean;
  flags: Set<string>;
}

interface ServiceWorkerLike {
  register(
    url: string,
    options: { scope: string; updateViaCache: "none" }
  ): Promise<unknown>;
}

interface BootOfflineDeps {
  idle: Pick<IdlePort, "request">;
  serviceWorker?: ServiceWorkerLike;
  storage: Pick<Storage, "getItem">;
  readSettings(): OfflineSettings;
  readEnabled?(): boolean;
  mirrorEnabled?(value: boolean): Promise<void>;
  syncSettings(values: OfflineSettings): Promise<void>;
  now(): number;
  log(message: string): void;
}

export function debugFlags(storage: Pick<Storage, "getItem">): DebugFlags {
  try {
    if (storage.getItem(OFFLINE_DEBUG_KEY) !== "1") {
      return { enabled: false, flags: new Set() };
    }

    const raw = storage.getItem(OFFLINE_DEBUG_FLAGS_KEY) ?? "";
    const flags = new Set(
      raw
        .split(",")
        .map((flag) => flag.trim())
        .filter((flag) => flag.length > 0)
    );

    return { enabled: true, flags };
  } catch {
    return { enabled: false, flags: new Set() };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function safeLog(
  deps: BootOfflineDeps,
  enabled: boolean,
  message: () => string
): void {
  if (!enabled) return;
  try {
    deps.log(message());
  } catch {
    // Diagnostics must never interrupt registration or settings sync.
  }
}

async function settleEnabled(
  deps: BootOfflineDeps,
  enabled: boolean,
  initial: boolean
): Promise<boolean> {
  if (deps.mirrorEnabled === undefined) return initial;

  let value = initial;
  for (let round = 0; round < 5; round += 1) {
    try {
      await deps.mirrorEnabled(value);
    } catch (error) {
      safeLog(deps, enabled, () => `offline: mirror failed ${errorMessage(error)}`);
    }

    if (deps.readEnabled === undefined) return value;

    const next = deps.readEnabled();
    if (next === value) return next;
    value = next;
  }

  try {
    await deps.mirrorEnabled(value);
  } catch (error) {
    safeLog(deps, enabled, () => `offline: mirror failed ${errorMessage(error)}`);
  }
  return value;
}

async function runBoot(deps: BootOfflineDeps): Promise<void> {
  const { enabled, flags } = debugFlags(deps.storage);

  let shouldRegister = !flags.has("noregister") && deps.serviceWorker !== undefined;
  let readValue: boolean | undefined;

  if (deps.readEnabled !== undefined) {
    readValue = deps.readEnabled();
    readValue = await settleEnabled(deps, enabled, readValue);
    if (!readValue) shouldRegister = false;
  }

  if (shouldRegister && deps.serviceWorker !== undefined) {
    try {
      const registration = await deps.serviceWorker.register(SHELL_SW_URL, {
        scope: SHELL_SW_SCOPE,
        updateViaCache: "none",
      });
      safeLog(deps, enabled, () => `offline: registered at ${deps.now()}`);

      if (deps.readEnabled !== undefined && deps.readEnabled() === false) {
        const lateValue = await settleEnabled(deps, enabled, false);
        if (lateValue === false) {
          const unregister =
            registration !== null && typeof registration === "object"
              ? (registration as { unregister?: unknown }).unregister
              : undefined;

          if (typeof unregister === "function") {
            try {
              await (unregister as () => Promise<unknown>).call(registration);
            } catch {
              // The registration may already be gone.
            }
            safeLog(deps, enabled, () => "offline: late registration removed");
          }
        }
      }
    } catch (error) {
      safeLog(deps, enabled, () => `offline: register failed ${errorMessage(error)}`);
    }
  } else {
    if (readValue === false) {
      safeLog(deps, enabled, () => "offline: register skipped (off)");
    } else {
      safeLog(deps, enabled, () => "offline: register skipped");
    }
  }

  try {
    const settings = deps.readSettings();
    await deps.syncSettings(settings);
  } catch (error) {
    safeLog(deps, enabled, () => `offline: settings sync failed ${errorMessage(error)}`);
  }
}

export function bootOffline(deps: BootOfflineDeps): Promise<void> {
  return new Promise<void>((resolve) => {
    let started = false;

    const start = () => {
      if (started) return;
      started = true;
      void runBoot(deps).then(
        () => resolve(),
        () => resolve()
      );
    };

    try {
      deps.idle.request(start, { timeoutMs: BOOT_IDLE_TIMEOUT_MS });
    } catch {
      if (!started) resolve();
    }
  });
}
