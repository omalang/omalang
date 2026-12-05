export type OfflineMissReason = "not-cached" | "release-mismatch";

let early: OfflineMissReason | null = null;
let stop: (() => void) | null = null;

/** Holds a miss the worker reports before the offline chip has loaded. */
export function listenEarlyMiss(): () => void {
  const sw = globalThis.navigator?.serviceWorker;
  if (!sw) return () => undefined;
  const onMessage = (event: MessageEvent) => {
    const { type, reason } = event.data ?? {};
    if (type === "polku-offline-miss" && (reason === "not-cached" || reason === "release-mismatch")) {
      early = reason;
    }
  };
  sw.addEventListener("message", onMessage);
  stop = () => {
    sw.removeEventListener("message", onMessage);
    stop = null;
  };
  return () => stop?.();
}

/** The chip takes over here: it listens for itself from now on, so nothing more is held. */
export function takeEarlyMiss(): OfflineMissReason | null {
  stop?.();
  const reason = early;
  early = null;
  return reason;
}
