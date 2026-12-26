import { personalPort } from "./ownConnection";
import {
  GUIDED_POINT_EVENTS_SYNC_ENABLED,
  filterGuidedPointEventsForPush,
  getDeviceId,
  loadUnsynced,
  markSynced,
  quarantineEvents,
  releaseQuarantined,
  toWireBatch,
  loadReportHistory,
  insertManyIfMissing,
  type WireEvent,
} from "./events";
import { parseEventRejection } from "./syncValidation";
import { invalidate } from "./scheduler";
import {
  accessTokenOf,
  accountsConfigured,
  getAccountClient,
  getSession,
} from "./account";
import { syncInstance } from "./newCourseData";
import { OMALANG_SAMPLE_BUILD } from "./product";
import {
  makeAccountBackend,
  makeInstalledBackend,
  makeGitHubBackend,
  type LegacySyncBackend,
} from "./syncBackends";
import {
  getPsp1Binding,
  makePsp1SyncBackend,
  type Psp1SyncBackend,
} from "./psp1/descriptor";
import { accountChanges, accountOwnedStorageKey } from "./localNamespace";
import { shouldShowAppShell } from "./shellRoutes";
import { current, isInstalled, message } from "./installedConnection";
import {
  bindingStamp, checkInstalledPath, installedFence, installedOwner, InstalledFailure,
  recoveryScheduled, servicePaused,
} from "./syncInstalled";
import { accountPause, type InstalledSyncOptions } from "./syncSupabase";
import { markHistoryArrived } from "./historyArrival";
import { adoptHistoryLanguageIfAbsent } from "./accountLanguage";
import { classifySyncFailure, SyncBudgetPausedError } from "./syncFailure";
import { finishSettingWrites, replaySyncedSettings } from "./syncSettings";
import {
  REPORT_SYNC_PROTOCOL,
  REPORT_SYNC_PROTOCOL_HEADER,
  ReportUpdateRequiredError,
  isReportUpdateRequiredError,
} from "./reportCompatibility";

/**
 * Progress sync facade.
 *
 * Accounts mode with a live Supabase session uses the browser client under
 * RLS. Every other case keeps the GitHub v1 transport unchanged. Both
 * transports merge pulled events as an append-only union and invalidate the
 * FSRS replay cache when new reviews arrive.
 * fullSync() = pull then push, so a fresh device first catches up on other
 * devices' history before contributing its own unsynced events.
 *
 * Sync runs on mount, tab-visible, session end, and — while an app stays
 * open in front — a quiet fetch at 20 s, 1 min, then every 5 min
 * (src/lib/syncReconnect.ts), driven by src/components/SyncBoot.tsx and the
 * session-end flow.
 */

export type SyncStatus = "off" | "idle" | "syncing" | "error" | "offline" | "needs-sign-in" | "paused";
export type SyncBackend = "account" | "github" | "psp1" | "none";

export interface SyncState {
  status: SyncStatus;
  backend: SyncBackend;
  accountEmail: string | null;
  lastSyncAt: string | null; // ISO timestamp of last successful fullSync/push/pull
  lastError: string | null;
  detail: string | null;
  /**
   * Non-blocking notice. Set when push had to park an event the server
   * rejected for a per-event validation reason (see syncSupabase.ts). Sync
   * itself stays healthy — status returns to "idle" — because the alternative
   * (failing the whole batch forever) is exactly the wedge this replaced.
   */
  notice: string | null;
  /**
   * Sticky structured refusal marker for this document lifetime. Set only
   * from a typed ReportUpdateRequiredError; a real page reload clears it.
   */
  updateRequired?: "protocol" | "server" | null;
  pausedUntil?: number | null;
  pauseDeadline?: number;
  quarantineRevision?: number;
  installedRetryable?: boolean;
}

