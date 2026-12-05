import { localStore } from "../safeStorage";

export const FROM_READING_AUTO_ADD_STORAGE_KEY =
  "polku-reader-from-reading-auto-add-v1";

export interface ReaderPreferenceStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// DEVICE preference: this controls a prompt on this browser, not learning data.
export function fromReadingAutoAddEnabled(store: ReaderPreferenceStore): boolean {
  try {
    return store.getItem(FROM_READING_AUTO_ADD_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setFromReadingAutoAddEnabled(
  store: ReaderPreferenceStore,
  enabled: boolean
): void {
  try {
    store.setItem(FROM_READING_AUTO_ADD_STORAGE_KEY, String(enabled));
  } catch {
    // A blocked preference store must not block the explicit word action.
  }
}

export function getStoredFromReadingAutoAddEnabled(): boolean {
  return typeof window !== "undefined"
    ? fromReadingAutoAddEnabled(localStore())
    : false;
}

export function setStoredFromReadingAutoAddEnabled(enabled: boolean): void {
  if (typeof window !== "undefined") {
    setFromReadingAutoAddEnabled(localStore(), enabled);
  }
}
