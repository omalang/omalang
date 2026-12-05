// S9: web implementations of the browser-facing offline ports.
// Each factory takes its globals as an injectable, narrowly typed argument
// (defaulting to globalThis) so tests can pass stubs.
// UpdaterPort and SentenceMirrorPort have NO web adapter here: S12/S20
// implement UpdaterPort and S27 implements SentenceMirrorPort.

import type { BatteryPort, CachePort, IdlePort, NetworkPort, QuotaPort } from "./ports";

/** Minimal event target (window or document). */
export interface ListenerTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

// ---------------------------------------------------------------- Quota

export interface StorageLike {
  estimate?(): Promise<{ usage?: number; quota?: number }>;
  persist?(): Promise<boolean>;
  persisted?(): Promise<boolean>;
}

export interface QuotaDeps {
  navigator?: { storage?: StorageLike };
}

export function createWebQuotaPort(g: QuotaDeps = globalThis): QuotaPort {
  return {
    async estimate() {
      const storage = g.navigator?.storage;
      if (!storage?.estimate) return undefined;
      try {
        const e = await storage.estimate();
        const usage = e?.usage;
        const quota = e?.quota;
        if (typeof usage !== "number" || typeof quota !== "number") return undefined;
        return { usage, quota };
      } catch {
        return undefined;
      }
    },
    async persist() {
      const storage = g.navigator?.storage;
      if (!storage?.persist) return false;
      try {
        return (await storage.persist()) === true;
      } catch {
        return false;
      }
    },
    async persisted() {
      const storage = g.navigator?.storage;
      if (!storage?.persisted) return false;
      try {
        return (await storage.persisted()) === true;
      } catch {
        return false;
      }
    },
  };
}

// -------------------------------------------------------------- Network

/** The parts of NetworkInformation we read (not in lib.dom). */
export interface ConnectionLike {
  type?: string;
  saveData?: boolean;
  effectiveType?: string;
}

export interface NetworkDeps {
  navigator?: { onLine: boolean; connection?: ConnectionLike };
  window?: ListenerTarget;
}

const SLOW_EFFECTIVE_TYPES: readonly string[] = ["slow-2g", "2g", "3g"];

export function createWebNetworkPort(g: NetworkDeps = globalThis): NetworkPort {
  const online = (): boolean => g.navigator?.onLine === true;
  return {
    online,
    saveData() {
      return g.navigator?.connection?.saveData === true;
    },
    effectiveType() {
      const t = g.navigator?.connection?.effectiveType;
      return typeof t === "string" ? t : undefined;
    },
    metered() {
      // Mirrors the worker gate (sentenceStorage.worker.js allowed()): an absent
      // connection is "unknown", not blocked.
      const c = g.navigator?.connection;
      if (!c) return undefined;
      return c.type === "cellular" || c.saveData === true || SLOW_EFFECTIVE_TYPES.includes(c.effectiveType ?? "");
    },
    subscribe(cb) {
      const win = g.window;
      if (!win) return () => {};
      const listener = () => cb(online());
      win.addEventListener("online", listener);
      win.addEventListener("offline", listener);
      return () => {
        win.removeEventListener("online", listener);
        win.removeEventListener("offline", listener);
      };
    },
  };
}

// ----------------------------------------------------------------- Idle

export interface DocumentLike extends ListenerTarget {
  readyState: string;
  visibilityState: string;
}

export interface IdleDeps {
  requestIdleCallback?(cb: () => void, opts?: { timeout?: number }): number;
  cancelIdleCallback?(h: number): void;
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  document?: DocumentLike;
  window?: ListenerTarget;
}

/** Delay after the load event before the fallback fires. */
export const IDLE_FALLBACK_DELAY_MS = 2000;

