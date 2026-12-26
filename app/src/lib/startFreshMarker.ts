export const START_FRESH_MARKER_KEY = "polku-start-fresh-v1";
export type MarkerStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** window.localStorage, or null where the browser refuses it (the getter itself can throw). */
export function markerStorage(): MarkerStorage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}
/** A confirmed Start fresh that has not finished. False when storage cannot be read. */
export function startFreshPending(storage: Pick<Storage, "getItem"> | null): boolean {
  if (!storage) return false;
  try { return storage.getItem(START_FRESH_MARKER_KEY) !== null; } catch { return false; }
}
/** The database names recorded when it began; [] when unreadable or corrupt. */
export function startFreshMarkerNames(storage: Pick<Storage, "getItem"> | null): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(START_FRESH_MARKER_KEY) ?? "null");
    const names = (parsed as { names?: unknown } | null)?.names;
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : [];
  } catch { return []; }
}
/** True once setItem returned: from then on the reset is committed. False only
 *  when setItem threw, and then nothing was written. No read-back: a later
 *  read failure must not turn a written marker into a "did not begin". */
export function writeStartFreshMarker(storage: MarkerStorage | null, names: readonly string[], now: Date = new Date()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(START_FRESH_MARKER_KEY, JSON.stringify({ v: 1, startedAt: now.toISOString(), names }));
    return true;
  } catch { return false; }
}
export function clearStartFreshMarker(storage: MarkerStorage | null): void {
  if (!storage) return;
  try { storage.removeItem(START_FRESH_MARKER_KEY); } catch { /* finished; storage blocked */ }
}
