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
  accountsConfigured,
  getAccountClient,
  getSession,
} from "./account";
import { PRODUCT } from "./product";
import {
  makeAccountBackend,
  makeGitHubBackend,
  type LegacySyncBackend,
} from "./syncBackends";
import {
  getPsp1Binding,
  makePsp1SyncBackend,
  type Psp1SyncBackend,
} from "./psp1/descriptor";
import { accountOwnedStorageKey } from "./localNamespace";
import { adoptHistoryLanguageIfAbsent } from "./accountLanguage";
import { classifySyncFailure } from "./syncFailure";
import {
  REPORT_SYNC_PROTOCOL,
  REPORT_SYNC_PROTOCOL_HEADER,
  ReportUpdateRequiredError,
  isReportUpdateRequiredError,
} from "./reportCompatibility";

/**
 * Progress sync facade (see ../../../docs/event-log.md "Storage and sync").
 *
 * Accounts mode with a live Supabase session uses the browser client under
 * RLS. Every other case keeps the GitHub v1 transport unchanged. Both
 * transports merge pulled events as an append-only union and invalidate the
 * FSRS replay cache when new reviews arrive.
 * fullSync() = pull then push, so a fresh device first catches up on other
 * devices' history before contributing its own unsynced events.
 *
 * No polling: sync only runs on demand (mount, tab-visible, session end),
 * driven by src/components/SyncBoot.tsx and the session-end flow.
 */

export type SyncStatus = "off" | "idle" | "syncing" | "error" | "offline" | "needs-sign-in";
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