export function createWebIdlePort(g: IdleDeps = globalThis): IdlePort {
  const cancels = new Map<number, () => void>();
  let next = 1;

  return {
    request(cb, opts) {
      const h = next++;
      // A callback runs only if its handle is still pending (never after cancel).
      const fire = () => {
        if (!cancels.delete(h)) return;
        cb();
      };

      if (g.requestIdleCallback) {
        let id: number | undefined;
        cancels.set(h, () => {
          if (id !== undefined) g.cancelIdleCallback?.(id);
        });
        id =
          opts?.timeoutMs !== undefined
            ? g.requestIdleCallback(fire, { timeout: opts.timeoutMs })
            : g.requestIdleCallback(fire);
        return h;
      }

      const doc = g.document;
      const win = g.window;
      let cleanup: () => void = () => {};

      const whenVisible = () => {
        if (!doc || doc.visibilityState === "visible") {
          fire();
          return;
        }
        const onVisibility = () => {
          if (doc.visibilityState !== "visible") return;
          doc.removeEventListener("visibilitychange", onVisibility);
          cleanup = () => {};
          fire();
        };
        doc.addEventListener("visibilitychange", onVisibility);
        cleanup = () => doc.removeEventListener("visibilitychange", onVisibility);
      };

      const startTimer = () => {
        const t = g.setTimeout(() => {
          cleanup = () => {};
          whenVisible();
        }, IDLE_FALLBACK_DELAY_MS);
        cleanup = () => g.clearTimeout(t);
      };

      cancels.set(h, () => cleanup());

      if (!doc || !win || doc.readyState === "complete") {
        startTimer();
      } else {
        const onLoad = () => {
          win.removeEventListener("load", onLoad);
          startTimer();
        };
        win.addEventListener("load", onLoad);
        cleanup = () => win.removeEventListener("load", onLoad);
      }
      return h;
    },
    cancel(h) {
      const c = cancels.get(h);
      if (!c) return;
      cancels.delete(h);
      c();
    },
  };
}

// -------------------------------------------------------------- Battery

export interface BatteryDeps {
  navigator?: { getBattery?(): Promise<{ level?: number; charging?: boolean }> };
}

export function createWebBatteryPort(g: BatteryDeps = globalThis as unknown as BatteryDeps): BatteryPort {
  const read = async () => {
    const nav = g.navigator;
    if (!nav?.getBattery) return undefined;
    try {
      return await nav.getBattery();
    } catch {
      return undefined;
    }
  };
  return {
    async level() {
      const b = await read();
      return typeof b?.level === "number" ? b.level : undefined;
    },
    async charging() {
      const b = await read();
      return typeof b?.charging === "boolean" ? b.charging : undefined;
    },
  };
}

// ---------------------------------------------------------------- Cache

export interface CacheLike {
  put(request: string, response: Response): Promise<void>;
  match(request: string): Promise<Response | undefined>;
  delete(request: string): Promise<boolean>;
  keys(): Promise<ReadonlyArray<{ url: string }>>;
}

export interface CacheStorageLike {
  open(name: string): Promise<CacheLike>;
  match(request: string): Promise<Response | undefined>;
  has(name: string): Promise<boolean>;
  delete(name: string): Promise<boolean>;
  keys(): Promise<string[]>;
}

export interface CacheDeps {
  caches?: CacheStorageLike;
}

export function createWebCachePort(g: CacheDeps = globalThis): CachePort {
  return {
    async put(cache, url, res) {
      const cs = g.caches;
      if (!cs) throw new Error("CacheStorage is unavailable");
      const c = await cs.open(cache);
      await c.put(url, res);
    },
    async match(url, cache) {
      const cs = g.caches;
      if (!cs) return undefined;
      if (cache !== undefined) {
        if (!(await cs.has(cache))) return undefined;
        const c = await cs.open(cache);
        return (await c.match(url)) ?? undefined;
      }
      return (await cs.match(url)) ?? undefined;
    },
    async deleteEntry(cache, url) {
      const cs = g.caches;
      if (!cs) return false;
      if (!(await cs.has(cache))) return false;
      const c = await cs.open(cache);
      return c.delete(url);
    },
    async delete(cache) {
      const cs = g.caches;
      if (!cs) return false;
      return cs.delete(cache);
    },
    async keys(prefix) {
      const cs = g.caches;
      if (!cs) return [];
      return (await cs.keys()).filter((name) => name.startsWith(prefix));
    },
    async entries(cache) {
      const cs = g.caches;
      if (!cs) return [];
      if (!(await cs.has(cache))) return [];
      const c = await cs.open(cache);
      return (await c.keys()).map((r) => r.url);
    },
  };
}
