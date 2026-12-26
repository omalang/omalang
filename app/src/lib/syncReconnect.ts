import { isInstalled, refresh, subscribe } from "./installedConnection";
import { readPath, watchPath } from "./installedNetwork";
import {
  bindingStamp, mobileRoute, needRecovery, recoveryPending, recoveryScheduled, retryService, servicePaused,
} from "./syncInstalled";
import { loadUnsynced } from "@/lib/events";
import {
  consumeInstalledDeadline, fullSync, getSyncState, installedRefused, pullWhileOpen,
  retireInstalledSync, subscribeSyncStatus, type SyncState,
} from "@/lib/sync";
import { shouldShowAppShell } from "@/lib/shellRoutes";
import { createSyncTrigger } from "@/lib/syncTrigger";
import { getActiveAccountId } from "@/lib/localNamespace";
import { createWebNetworkPort } from "@/lib/offline/webAdapters";
import { NETWORK_RESTORED_MESSAGE } from "@/offline-sw/networkRestored";

/** Waits before each fetch of an app left open in front; the last repeats. */
export const OPEN_PULL_MS = [20_000, 60_000, 300_000];

/**
 * The reconnect triggers routed through createSyncTrigger: the tab becoming
 * visible, the network coming back online, and the service worker reporting a
 * recovered request. subscribeSyncStatus replays the current state, so a sync
 * that failed before this loaded still gets its retry. A trigger that came
 * before this loaded is gone, so anything still waiting to sync is sent now.
 * An expired pause deadline triggers at most one resume sync per account.
 */
