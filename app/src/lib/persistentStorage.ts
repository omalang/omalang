/**
 * Ask the browser to keep this origin's storage (IndexedDB event log,
 * localStorage) out of automatic eviction.
 *
 * Signed-out guests never sync, so their whole learning history lives only on
 * the device; Safari's storage-eviction rules could otherwise wipe it. Chrome
 * and Safari grant or refuse silently from engagement heuristics; Firefox may
 * show a permission prompt, which is why callers invoke this from a learner's
 * own action (starting a session), never on page load.
 *
 * Idempotent and failure-proof: it asks at most once per page life, skips the
 * request when storage is already persistent, and never throws.
 */
export type PersistResult = "persisted" | "granted" | "denied" | "unsupported";

let pending: Promise<PersistResult> | null = null;

export function requestPersistentStorage(
  storage: Pick<StorageManager, "persist" | "persisted"> | undefined = typeof navigator === "undefined"
    ? undefined
    : navigator.storage
): Promise<PersistResult> {
  if (pending) return pending;
  pending = (async (): Promise<PersistResult> => {
    if (!storage || typeof storage.persist !== "function") return "unsupported";
    try {
      if (typeof storage.persisted === "function" && (await storage.persisted())) {
        return "persisted";
      }
      return (await storage.persist()) ? "granted" : "denied";
    } catch {
      return "unsupported";
    }
  })();
  return pending;
}

/** Test hook: forget the once-per-page-life request. */
export function resetPersistentStorageRequest(): void {
  pending = null;
}