function setState(patch: Partial<SyncState>): void {
  state = { ...state, ...patch };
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
let drainPromise: Promise<void> | null = null;

type SelectedBackend =
  // Accounts deployment with no session yet (booting or signed out). An
  // accounts deployment must NEVER fall back to GitHub v1 — that backend is
  // typically unconfigured there and its errors mask the real state.
  | { kind: "signed-out" }
  | (LegacySyncBackend & { email: string | null })
  | (Psp1SyncBackend & { email: string | null });

export function syncBackendAvailable(): boolean {
  if (process.env.NEXT_PUBLIC_OMALANG_SAMPLE === "1") return false;
  return (
    getPsp1Binding() !== null ||
    accountsConfigured() ||
    process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT !== "1"
  );
}

async function selectBackend(): Promise<SelectedBackend> {
  const psp1 = getPsp1Binding();
  if (psp1) {
    setState({ backend: "psp1", accountEmail: null });
    return { ...makePsp1SyncBackend(psp1), email: null };
  }

  if (accountsConfigured()) {
    const session = await getSession();
    if (session) {
      signInNeeded = false;
      const selected: SelectedBackend = {
        ...makeAccountBackend(
          accountOptions({
            client: await getAccountClient(),
            userId: session.user.id,
          })
        ),
        email: session.user.email ?? null,
      };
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
}) {
  return {
    client: options.client,
    userId: options.userId,
    instance: PRODUCT.id,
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
    notice: `1 or more events could not be synced and were set aside (${reason}). Everything else is up to date.`,
  });
}

/** Dismiss the parked-event notice (Settings). */
export function clearSyncNotice(): void {
  setState({ notice: null });
}

/**
 * Sync no longer pauses under the admin fast-forward. It used to, because warped `Date.now` produced future-dated
 * events the server would reject — but the pause was the trap, not the
 * safeguard: poisoned events piled up silently and only detonated when the
 * offset returned to zero, by which point one of them wedged the whole queue.
 *
 * Events now always carry real timestamps (events.ts), so there is nothing
 * unsafe to push while the offset is set, and nothing left to pause for.
 */

async function drain(): Promise<void> {
  // Let same-turn callers merge their needs before the first flag is cleared.
  await Promise.resolve();
  if (updateRequiredLatch) {
    pendingPull = false;
    pendingPush = false;
    setState(updateRequiredPatch(updateRequiredLatch));
    return;
  }
  setState({ status: "syncing", detail: null });
  if (globalThis.navigator?.onLine === false) {
    pendingPull = false;
    pendingPush = false;
    setState({ status: signInNeeded ? "needs-sign-in" : "offline", detail: null });
    return;
  }
  try {
    const backend = await selectBackend();
    if (backend.kind === "signed-out") {
      pendingPull = false;
      pendingPush = false;
      setState({ status: signInNeeded ? "needs-sign-in" : "off", lastError: null });
      return;
    }
    while (pendingPull || pendingPush) {
      const runPull = pendingPull;
      const runPush = pendingPush;
      pendingPull = false;
      pendingPush = false;
      if (runPull) {
        const r = await backend.pull();
        if (!r.caughtUp) pendingPull = true;
        // A-02: a new device takes the language of the account's latest answer.
        else await adoptHistoryLanguageIfAbsent();
        if (backend.marksSyncAfterStep) setState({ lastSyncAt: new Date().toISOString(), lastError: null });
        if (backend.stopsWhenUnconfigured && knownUnconfigured) break;
      }
      if (runPush) {
        await backend.push();
        if (backend.marksSyncAfterStep) setState({ lastSyncAt: new Date().toISOString(), lastError: null });
        if (backend.stopsWhenUnconfigured && knownUnconfigured) break;
      }
    }
    if (backend.stopsWhenUnconfigured && knownUnconfigured) {
      pendingPull = false;
      pendingPush = false;
      setState({ status: "off", backend: "none", accountEmail: null, lastError: null, detail: null });
    } else {
      setState({ status: "idle", lastError: null, detail: null });
    }
  } catch (err) {
    if (isReportUpdateRequiredError(err)) {
      updateRequiredLatch = err.reason;
      pendingPull = false;
      pendingPush = false;
      setState(updateRequiredPatch(err.reason));
      return;
    }
    const failure = classifySyncFailure(err, globalThis.navigator?.onLine);
    if (failure === "needs-sign-in") {
      signInNeeded = true;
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

function runDrain(): Promise<void> {
  if (!drainPromise) {
    drainPromise = drain().finally(() => {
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
  pendingPull = false;
  pendingPush = false;
  knownUnconfigured = false;
  if (updateRequiredLatch) {
    setState({
      ...updateRequiredPatch(updateRequiredLatch),
      backend: accountsConfigured() ? "account" : "github",
      accountEmail: null,
      lastSyncAt: null,
      notice: null,
    });
    return;
  }
  setState({
    status: signInNeeded ? "needs-sign-in" : "idle",
    backend: accountsConfigured() ? "account" : "github",
    accountEmail: null,
    lastSyncAt: null,
    lastError: null,
    detail: null,
    notice: null,
  });
}

/** Queue a pull in the single serialized sync drain. */
export function pull(): Promise<void> {
  if (!syncBackendAvailable()) return Promise.resolve();
  if (updateRequiredLatch) return Promise.resolve();
  if (
    (!getPsp1Binding() && knownUnconfigured && !accountsConfigured()) ||
    typeof window === "undefined"
  ) return Promise.resolve();
  pendingPull = true;
  return runDrain();
}

/** Queue a push in the single serialized sync drain. */
export function push(): Promise<void> {
  if (!syncBackendAvailable()) return Promise.resolve();
  if (updateRequiredLatch) return Promise.resolve();
  if (
    (!getPsp1Binding() && knownUnconfigured && !accountsConfigured()) ||
    typeof window === "undefined"
  ) return Promise.resolve();
  pendingPush = true;
  return runDrain();
}

/** Queue pull-before-push work in the single serialized sync drain. */
export function fullSync(): Promise<void> {
  if (!syncBackendAvailable()) return Promise.resolve();
  if (updateRequiredLatch) return Promise.resolve();
  if (
    (!getPsp1Binding() && knownUnconfigured && !accountsConfigured()) ||
    typeof window === "undefined"
  ) return Promise.resolve();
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
  setState({ status: "idle", lastError: null });
  await releaseQuarantinedOnce(`manual:${Date.now()}`);
  await fullSync();
}

/** Bump whenever a change makes a previously-rejected event syncable — a new
 *  event type on an allowlist, a relaxed field rule. The stored marker is
 *  compared against this, so each fix releases parked events exactly once.
 */
const QUARANTINE_RELEASE_VERSION = "v3-sentence-exposure";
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
