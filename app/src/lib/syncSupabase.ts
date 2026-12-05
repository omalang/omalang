import {
  GUIDED_POINT_EVENTS_SYNC_ENABLED,
  filterGuidedPointEventsForPush,
  insertManyIfMissing,
  countRawEvents,
  loadRawBatch,
  loadUnsynced,
  markSynced,
  quarantineEvents,
  loadReportHistory,
  toWireBatch,
  type AnyEvent,
  type WireEvent,
} from "./events";
import type { ProductId } from "./product";
import { invalidate } from "./scheduler";
import {
  MAX_SYNC_EVENTS,
  parseEventRejection,
  validateSyncPayload,
} from "./syncValidation";
import { getActiveAccountId } from "./localNamespace";
import {
  REPORT_SYNC_INGEST_RPC,
  REPORT_SYNC_PULL_RPC,
  REPORT_SYNC_PROTOCOL,
  asReportUpdateRequired,
  isReportUpdateRequiredError,
} from "./reportCompatibility";

const CURSOR_KEY_PREFIX = "polku-supabase-sync-cursor";
const INITIAL_UPLOAD_KEY_PREFIX = "polku-supabase-initial-upload";
const EVENT_SELECT = "id,user_id,instance,device_id,event_ulid,payload";
// The pull path now uses the versioned RPC. Keep this canonical wire field
// list live for the protected push/upload paths that share it.
void EVENT_SELECT;

const INITIAL_UPLOAD_CHECKPOINT_KEY_PREFIX = 'polku-supabase-initial-upload-checkpoint';
const DEFAULT_DEADLINE_MS = 8_000;
const MAX_REMOTE_ATTEMPTS = 3;
const RETRY_BASE_MS = 250;
const DEFAULT_PULL_PAGE_BUDGET = 5;
const DEFAULT_PULL_TIME_BUDGET_MS = 10_000;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The production value is a SupabaseClient. Keeping this boundary structural
 * makes the sync algorithm testable without constructing an auth client. */
export interface SupabaseSyncClient {
  // Supabase's fluent builder deliberately changes type at every call.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc(functionName: string, args: Record<string, unknown>): any;
}

export interface SupabaseSyncOptions {
  client: SupabaseSyncClient;
  userId: string;
  instance: ProductId;
  storage?: StorageLike;
  nowMs?: number;
  deadlineMs?: number;
  pullPageBudget?: number;
  pullTimeBudgetMs?: number;
  clockMs?: () => number;
  onMigrationProgress?: (completed: number, total: number) => void;
  /** Non-blocking notification that push parked one or more events the
   *  server refused. Sync itself remains healthy. */
  onQuarantine?: (events: QuarantinedEvent[]) => void;
}

export interface QuarantinedEvent {
  id: string;
  reason: string;
}

interface PushOutcome {
  /** Local event ids the server accepted; only these get marked synced. */
  acceptedIds: string[];
  quarantined: QuarantinedEvent[];
}

function reportQuarantined(
  options: Pick<SupabaseSyncOptions, "onQuarantine">,
  outcome: PushOutcome
): void {
  if (outcome.quarantined.length === 0) return;
  options.onQuarantine?.(outcome.quarantined);
}

export interface PullSliceResult {
  caughtUp: boolean;
  pages: number;
}

interface EventRow {
  id: number | string;
  user_id: string;
  instance: string;
  device_id: string;
  event_ulid: string;
  payload: unknown;
}

function browserStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function scopedKey(prefix: string, userId: string, instance: ProductId): string {
  return `${prefix}:${userId}:${instance}`;
}

function readStorage(storage: StorageLike | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(storage: StorageLike | null, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // A blocked/quota-limited localStorage only causes safe, idempotent rework.
  }
}

export class RetryableSyncError extends Error {
  readonly retryable = true;
}

/**
 * PostgREST answered with an HTTP error status (401, 403, 404, 500
 * and the like). That is a server, auth or not-found refusal, never a network
 * failure, so it must not be reported as offline. 429 and 5xx stay retryable;
 * every other status is deterministic and is not retried.
 */
