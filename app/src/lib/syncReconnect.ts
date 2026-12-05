import { loadUnsynced } from "@/lib/events";
import { fullSync, subscribeSyncStatus } from "@/lib/sync";
import { createSyncTrigger } from "@/lib/syncTrigger";
import { getActiveAccountId } from "@/lib/localNamespace";
import { createWebNetworkPort } from "@/lib/offline/webAdapters";
import { NETWORK_RESTORED_MESSAGE } from "@/offline-sw/networkRestored";

/**
 * The reconnect triggers routed through createSyncTrigger: the tab becoming
 * visible, the network coming back online, and the service worker reporting a
 * recovered request. subscribeSyncStatus replays the current state, so a sync
 * that failed before this loaded still gets its retry. A trigger that came
 * before this loaded is gone, so anything still waiting to sync is sent now.
 */
export function startSyncReconnect(): () => void {
  const trigger = createSyncTrigger({
    sync: fullSync,
    namespace: getActiveAccountId,
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    random: Math.random,
  });

  const unsubscribeTrigger = subscribeSyncStatus((s) => trigger.status(s.status));
  const unsubscribeNetwork = createWebNetworkPort().subscribe((online) => {
    if (online) trigger.fire();
  });

  function onWorkerMessage(event: MessageEvent) {
    const data = event.data as { type?: unknown } | null;
    if (data?.type === NETWORK_RESTORED_MESSAGE) trigger.fire();
  }
  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener("message", onWorkerMessage);
  }

  function onVisibilityChange() {
    if (document.visibilityState !== "visible") return;
    trigger.fire();
  }
  document.addEventListener("visibilitychange", onVisibilityChange);

  void loadUnsynced()
    .then((pending) => {
      if (pending.length > 0) trigger.fire();
    })
    .catch(() => undefined);

  return () => {
    unsubscribeTrigger();
    unsubscribeNetwork();
    if (navigator.serviceWorker) {
      navigator.serviceWorker.removeEventListener("message", onWorkerMessage);
    }
    document.removeEventListener("visibilitychange", onVisibilityChange);
    trigger.stop();
  };
}