export function startSyncReconnect(): () => void {
  const installed = isInstalled();
  const mobile = mobileRoute();
  const shell = window;
  const page = document;
  let stopped = false;
  const stamp = () => !stopped && shell === window && page === document && page === window.document
    ? bindingStamp() : null;
  const visible = () => document.visibilityState === "visible";
  const terminal = () => installedRefused() || !!getSyncState().updateRequired;
  const missedReconnection = installed && !!stamp() && (getSyncState().status === "off" ||
    (getSyncState().installedRetryable === false && !installedRefused()));
  if (installed) retireInstalledSync();
  const wake = async () => {
    const owner = stamp();
    if (!owner || terminal() || servicePaused()) return;
    if (!visible() || (mobile && await readPath() === "down")) {
      if (stamp() === owner) needRecovery();
      return;
    }
    if (owner !== stamp() || terminal() || servicePaused()) return;
    if (!visible()) return needRecovery();
    recoveryScheduled();
    await fullSync();
  };
  const trigger = createSyncTrigger({
    sync: installed ? wake : fullSync,
    bindingStamp: installed ? stamp : undefined,
    onRetryDue: installed ? retryService : undefined,
    namespace: getActiveAccountId,
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    random: Math.random,
  });

  // One pause resume timer. `armed` is set only while a timer is armed;
  // `lastFired` is the target whose timer already ran. An expired target that
  // already fired is never re-armed at 0 ms; recovering after that (for
  // example offline) is the trigger's job.
  const MAX_RESUME_DELAY_MS = 2_147_483_647; // setTimeout's 32-bit cap; above it browsers fire at once
  type PauseTarget = { owner: string; clock: "elapsed" | "wall"; deadline: number };
  const sameTarget = (a: PauseTarget | null, b: PauseTarget | null): boolean =>
    a === b ||
    (a !== null && b !== null && a.owner === b.owner && a.clock === b.clock && a.deadline === b.deadline);

  let resumeTimer: number | undefined;
  let armed: PauseTarget | null = null;
  let lastFired: PauseTarget | null = null;

  let openTimer: number | undefined;
  let openStep = 0;
  let openPulling = false;
  let openOwner = "";
  let openBinding: string | null = null;
  const stopOpenPull = () => {
    window.clearTimeout(openTimer);
    openTimer = undefined;
  };
  const armOpenPull = (spentMs = 0) => {
    openOwner = getActiveAccountId();
    if (installed) openBinding = stamp();
    const wait = OPEN_PULL_MS[openStep];
    openTimer = window.setTimeout(() => void openTick(), wait - Math.min(Math.max(spentMs, 0), wait));
  };
  // The opening sync may have ended before this loaded: count from its end.
  let replayed = false;
  const openStatus = (s: SyncState) => {
    const first = !replayed;
    replayed = true;
    if (s.status !== "idle" || s.backend !== "account" || s.lastSyncAt === null) {
      stopOpenPull();
      openStep = 0;
    } else if (openTimer === undefined && !openPulling) {
      armOpenPull(first ? Date.now() - Date.parse(s.lastSyncAt) : 0);
    }
  };
  async function openTick() {
    openTimer = undefined;
    if (document.visibilityState !== "visible" || getActiveAccountId() !== openOwner) return;
    const route = () => shouldShowAppShell(window.location?.pathname ?? "/");
    if (installed && (!openBinding || openBinding !== stamp())) return;
    const tickBinding = openBinding;
    const down = mobile ? await readPath() === "down" : navigator.onLine === false;
    if (installed && (tickBinding !== stamp() || !visible() || stopped || openTimer !== undefined)) return;
    if (down || !route()) {
      return armOpenPull();
    }
    openPulling = true;
    openStep = Math.min(openStep + 1, OPEN_PULL_MS.length - 1);
    try {
      await pullWhileOpen();
    } catch {
      // The next step asks again.
    } finally {
      openPulling = false;
    }
    if (!stopped && (!installed || tickBinding === stamp())) openStatus(getSyncState());
  }

  const unsubscribeTrigger = subscribeSyncStatus((s) => {
    trigger.status(installed && terminal() ? "terminal" : s.status);
    openStatus(s);
    const owner = installed ? stamp() : getActiveAccountId();
    const target: PauseTarget | null = !owner || (installed && terminal()) ? null :
      typeof s.pauseDeadline === "number" && Number.isFinite(s.pauseDeadline)
        ? { owner, clock: "elapsed", deadline: s.pauseDeadline }
        : typeof s.pausedUntil === "number" && Number.isFinite(s.pausedUntil)
          ? { owner, clock: "wall", deadline: s.pausedUntil }
          : null;
    if (sameTarget(target, armed)) return;
    window.clearTimeout(resumeTimer);
    resumeTimer = undefined;
    armed = null;
    if (!target) return;
    const now = target.clock === "elapsed" ? performance.now() : Date.now();
    const delay = Math.min(Math.ceil(Math.max(0, target.deadline - now)), MAX_RESUME_DELAY_MS);
    if (delay === 0 && sameTarget(target, lastFired)) return;
    armed = target;
    resumeTimer = window.setTimeout(() => {
      resumeTimer = undefined;
      armed = null;
      lastFired = target;
      if (installed) {
        if (stamp() === target.owner) {
          consumeInstalledDeadline();
          if (stamp() === target.owner) void wake();
        }
      } else if (getActiveAccountId() === target.owner) void fullSync();
    }, delay);
  });
  const fire = () => {
    if (installed) {
      if (!stamp() || terminal() || servicePaused()) return;
      if (!visible()) return needRecovery();
      recoveryScheduled();
    }
    trigger.fire();
  };
  let path: Awaited<ReturnType<typeof readPath>> | undefined;
  let sampleNumber = 0;
  async function sample(returning = false) {
    const owner = stamp();
    if (!owner) return;
    const ticket = ++sampleNumber;
    const next = await readPath();
    if (ticket !== sampleNumber || owner !== stamp()) return;
    const previous = path;
    path = next;
    if (next === "down") needRecovery();
    if ((returning && next !== "down") || (next === "down" && previous !== "down")) {
      await refresh().catch(() => undefined);
      if (ticket !== sampleNumber || owner !== stamp()) return;
    }
    if (next === "down") return;
    if (returning || previous === "down" ||
        ((previous === undefined || (previous === "unknown" && next === "up")) && recoveryPending())) fire();
  }
  let binding = installed ? stamp() : null;
  const unsubscribeOwner = installed ? subscribe(() => {
    const next = stamp();
    if (binding === next) return;
    const reopening = !binding || getSyncState().installedRetryable === false;
    binding = next;
    retireInstalledSync();
    trigger.status("off");
    stopOpenPull();
    window.clearTimeout(resumeTimer);
    armed = null;
    path = undefined;
    if (mobile && next) void sample();
    if (next && reopening) fire();
  }) : undefined;
  // Subscribe before sampling so recovery during the lazy import isn't lost.
  const unsubscribeNetwork = mobile ? watchPath(() => void sample()) : createWebNetworkPort().subscribe((online) => {
    if (online) fire();
  });
  if (mobile) void sample();
  if (missedReconnection) fire();

  function onWorkerMessage(event: MessageEvent) {
    const data = event.data as { type?: unknown } | null;
    if (data?.type === NETWORK_RESTORED_MESSAGE) fire();
  }
  if (!mobile && navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener("message", onWorkerMessage);
  }

  function onVisibilityChange() {
    if (document.visibilityState !== "visible") return;
    if (mobile) void sample(true);
    else fire();
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onVisibilityChange);
  window.addEventListener("omalang:native-resume", onVisibilityChange);

  const initial = installed ? stamp() : null;
  if (!installed || initial) void loadUnsynced()
    .then((pending) => {
      if (installed && (initial !== stamp() || path === "down" ||
          ["syncing", "offline", "error", "paused"].includes(getSyncState().status))) return;
      if (pending.length > 0) fire();
    })
    .catch(() => undefined);

  return () => {
    stopped = true;
    unsubscribeTrigger();
    stopOpenPull();
    window.clearTimeout(resumeTimer);
    resumeTimer = undefined;
    armed = null;
    unsubscribeOwner?.();
    unsubscribeNetwork();
    if (!mobile && navigator.serviceWorker) {
      navigator.serviceWorker.removeEventListener("message", onWorkerMessage);
    }
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("focus", onVisibilityChange);
    window.removeEventListener("omalang:native-resume", onVisibilityChange);
    trigger.stop();
  };
}