export class SyncHttpError extends Error {
  readonly retryable: boolean;

  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "SyncHttpError";
    this.retryable = status === 429 || status >= 500;
  }
}

/**
 * A deterministic PER-EVENT rejection from `ingest_events` (SQLSTATE 22023,
 * "event <index>: <reason>").
 *
 * This is never retryable — the same batch will be rejected forever — and
 * before this existed it was fatal to the whole queue, because push is
 * all-or-nothing and `markSynced` only ran after the entire batch succeeded.
 * That is exactly how one future-dated event wedged the owner's device
 * indefinitely (incident). Push now parks the offending event and
 * carries on with the rest.
 */
export class EventRejectedError extends Error {
  readonly retryable = false;
  constructor(
    message: string,
    /** Zero-based index in the rejected slice, or null when unparseable. */
    readonly index: number | null,
    /** Raw server reason, stored on the quarantined event. */
    readonly reason: string
  ) {
    super(message);
  }
}

/** Local namespace changed while push work was in flight. Not retryable:
 *  retrying would apply the captured account's work to another account. */
class PushNamespaceChangedError extends Error {
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = "PushNamespaceChangedError";
  }
}

function databaseError(
  operation: "push" | "pull",
  error: unknown,
  status?: number
): Error {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : null;
  if (operation === "push" && code === "P4290") {
    return new RetryableSyncError(
      "account sync push is temporarily rate limited; retry later"
    );
  }
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String((error as { message: unknown }).message)
      : "database request failed";
  if (operation === "push") {
    const rejection = parseEventRejection(message);
    // Trust either signal: the boundary's own SQLSTATE, or the shared
    // "event N: reason" wire format that both validators emit.
    if (code === "22023" || rejection) {
      return new EventRejectedError(
        `account sync push rejected an event: ${message}`,
        rejection?.index ?? null,
        rejection?.reason ?? message
      );
    }
  }
  if (typeof status === "number" && status >= 400) {
    return new SyncHttpError(
      `account sync ${operation} failed (HTTP ${status}): ${message}`,
      status
    );
  }
  return new RetryableSyncError(`account sync ${operation} failed: ${message}`);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function remoteAttempt<T>(
  operation: (signal: AbortSignal) => PromiseLike<T> | T,
  deadlineMs: number
): Promise<T> {
  const controller = new AbortController();
  let rejectDeadline!: (error: Error) => void;
  const deadline = new Promise<never>((_, reject) => {
    rejectDeadline = reject;
  });
  const timer = setTimeout(() => {
    controller.abort();
    rejectDeadline(new RetryableSyncError('account sync request timed out'));
  }, deadlineMs);
  try {
    return await Promise.race([
      Promise.resolve(operation(controller.signal)),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function retryRemote<T>(
  operation: (signal: AbortSignal) => PromiseLike<T> | T,
  deadlineMs: number,
  clockMs: () => number = Date.now,
  stopAtMs?: number
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_REMOTE_ATTEMPTS; attempt += 1) {
    const remainingMs = stopAtMs === undefined
      ? deadlineMs
      : Math.min(deadlineMs, stopAtMs - clockMs());
    if (remainingMs <= 0) {
      lastError = new RetryableSyncError('account sync pull slice time budget exhausted');
      break;
    }
    try {
      return await remoteAttempt(operation, remainingMs);
    } catch (error) {
      // Per-event rejections, protocol/version refusals and namespace
      // changes are deterministic; retrying only burns the account's call
      // budget or risks applying late work to another account.
      if (
        error instanceof EventRejectedError ||
        error instanceof PushNamespaceChangedError ||
        (error instanceof SyncHttpError && !error.retryable) ||
        isReportUpdateRequiredError(error)
      ) {
        throw error;
      }
      lastError = error;
      if (
        attempt === MAX_REMOTE_ATTEMPTS ||
        (stopAtMs !== undefined && clockMs() >= stopAtMs)
      ) break;
      const exponential = RETRY_BASE_MS * 2 ** (attempt - 1);
      const jitter = Math.floor(Math.random() * RETRY_BASE_MS);
      const delayMs = stopAtMs === undefined
        ? exponential + jitter
        : Math.min(exponential + jitter, Math.max(0, stopAtMs - clockMs()));
      if (delayMs <= 0) break;
      await wait(delayMs);
    }
  }
  if (lastError instanceof RetryableSyncError || lastError instanceof SyncHttpError) {
    throw lastError;
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new RetryableSyncError(`account sync request failed: ${message}`);
}

function signalRequest<T>(request: T, signal: AbortSignal): T {
  if (
    typeof request === 'object' &&
    request !== null &&
    'abortSignal' in request &&
    typeof (request as { abortSignal?: unknown }).abortSignal === 'function'
  ) {
    return (request as { abortSignal(value: AbortSignal): T }).abortSignal(signal);
  }
  return request;
}

function assertActiveAccountNamespace(userId: string): void {
  if (getActiveAccountId() !== userId) {
    throw new Error("account sync does not match the active local account namespace");
  }
}

/** Push must never retry a namespace change as a transport failure. */
function assertPushAccountNamespace(userId: string): void {
  try {
    assertActiveAccountNamespace(userId);
  } catch {
    throw new PushNamespaceChangedError(
      "account sync does not match the active local account namespace"
    );
  }
}

/** Pull reuses the same nonretryable namespace mechanism: retrying would
 *  apply the captured account's page to another account or the signed-out
 *  local namespace. */
function assertPullAccountNamespace(userId: string): void {
  try {
    assertActiveAccountNamespace(userId);
  } catch {
    throw new PushNamespaceChangedError(
      "account sync does not match the active local account namespace"
    );
  }
}

/** Push local events through the signed-in user's anon client. The first
 * account push includes the complete local log so GitHub-era events coexist. */
export async function pushSupabase(options: SupabaseSyncOptions): Promise<void> {
  const userId = options.userId;
  assertPushAccountNamespace(userId);
  const storage = browserStorage(options.storage);
  const initialUploadKey = scopedKey(
    INITIAL_UPLOAD_KEY_PREFIX,
    userId,
    options.instance
  );
  const needsInitialUpload = readStorage(storage, initialUploadKey) !== "done";
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  // TB2 B: this namespace's stored report log, read once per push, maps a
  // Reader retract to the opaque concepts of the reports it cancels.
  const reportHistory = await loadReportHistory();
  assertPushAccountNamespace(userId);

  /**
   * Push one set of local events, tolerating per-event rejections.
   *
   * Returns the ids the server actually accepted. Rejected events are parked
   * locally (kept in history and in replay, removed from the queue) so a
   * single unsyncable event can never block everything behind it again.
   */
  async function pushEvents(events: AnyEvent[]): Promise<PushOutcome> {
    const payloadsByDevice = new Map<string, WireEvent[]>();
    // Already-parked events are never re-offered. Reports leave as sanitized
    // copies (TB2 B); acknowledgements below still name the original ids.
    const eligible = filterGuidedPointEventsForPush(events, GUIDED_POINT_EVENTS_SYNC_ENABLED);
    const offered = eligible.filter((localEvent) => !localEvent.quarantined);
    for (const payload of toWireBatch(offered, reportHistory)) {
      const devicePayloads = payloadsByDevice.get(payload.device) ?? [];
      devicePayloads.push(payload);
      payloadsByDevice.set(payload.device, devicePayloads);
    }

    const acceptedIds: string[] = [];
    const parked = new Map<string, string>(); // event id -> rejection reason

    for (const [deviceId, payloads] of payloadsByDevice) {
      for (let index = 0; index < payloads.length; index += MAX_SYNC_EVENTS) {
        // Shrinks by at least one event per rejection, so this terminates.
        let slice = payloads.slice(index, index + MAX_SYNC_EVENTS);
        while (slice.length > 0) {
          const attempted = slice;
          try {
            await retryRemote(async (signal) => {
              // Check both before the attempt and after its await: a signout
              // or account switch must not apply this slice to a new account.
              assertPushAccountNamespace(userId);
              const request = options.client.rpc(REPORT_SYNC_INGEST_RPC, {
                p_instance: options.instance,
                p_device_id: deviceId,
                p_events: attempted,
                p_report_protocol: REPORT_SYNC_PROTOCOL,
              });
              const { error, status } = await signalRequest(request, signal);
              assertPushAccountNamespace(userId);
              if (error) {
                const updateRequired = asReportUpdateRequired(
                  error,
                  REPORT_SYNC_INGEST_RPC
                );
                if (updateRequired) throw updateRequired;
                throw databaseError('push', error, status);
              }
            }, deadlineMs);
            assertPushAccountNamespace(userId);
            for (const payload of attempted) acceptedIds.push(payload.id);
            break;
          } catch (error) {
            if (isReportUpdateRequiredError(error)) {
              // Earlier slices were genuinely accepted before the protocol
              // refusal. Acknowledge only those; never the blocked slice.
              if (acceptedIds.length > 0) {
                assertPushAccountNamespace(userId);
                await markSynced(acceptedIds);
              }
              throw error;
            }
            // Transport, timeout and rate-limit failures stay retryable and
            // must not discard anything.
            if (!(error instanceof EventRejectedError)) throw error;
            if (error.index !== null && error.index < attempted.length) {
              parked.set(attempted[error.index].id, error.reason);
              slice = attempted.filter((_, position) => position !== error.index);
            } else {
              // The boundary rejected the batch without identifying which
              // event. Park the whole slice rather than leave the queue
              // permanently blocked; nothing is deleted, only unqueued.
              for (const payload of attempted) parked.set(payload.id, error.reason);
              slice = [];
            }
          }
        }
      }
    }

    if (parked.size > 0) {
      const idsByReason = new Map<string, string[]>();
      for (const [id, reason] of parked) {
        const ids = idsByReason.get(reason) ?? [];
        ids.push(id);
        idsByReason.set(reason, ids);
      }
      for (const [reason, ids] of idsByReason) {
        assertPushAccountNamespace(userId);
        await quarantineEvents(ids, reason);
      }
    }

    return { acceptedIds, quarantined: [...parked].map(([id, reason]) => ({ id, reason })) };
  }

  if (!needsInitialUpload) {
    assertPushAccountNamespace(userId);
    const events = await loadUnsynced();
    assertPushAccountNamespace(userId);
    const outcome = await pushEvents(events);
    assertPushAccountNamespace(userId);
    await markSynced(outcome.acceptedIds);
    assertPushAccountNamespace(userId);
    reportQuarantined(options, outcome);
    return;
  }

  const checkpointKey = scopedKey(
    INITIAL_UPLOAD_CHECKPOINT_KEY_PREFIX,
    userId,
    options.instance
  );
  const storedCheckpoint = readStorage(storage, checkpointKey);
  let afterId: string | null = null;
  let completed = 0;
  if (storedCheckpoint) {
    try {
      const parsed = JSON.parse(storedCheckpoint) as { afterId?: unknown; completed?: unknown };
      if (typeof parsed.afterId === 'string') afterId = parsed.afterId;
      if (typeof parsed.completed === 'number' && parsed.completed >= 0) completed = parsed.completed;
    } catch {
      afterId = storedCheckpoint;
    }
  }

  const total = await countRawEvents();
  assertPushAccountNamespace(userId);
  options.onMigrationProgress?.(Math.min(completed, total), total);
  const migrationQuarantined: QuarantinedEvent[] = [];
  while (true) {
    assertPushAccountNamespace(userId);
    const events = await loadRawBatch(afterId, MAX_SYNC_EVENTS);
    assertPushAccountNamespace(userId);
    if (events.length === 0) break;
    const outcome = await pushEvents(events);
    assertPushAccountNamespace(userId);
    // Only what the server took is marked synced; parked events keep their
    // quarantine marker instead, so the checkpoint still advances past them.
    assertPushAccountNamespace(userId);
    await markSynced(outcome.acceptedIds);
    assertPushAccountNamespace(userId);
    migrationQuarantined.push(...outcome.quarantined);
    afterId = events[events.length - 1].id;
    completed = Math.min(total, completed + events.length);
    writeStorage(storage, checkpointKey, JSON.stringify({ afterId, completed }));
    options.onMigrationProgress?.(completed, total);
  }
  assertPushAccountNamespace(userId);
  writeStorage(storage, initialUploadKey, 'done');
  reportQuarantined(options, { acceptedIds: [], quarantined: migrationQuarantined });
}

/**
 * Events of a type this app version does not know yet (a newer client wrote
 * them). They are kept, not dropped and not treated as corruption, so a sync
 * page never fails on them, and are imported once an app version that knows
 * the type runs (spec COURSE-UNLOCK-CASCADE §4.3: "older clients must ignore
 * unknown event types").
 */
const DEFERRED_KEY_PREFIX = "polku-sync-deferred-events";
const MAX_DEFERRED_EVENTS = 2000;
interface DeferredEvent { device: string; ulid: string; payload: unknown; reason?: string }
/**
 * A pulled row this app version cannot import: an unknown type, or a known
 * type in a shape the strict validator rejects (an extra field from a newer
 * client, a clock-skewed timestamp). Either way it is kept aside and retried on
 * every pull, never thrown: one such row used to abort the pull before the
 * cursor moved, and since push waits on pull, it stalled the device's sync in
 * both directions (audit I-5).
 */
class DeferredPullRow extends Error {}

function readDeferred(storage: StorageLike | null, key: string): DeferredEvent[] {
  try {
    const parsed = JSON.parse(readStorage(storage, key) ?? "[]") as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is DeferredEvent =>
          Boolean(entry) && typeof entry === "object" &&
          typeof (entry as DeferredEvent).device === "string" &&
          typeof (entry as DeferredEvent).ulid === "string")
      : [];
  } catch {
    return [];
  }
}

/** Import deferred events this app version now understands. */
async function importDeferred(storage: StorageLike | null, key: string, nowMs: number): Promise<number> {
  const deferred = readDeferred(storage, key);
  if (deferred.length === 0) return 0;
  const ready: WireEvent[] = [];
  const still: DeferredEvent[] = [];
  for (const entry of deferred) {
    const validation = validateSyncPayload(JSON.stringify({ device: entry.device, events: [entry.payload] }), nowMs);
    if (validation.ok && validation.body.events[0]?.id === entry.ulid) ready.push(validation.body.events[0]);
    else still.push(entry);
  }
  if (ready.length === 0) return 0;
  const inserted = await insertManyIfMissing(ready);
  writeStorage(storage, key, JSON.stringify(still));
  return inserted;
}

function validatedWireEvent(
  row: EventRow,
  options: Pick<SupabaseSyncOptions, "userId" | "instance">,
  cursor: string,
  nowMs: number
): WireEvent {
  if (row.user_id !== options.userId || row.instance !== options.instance) {
    throw new Error("invalid pulled event scope");
  }
  if (
    !/^\d+$/.test(String(row.id)) ||
    BigInt(String(row.id)) <= BigInt(cursor) ||
    typeof row.device_id !== "string" ||
    typeof row.event_ulid !== "string"
  ) {
    throw new Error("invalid pulled event row");
  }

  const validation = validateSyncPayload(
    JSON.stringify({ device: row.device_id, events: [row.payload] }),
    nowMs
  );
  if (!validation.ok) throw new DeferredPullRow(validation.error);
  if (validation.body.events[0]?.id !== row.event_ulid) {
    throw new DeferredPullRow("event id does not match the row");
  }
  return validation.body.events[0];
}

/** Pull account events incrementally by the append-only identity id through
 * the versioned pull RPC. RLS is still authoritative; the server derives the
 * authenticated uid and the instance/protocol args keep the page scope narrow. */
export async function pullSupabase(options: SupabaseSyncOptions): Promise<PullSliceResult> {
  const userId = options.userId;
  assertPullAccountNamespace(userId);
  const storage = browserStorage(options.storage);
  const cursorKey = scopedKey(CURSOR_KEY_PREFIX, userId, options.instance);
  let cursor = readStorage(storage, cursorKey) ?? "0";
  if (!/^\d+$/.test(cursor)) cursor = "0";
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const pageBudget = Math.max(1, options.pullPageBudget ?? DEFAULT_PULL_PAGE_BUDGET);
  const timeBudgetMs = Math.max(1, options.pullTimeBudgetMs ?? DEFAULT_PULL_TIME_BUDGET_MS);
  const clockMs = options.clockMs ?? Date.now;
  const startedAt = clockMs();
  let pages = 0;
  let replayed = false;
  const deferredKey = scopedKey(DEFERRED_KEY_PREFIX, userId, options.instance);

  while (true) {
    const { data } = await retryRemote(async (signal) => {
      // Check on every attempt: a switch during a retry delay must not send
      // the captured account's cursor under the new namespace.
      assertPullAccountNamespace(userId);
      const request = options.client.rpc(REPORT_SYNC_PULL_RPC, {
        p_instance: options.instance,
        p_after_id: cursor,
        p_limit: MAX_SYNC_EVENTS,
        p_report_protocol: REPORT_SYNC_PROTOCOL,
      });
      let result: { data?: unknown; error?: unknown; status?: number } = {};
      try {
        result = await signalRequest(request, signal);
      } catch (error) {
        const updateRequired = asReportUpdateRequired(error, REPORT_SYNC_PULL_RPC);
        if (updateRequired) throw updateRequired;
        throw error;
      }
      if (result.error) {
        // A protocol/server refusal is deterministic: surface the typed
        // nonretryable error before any generic retryable mapping.
        const updateRequired = asReportUpdateRequired(result.error, REPORT_SYNC_PULL_RPC);
        if (updateRequired) throw updateRequired;
        throw databaseError("pull", result.error, result.status);
      }
      return result;
    }, deadlineMs, clockMs, startedAt + timeBudgetMs);

    // The account may have switched while the page was in flight. Abort
    // before replaying, importing, invalidating, or persisting anything.
    assertPullAccountNamespace(userId);
    if (!Array.isArray(data)) throw new Error("invalid pulled event page");
    if (data.length > MAX_SYNC_EVENTS) throw new Error("invalid pulled event page size");

    const rows = data as EventRow[];
    const pulled: WireEvent[] = [];
    const deferred: DeferredEvent[] = [];
    let lastId = cursor;
    for (const row of rows) {
      const rowId = String(row.id);
      if (!/^\d+$/.test(rowId) || BigInt(rowId) <= BigInt(lastId)) {
        // Duplicate, out-of-order, or nonadvancing pages are corruption or a
        // broken server contract; fail closed without moving this page.
        throw new Error("invalid pulled event page order");
      }
      lastId = rowId;
      try {
        pulled.push(validatedWireEvent(row, { userId, instance: options.instance }, cursor, options.nowMs ?? Date.now()));
      } catch (error) {
        // Scope and row-identity failures still abort: they mean the query or
        // RLS is wrong, not that one event is newer than this app.
        if (!(error instanceof DeferredPullRow)) throw error;
        deferred.push({ device: row.device_id, ulid: row.event_ulid, payload: row.payload, reason: error.message });
      }
    }

    // Replay previously deferred rows only after the server admitted and this
    // app validated a page. A first-call refusal therefore cannot replay,
    // rewrite deferred storage, or move progress.
    if (!replayed) {
      replayed = true;
      const recovered = await importDeferred(storage, deferredKey, options.nowMs ?? Date.now());
      assertPullAccountNamespace(userId);
      if (recovered > 0) invalidate();
    }

    if (rows.length === 0) return { caughtUp: true, pages };
    assertPullAccountNamespace(userId);
    if (deferred.length > 0) {
      const kept = readDeferred(storage, deferredKey);
      const known = new Set(kept.map((entry) => entry.ulid));
      for (const entry of deferred) if (!known.has(entry.ulid)) kept.push(entry);
      writeStorage(storage, deferredKey, JSON.stringify(kept.slice(-MAX_DEFERRED_EVENTS)));
    }
    const inserted = await insertManyIfMissing(pulled);
    assertPullAccountNamespace(userId);
    if (inserted > 0) invalidate();

    cursor = lastId;
    writeStorage(storage, cursorKey, cursor);
    pages += 1;
    if (rows.length < MAX_SYNC_EVENTS) return { caughtUp: true, pages };
    if (pages >= pageBudget || clockMs() - startedAt >= timeBudgetMs) {
      return { caughtUp: false, pages };
    }
  }
}
