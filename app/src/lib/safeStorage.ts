/**
 * localStorage that never throws.
 *
 * A browser can refuse site storage: reaching window.localStorage throws a
 * SecurityError when site data is blocked, and getItem/setItem/removeItem can
 * each throw (blocked, or QuotaExceededError when full). Reads and writes that
 * go through localStore keep the app running:
 * - a read that fails returns null, so the caller's default applies;
 * - a write that fails, or that cannot be read back, is kept in memory for
 *  this page's lifetime, and later reads of that key in this page return it;
 * - on the server (no window) reads return null and writes do nothing.
 * Nothing is logged: a refused store is a supported state, not an error.
 */

export interface SafeStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type NativeStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What this page could not store: key -> value, or null for a removal. */
const memory = new Map<string, string | null>();
let fallbackActive = false;
const fallbackListeners = new Set<() => void>();

function markFallback(): void {
  if (fallbackActive) return;
  fallbackActive = true;
  // Never synchronously: a read during one component's render must not set
  // state in another.
  queueMicrotask(() => {
    for (const listener of fallbackListeners) {
      try {
        listener();
      } catch {
        // A listener never breaks storage.
      }
    }
  });
}

/** The real localStorage, or null when reaching it fails. Resolved on every
 *  call (never cached), so a stubbed or replaced window is always honoured. */
function nativeStore(): NativeStore | null {
  try {
    const native = window.localStorage;
    if (native) return native;
  } catch {
    // SecurityError: site data is blocked.
  }
  markFallback();
  return null;
}

/** Keep a value (or a removal, as null) in memory for this page. */
function remember(key: string, value: string | null): void {
  markFallback();
  memory.set(key, value);
}

/** After a native write or removal succeeded: if reading the key back throws
 *  (reads refused while writes work), keep the value in memory so this page
 *  still reads it. Otherwise native storage holds it. */
function settle(native: NativeStore, key: string, value: string | null): void {
  try {
    native.getItem(key);
  } catch {
    remember(key, value);
    return;
  }
  memory.delete(key);
}

const store: SafeStore = {
  getItem(key: string): string | null {
    if (typeof window === "undefined") return null;
    if (memory.has(key)) return memory.get(key) ?? null;
    const native = nativeStore();
    if (!native) return null;
    try {
      return native.getItem(key);
    } catch {
      markFallback();
      return null;
    }
  },
  setItem(key: string, value: string): void {
    if (typeof window === "undefined") return;
    const native = nativeStore();
    if (!native) {
      remember(key, value);
      return;
    }
    try {
      native.setItem(key, value);
    } catch {
      // Blocked or full: kept in memory for this page.
      remember(key, value);
      return;
    }
    settle(native, key, value);
  },
  removeItem(key: string): void {
    if (typeof window === "undefined") return;
    const native = nativeStore();
    if (!native) {
      remember(key, null);
      return;
    }
    try {
      native.removeItem(key);
    } catch {
      // Blocked: the removal is kept in memory for this page.
      remember(key, null);
      return;
    }
    settle(native, key, null);
  },
};

/** The app's localStorage. Its methods never throw and do not use `this`. */
export function localStore(): SafeStore {
  return store;
}

/** True once any read or write in this page fell back to memory. */
export function storageFallbackActive(): boolean {
  return fallbackActive;
}

/** Called once (in a microtask) when the fallback first becomes active. */
export function subscribeStorageFallback(listener: () => void): () => void {
  fallbackListeners.add(listener);
  return () => {
    fallbackListeners.delete(listener);
  };
}

/** Tests only: forget memory, the flag and listeners. */
export function resetSafeStorageForTests(): void {
  memory.clear();
  fallbackActive = false;
  fallbackListeners.clear();
}