let state: SyncState = {
  status: "idle",
  backend: "github",
  accountEmail: null,
  lastSyncAt: null,
  lastError: null,
  detail: null,
  notice: null,
  updateRequired: null,
};
// Sticky once we learn the server has no sync configured: avoids re-hitting
// /api/sync on every mount/visibility flip for the rest of the session.
let knownUnconfigured = false;
// Set when a refresh is rejected; cleared when a session is selected.
let signInNeeded = false;
// Once either backend reports an incompatible report-sync version, keep the
// structured reason for this document lifetime. Entry points below must not
// touch transports or sync bookkeeping while this is set.
let updateRequiredLatch: "protocol" | "server" | null = null;
const SYNC_ETAG_KEY = "polku-sync-etag";
// ACCOUNT sync metadata. Anonymous resolves to the exact legacy key.

type Listener = (s: SyncState) => void;
const listeners = new Set<Listener>();

/**
 * A budget pause whose deadline has passed no longer holds. Same
 * clocks as syncReconnect: the elapsed-time deadline wins when present.
 * Dropping these state fields never lifts the budget itself — drain()
 * still asks budgetPause() before every push.
 */
function pauseExpired(s: SyncState): boolean {
  if (s.pauseDeadline !== undefined) return performance.now() >= s.pauseDeadline;
  return typeof s.pausedUntil === "number" && Date.now() >= s.pausedUntil;
}

function setState(patch: Partial<SyncState>): void {
  const next = { ...state, ...patch };
  // A non-paused status never carries an expired pause. A publish
  // that sets pause fields itself (publishPause, the idle and quiesce
  // clears) is taken as written.
  if (
    next.status !== "paused" &&
    !("pausedUntil" in patch) &&
    !("pauseDeadline" in patch) &&
    pauseExpired(next)
  ) {
    next.pausedUntil = null;
    next.pauseDeadline = undefined;
  }
  state = next;
  for (const l of listeners) l(state);
}

function updateRequiredPatch(reason: "protocol" | "server"): Partial<SyncState> {
  return {
    status: "error",
    lastError: new ReportUpdateRequiredError(reason).message,
    detail: null,
    updateRequired: reason,
  };
}

/** Subscribe to sync status changes. Returns an unsubscribe function. */
export function subscribeSyncStatus(listener: Listener): () => void {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

/** Current sync state snapshot (for non-reactive reads). */
export function getSyncState(): SyncState {
  return state;
}

async function parseMaybeUnconfigured(res: Response): Promise<boolean> {
  if (res.status === 501) {
    knownUnconfigured = true;
    setState({ status: "off", lastError: null });
    return true;
  }
  return false;
}

function loadSyncEtag(): string | null {
  try {
    return window.localStorage.getItem(accountOwnedStorageKey(SYNC_ETAG_KEY));
  } catch {
    return null;
  }
}

function storeSyncEtag(etag: string): void {
  try {
    window.localStorage.setItem(accountOwnedStorageKey(SYNC_ETAG_KEY), etag);
  } catch {
    // Storage may be unavailable (privacy mode/quota); sync still succeeds.
  }
}

/**
 * Push all locally unsynced events to this device's file on the server.
 *
 * Like the account transport, a 400 naming a single bad event parks that
 * event rather than failing the queue forever. /api/sync validates the whole
 * body with the same `event <index>: <reason>` format, so the same parse
 * works for both.
 */
async function doGitHubPush(): Promise<void> {
  if (knownUnconfigured || typeof window === "undefined") return;

  const device = getDeviceId();
  let pending = filterGuidedPointEventsForPush(await loadUnsynced(), GUIDED_POINT_EVENTS_SYNC_ENABLED);
  // TB2 B: reports leave as sanitized copies; the stored report log maps a
  // Reader retract to the reports it cancels. Acknowledgement stays by id.
  const reportHistory = await loadReportHistory();

  // Shrinks by at least one event per rejection, so this terminates.
  while (pending.length > 0) {
    const attempted = pending;
    const wireEvents: WireEvent[] = toWireBatch(attempted, reportHistory);
    const res = await fetch("/api/sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [REPORT_SYNC_PROTOCOL_HEADER]: REPORT_SYNC_PROTOCOL,
      },
      body: JSON.stringify({ device, events: wireEvents }),
    });

    if (res.status === 426) {
      const text = await res.clone().text().catch(() => "");
      let protocolError: unknown = null;
      try {
        protocolError = (JSON.parse(text) as { error?: unknown }).error;
      } catch {
        protocolError = null;
      }
      if (protocolError === "report_update_required") {
        throw new ReportUpdateRequiredError("protocol");
      }
    }

    if (await parseMaybeUnconfigured(res)) return;

    if (res.ok) {
      await markSynced(attempted.map((ev) => ev.id));
      setState({ lastSyncAt: new Date().toISOString(), lastError: null });
      return;
    }

    const text = await res.text().catch(() => "");
    const rejection = res.status === 400 ? parseEventRejection(text) : null;
    if (!rejection) throw new Error(`push failed: ${res.status} ${text}`);

    if (rejection.index !== null && rejection.index < attempted.length) {
      await quarantineEvents([attempted[rejection.index].id], rejection.reason);
      pending = attempted.filter((_, position) => position !== rejection.index);
    } else {
      await quarantineEvents(
        attempted.map((ev) => ev.id),
        rejection.reason
      );
      pending = [];
    }
    noteQuarantine(rejection.reason);
  }
}

