import { useSyncExternalStore } from "react";

export function subscribeOnline(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

export function onlineSnapshot(): boolean { return globalThis.navigator?.onLine !== false; }
export function useOnline(): boolean { return useSyncExternalStore(subscribeOnline, onlineSnapshot, () => true); }