/** Pull every device's events from the server and merge new ones in locally. */
async function doGitHubPull(): Promise<void> {
  if (knownUnconfigured || typeof window === "undefined") return;

  const previousEtag = loadSyncEtag();
  const url = previousEtag === null
    ? "/api/sync"
    : `/api/sync?since_etag=${encodeURIComponent(previousEtag)}`;
  const res = await fetch(url, {
    method: "GET",
    cache: "no-store",
    headers: { [REPORT_SYNC_PROTOCOL_HEADER]: REPORT_SYNC_PROTOCOL },
  });

  if (res.status === 426) {
    const text = await res.clone().text().catch(() => "");
    let protocolError: unknown = null;
    try {
      protocolError = (JSON.parse(text) as { error?: unknown }).error;
    } catch {
      protocolError = null;
    }
    if (protocolError === "report_update_required") {
      throw new ReportUpdateRequiredError("protocol");
    }
  }

  if (await parseMaybeUnconfigured(res)) return;

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`pull failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as {
    unchanged?: boolean;
    etag?: string;
    files?: Record<string, WireEvent[]>;
  };
  if (data.unchanged === true) {
    if (typeof data.etag === "string") storeSyncEtag(data.etag);
    setState({ lastSyncAt: new Date().toISOString(), lastError: null });
    return;
  }

  const pulled: WireEvent[] = [];
  for (const device of Object.keys(data.files ?? {})) {
    const events = data.files?.[device] ?? [];
    for (const ev of events) {
      if (!ev || typeof ev.id !== "string") continue;
      pulled.push(ev);
    }
  }

  const inserted = await insertManyIfMissing(pulled);
  if (inserted > 0) invalidate();
  if (typeof data.etag === "string") storeSyncEtag(data.etag);
  setState({ lastSyncAt: new Date().toISOString(), lastError: null });
}

let pendingPull = false;
let pendingPush = false;
let pendingManualRetry = false;
let drainPromise: Promise<void> | null = null;

type SelectedBackend =
  // Accounts deployment with no session yet (booting or signed out). An
  // accounts deployment must NEVER fall back to GitHub v1 — that backend is
  // typically unconfigured there and its errors mask the real state.
  | { kind: "signed-out" }
  | (LegacySyncBackend & { email: string | null })
  | (Psp1SyncBackend & { email: string | null });

export function syncBackendAvailable(): boolean {
  if (OMALANG_SAMPLE_BUILD || personalPort()) return false;
  return (
    isInstalled() ||
    getPsp1Binding() !== null ||
    accountsConfigured() ||
    process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT !== "1"
  );
}

class QuietPullInterrupted extends Error {}

// A retained receipt, a held ID and a final refusal all live for just one
// installed binding in this document. A namespace round trip changes stamp.
let session: {
  stamp: string;
  page: Document;
  held: Set<string>;
  confirmed: Set<string>;
} | undefined;

function sameInstalledSession() {
  return !!session && session.page === window.document && session.stamp === bindingStamp();
}

export function installedRefused() {
  return state.installedRetryable === false && sameInstalledSession();
}

// Called both by the connection observer and by drains that run before the
// observer is loaded. A late reply still holds the old sets, never these.
export function retireInstalledSync() {
  if (!session || sameInstalledSession()) return;
  session = undefined;
  // Retire the queued flags too, before accepting any work (including
  // a manual quarantine release) from the next connection.
  pendingPull = pendingPush = pendingManualRetry = false;
  if (updateRequiredLatch) return;
  setState({ status: installedOwner() ? "idle" : "off", installedRetryable: undefined,
    backend: "account", accountEmail: null, lastSyncAt: null, lastError: null,
    detail: null, pausedUntil: null, pauseDeadline: undefined, notice: null });
}

function installedOptions(quiet: boolean) {
  retireInstalledSync();
  const binding = installedOwner();
  const stamp = bindingStamp();
  if (!binding || !stamp) return null;
  session ??= { stamp, page: window.document, held: new Set<string>(), confirmed: new Set<string>() };
  const { held, confirmed } = session;
  const check = installedFence(binding);
  return {
    kind: "installed", binding, userId: binding.account, instance: "omalang", check, held, confirmed,
    onHeld(code) { check(); setState({ notice: message(code) }); },
    onMigrationProgress(completed, total) {
      check();
      if (!quiet) setState({ detail: `backing up ${completed} of ${total}` });
    },
    onAttempt() {
      check();
      if (quiet) {
        if (pendingPull || pendingPush || document.visibilityState !== "visible" ||
            !shouldShowAppShell(window.location.pathname)) throw new QuietPullInterrupted();
      } else setState({ status: "syncing", detail: null, installedRetryable: undefined });
    },
  } satisfies InstalledSyncOptions;
}

function earliestInstalledPause(options: InstalledSyncOptions) {
  const read = accountPause(options, "pull");
  const write = accountPause(options, "push");
  return read && (!write || read.until <= write.until) ? read : write;
}

// Consume an elapsed deadline even if the wake cannot reach the service.
// Keep the other direction's timer live while the path is down.
export function consumeInstalledDeadline() {
  const binding = installedOwner();
  if (!binding) return;
  const next = earliestInstalledPause({ kind: "installed", binding, userId: binding.account, instance: "omalang" });
  setState({ pausedUntil: next?.until ?? null, pauseDeadline: next?.elapsedDeadline });
}

async function selectBackend(oneTry: boolean, installed: InstalledSyncOptions | null | undefined): Promise<SelectedBackend> {
  if (personalPort()) return { kind: "signed-out" };
  if (installed !== undefined) {
    if (!installed) return { kind: "signed-out" };
    signInNeeded = false;
    return { ...makeInstalledBackend(installed), email: null };
  }
  const change = accountChanges();
  const psp1 = getPsp1Binding();
  if (psp1) {
    setState({ backend: "psp1", accountEmail: null });
    return { ...makePsp1SyncBackend(psp1), email: null };
  }

  if (accountsConfigured()) {
    const session = await getSession();
    if (change !== accountChanges()) return { kind: "signed-out" };
    if (session) {
      signInNeeded = false;
      const selected: SelectedBackend = {
        ...makeAccountBackend(
          accountOptions({
            client: await getAccountClient(),
            userId: session.user.id,
          }, oneTry)
        ),
        email: session.user.email ?? null,
      };
      if (change !== accountChanges()) return { kind: "signed-out" };
      setState({ backend: "account", accountEmail: selected.email });
      return selected;
    }
    setState({ backend: "account", accountEmail: null });
    return { kind: "signed-out" };
  }

  setState({
    backend: knownUnconfigured ? "none" : "github",
    accountEmail: null,
  });
  return {
    ...makeGitHubBackend({ pull: doGitHubPull, push: doGitHubPush }),
    email: null,
  };
}

function accountOptions(options: {
  client: Awaited<ReturnType<typeof getAccountClient>>;
  userId: string;
}, oneTry: boolean) {
  return {
    pullAttempts: oneTry ? 1 : undefined,
    client: options.client,
    userId: options.userId,
    accessToken: () => accessTokenOf(options.userId),
    sameSession: async () => (await getSession())?.user.id === options.userId,
    instance: syncInstance(),
    onMigrationProgress(completed: number, total: number) {
      setState({ detail: `backing up ${completed} of ${total}` });
    },
    onQuarantine(events: { id: string; reason: string }[]) {
      noteQuarantine(events[0]?.reason ?? "rejected by the server");
    },
  };
}

/**
 * Record a parked event as a NOTICE, never an error. The queue is healthy —
 * everything else pushed — so blocking the status badge on it would repeat
 * the failure mode this replaced, where one bad event looked like total sync
 * failure and stayed that way forever.
 */
function noteQuarantine(reason: string): void {
  setState({
    notice: `1 or more events could not be synced and were set aside (${reason}).`,
    quarantineRevision: (state.quarantineRevision ?? 0) + 1,
  });
}

/** Dismiss the parked-event notice (Settings). */
export function clearSyncNotice(): void {
  setState({ notice: null });
}

/**
 * Fast-forward affects scheduling only. Events keep real timestamps so sync can continue.
 */

async function drain(whileOpen = false): Promise<void> {
  const installed = isInstalled() ? installedOptions(whileOpen) : undefined;
  const started = session;
  const check = installed?.check;
  // Let same-turn callers merge their needs before the first flag is cleared.
  await Promise.resolve();
  if (installed && whileOpen && (pendingPull || pendingPush)) return drain();
  // pendingPull and pendingPush belong to ordinary callers. The quiet
  // fetch never sets or clears them for itself: as soon as a caller waits, an
  // ordinary drain takes over.
  const quiet = whileOpen && !pendingPull && !pendingPush;
  let quietPull = quiet;
  if (updateRequiredLatch) {
    pendingPull = false;
    pendingPush = false;
    setState(updateRequiredPatch(updateRequiredLatch));
    return;
  }
  if (installed === undefined && !quiet && (!state.pausedUntil || pauseExpired(state))) {
    setState({ status: "syncing", detail: null });
  }
  if (installed === undefined && !quiet && globalThis.navigator?.onLine === false) {
    pendingPull = false;
    pendingPush = false;
    setState({ status: signInNeeded ? "needs-sign-in" : "offline", detail: null });
    return;
  }
  try {
    check?.();
    const backend = await selectBackend(quiet, installed);
    check?.();
    if (quiet && (pendingPull || pendingPush)) return drain();
    if (backend.kind === "signed-out") {
      pendingPull = false;
      pendingPush = false;
      if (installed === null) {
        setState({ status: "off", backend: "account", installedRetryable: undefined, accountEmail: null, lastError: null,
          lastSyncAt: null, detail: null, pausedUntil: null, pauseDeadline: undefined, notice: null });
      } else setState({ status: signInNeeded ? "needs-sign-in" : "off", lastError: null });
      return;
    }
    if (installed) {
      if (servicePaused() || (installedRefused() && !pendingManualRetry)) {
        pendingPull = pendingPush = false;
        return;
      }
      setState({ backend: "account", accountEmail: null });
      await checkInstalledPath(installed.check);
      check?.();
      if (quiet && (pendingPull || pendingPush)) return drain();
      if (pendingPull) recoveryScheduled();
    }
    const budgetPause = "budgetPause" in backend ? backend.budgetPause : undefined;
    let pause = budgetPause?.() ?? null;
    const publishPause = (refusal: SyncBudgetPausedError) => setState({
      status: "paused", pausedUntil: refusal.until, pauseDeadline: refusal.elapsedDeadline,
      detail: refusal.message, lastError: null,
    });
    if (installed) pause = earliestInstalledPause(installed);
    if (pause) publishPause(pause);
    while (quietPull || pendingPull || pendingPush) {
      const runPull = quietPull || pendingPull;
      const runPush = !quiet && pendingPush;
      quietPull = false;
      if (!quiet) {
        pendingPull = false;
        pendingPush = false;
      }
      check?.();
      if (runPull && !(installed && accountPause(installed, "pull"))) {
        try {
          const change = accountChanges();
          const r = await backend.pull();
          check?.();
          if (!r.caughtUp) {
            if (quiet) quietPull = true;
            else pendingPull = true;
          }
          // A new device takes the language of the account's latest answer.
          else {
            markHistoryArrived(change);
            check?.();
            if (backend.kind === "account") await replaySyncedSettings();
            check?.();
            await adoptHistoryLanguageIfAbsent(change);
            check?.();
          }
          if (backend.marksSyncAfterStep) setState({ lastSyncAt: new Date().toISOString(), lastError: null });
          if (backend.stopsWhenUnconfigured && knownUnconfigured) break;
        } catch (error) {
          check?.();
          if (!installed || !(error instanceof SyncBudgetPausedError)) throw error;
          pause = earliestInstalledPause(installed);
          if (pause) publishPause(pause);
        }
        if (quiet && (pendingPull || pendingPush)) return drain();
      }
      check?.();
      if (runPush && budgetPause) {
        pause = budgetPause();
        if (pause && !installed) publishPause(pause);
      }
      if (runPush && !pause) {
        if (pendingManualRetry) {
          pendingManualRetry = false;
          if (installed) {
            installed.held.clear();
            installed.confirmed.clear();
            setState({ notice: null });
            check?.();
          }
          await releaseQuarantinedOnce(`manual:${Date.now()}`);
          check?.();
        }
        if (backend.kind === "account") await finishSettingWrites();
        check?.();
        try {
          await backend.push();
          check?.();
          if (backend.marksSyncAfterStep) setState({ lastSyncAt: new Date().toISOString(), lastError: null });
        } catch (error) {
          if (!(error instanceof SyncBudgetPausedError)) throw error;
          check?.();
          pause = installed ? earliestInstalledPause(installed) ?? error : error;
          publishPause(pause);
        }
        if (backend.stopsWhenUnconfigured && knownUnconfigured) break;
      }
    }
    check?.();
    if (installed) {
      pause = earliestInstalledPause(installed);
      if (pause) publishPause(pause);
    }
    if (backend.stopsWhenUnconfigured && knownUnconfigured) {
      pendingPull = false;
      pendingPush = false;
      setState({ status: "off", backend: "none", accountEmail: null, lastError: null, detail: null });
    } else if (!pause) {
      setState({ status: "idle", lastError: null, detail: null, pausedUntil: null, pauseDeadline: undefined });
    }
  } catch (err) {
    if (installed && (started !== session || !sameInstalledSession())) {
      // The observer may already have retired this drain and queued the
      // new connection's opening sync. Never assign its predecessor's error.
      if (started === session) {
        const roundTrip = started?.page === window.document && current(installed.binding) && installedOwner();
        retireInstalledSync();
        if (roundTrip) setState({ status: "off", lastError: message("changed") });
      }
      return pendingPull || pendingPush ? drain() : undefined;
    }
    if (isReportUpdateRequiredError(err)) {
      updateRequiredLatch = err.reason;
      pendingPull = false;
      pendingPush = false;
      setState(updateRequiredPatch(err.reason));
      return;
    }
    if (installed) {
      const code = err instanceof InstalledFailure ? err.code : "storage";
      if (quiet && (err instanceof QuietPullInterrupted || code === "offline" || code === "retry")) {
        return pendingPull || pendingPush ? drain() : undefined;
      }
      pendingPull = pendingPush = false;
      const retryable = code === "offline" || code === "retry" || code === "paused";
      setState({
        status: code === "offline" ? "offline" : "error",
        installedRetryable: retryable, lastError: message(code), detail: null,
      });
      return;
    }
    const failure = classifySyncFailure(err, globalThis.navigator?.onLine);
    if (failure === "needs-sign-in") {
      signInNeeded = true;
    } else if (quiet) {
      return pendingPull || pendingPush ? drain() : undefined;
    }
    pendingPull = false;
    pendingPush = false;
    setState({
      status: failure,
      lastError: err instanceof Error ? err.message : String(err),
      detail: null,
    });
  }
}

function runDrain(whileOpen = false): Promise<void> {
  if (!drainPromise) {
    drainPromise = drain(whileOpen).finally(() => {
      drainPromise = null;
    });
  }
  return drainPromise;
}

/** A session refresh was rejected outside a drain (boot). */
export function markSyncSignInNeeded(): void {
  signInNeeded = true;
  if (updateRequiredLatch) {
    setState(updateRequiredPatch(updateRequiredLatch));
    return;
  }
  setState({ status: "needs-sign-in" });
}

/** The end of that session was asked for after all: signed out, as the next drain would say it. */
export function clearSyncSignInNeeded(): void {
  signInNeeded = false;
  if (state.status === "needs-sign-in") setState({ status: "off", lastError: null });
}

/**
 * Account-change barrier. Stop accepting queued work and wait for the old
 * namespace's current operation before its IndexedDB handle can be closed.
 * AccountLocalStateBoundary starts a fresh sync only after the new namespace
 * has rendered.
 */
export async function quiesceSyncForAccountChange(): Promise<void> {
  pendingPull = false;
  pendingPush = false;
  await drainPromise;
  await finishSettingWrites();
  pendingPull = false;
  pendingPush = false;
  knownUnconfigured = false;
  if (isInstalled()) {
    session = undefined;
    state = { ...state, installedRetryable: undefined };
  }
  if (updateRequiredLatch) {
    setState({
      ...updateRequiredPatch(updateRequiredLatch),
      backend: isInstalled() || accountsConfigured() ? "account" : "github",
      accountEmail: null,
      lastSyncAt: null,
      notice: null,
      pausedUntil: null,
      pauseDeadline: undefined,
    });
    return;
  }
  setState({
    status: signInNeeded ? "needs-sign-in" : "idle",
    backend: isInstalled() || accountsConfigured() ? "account" : "github",
    accountEmail: null,
    lastSyncAt: null,
    lastError: null,
    detail: null,
    notice: null,
    pausedUntil: null,
    pauseDeadline: undefined,
  });
}

/** Queue a pull in the single serialized sync drain. */
export function pull(): Promise<void> {
  if (!syncBackendAvailable()) return Promise.resolve();
  if (updateRequiredLatch) return Promise.resolve();
  if (
    (!isInstalled() && !getPsp1Binding() && knownUnconfigured && !accountsConfigured()) ||
    typeof window === "undefined"
  ) return Promise.resolve();
  if (session) retireInstalledSync();
  pendingPull = true;
  return runDrain();
}

/** A pull for an app left open. It shows nothing and starts no retry when it fails. */
export function pullWhileOpen(): Promise<void> {
  if (!syncBackendAvailable() || updateRequiredLatch || drainPromise || state.status !== "idle") {
    return Promise.resolve();
  }
  return runDrain(true);
}

/** Queue a push in the single serialized sync drain. */
export function push(): Promise<void> {
  if (!syncBackendAvailable()) return Promise.resolve();
  if (updateRequiredLatch) return Promise.resolve();
  if (
    (!isInstalled() && !getPsp1Binding() && knownUnconfigured && !accountsConfigured()) ||
    typeof window === "undefined"
  ) return Promise.resolve();
  if (session) retireInstalledSync();
  pendingPush = true;
  return runDrain();
}

/** Queue pull-before-push work in the single serialized sync drain. */
export function fullSync(): Promise<void> {
  if (!syncBackendAvailable()) return Promise.resolve();
  if (updateRequiredLatch) return Promise.resolve();
  if (
    (!isInstalled() && !getPsp1Binding() && knownUnconfigured && !accountsConfigured()) ||
    typeof window === "undefined"
  ) return Promise.resolve();
  if (session) retireInstalledSync();
  pendingPull = true;
  pendingPush = true;
  return runDrain();
}

/**
 * Manual retry (Settings "Sync now"): clears the sticky unconfigured latch
 * — which otherwise persists for the whole app lifetime, hiding a server
 * that has SINCE been configured (env vars added + redeployed) — and runs
 * a full sync. Whatever happens lands in the status badge: "off" means the
 * server still reports 501 (env vars not applied), "error" carries the
 * real GitHub failure text (bad PAT scope, wrong repo, etc.).
 */
export async function syncNow(): Promise<void> {
  if (!syncBackendAvailable()) {
    setState({ status: "off", backend: "none", lastError: null, detail: null });
    return;
  }
  if (updateRequiredLatch) {
    setState(updateRequiredPatch(updateRequiredLatch));
    return;
  }
  knownUnconfigured = false;
  if (!isInstalled() && !state.pausedUntil) setState({ status: "idle", lastError: null });
  if (session) retireInstalledSync();
  pendingManualRetry = true;
  try {
    await fullSync();
  } finally {
    pendingManualRetry = false;
  }
}

/** Bump whenever a change makes a previously-rejected event syncable — a new
 *  event type on an allowlist, a relaxed field rule. The stored marker is
 *  compared against this, so each fix releases parked events exactly once.
 *
 *  v2: `pedagogy_judgment` and `grammar_lesson_completed` were absent from the
 *  server's ingest_events allowlist, so every calibration judgment and grammar
 *  completion was parked on arrival.
 *  v4: legacy grammar_attempt response_ms over 600 000 is clamped on the wire. */
const QUARANTINE_RELEASE_VERSION = "v4-grammar-response-ms";
const QUARANTINE_RELEASE_KEY = "polku-quarantine-release";

/**
 * Retry parked events once per fix.
 *
 * Quarantine has to be sticky or one permanently-invalid event blocks the queue
 * forever. The cost is that a park survives the fix: nothing reconsiders a
 * parked event, so events stay lost after the reason for parking is gone. This
 * releases them exactly once per `QUARANTINE_RELEASE_VERSION`, which is
 * loop-free — a still-invalid event re-parks and is not retried again until the
 * next real fix ships.
 */
export async function releaseQuarantinedOnce(
  version: string = QUARANTINE_RELEASE_VERSION
): Promise<number> {
  if (updateRequiredLatch) return 0;
  if (typeof window === "undefined") return 0;
  try {
    if (window.localStorage.getItem(QUARANTINE_RELEASE_KEY) === version) return 0;
    const released = await releaseQuarantined();
    window.localStorage.setItem(QUARANTINE_RELEASE_KEY, version);
    if (released > 0) setState({ notice: null });
    return released;
  } catch {
    // Storage denied or the release failed: the events stay parked, which is
    // the state they were already in. Never let this block a sync.
    return 0;
  }
}
