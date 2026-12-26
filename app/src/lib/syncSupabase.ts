import { clampLegacyGrammarResponseMs } from "./responseTime";
import { classifySyncFailure, SyncBudgetPausedError } from "./syncFailure";
import {
  awaitsPush,
  GUIDED_POINT_EVENTS_SYNC_ENABLED,
  GUIDED_RECORD_TYPES,
  holdGuidedKind,
  isHeldKind,
  filterGuidedPointEventsForPush,
  commitSyncPage,
  readSyncCursor,
  type DeferredSyncEvent,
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
  MAX_SYNC_BODY_BYTES,
  parseEventRejection,
  validateSyncPayload,
} from "./syncValidation";
import type { Bound, ErrorCode } from "./installedConnectionTypes";
import {
  installedFence, installedRejection, InstalledFailure, prohibited, readInstalled, sendInstalled,
  type Direction, type InstalledDispatch,
} from "./syncInstalled";
import { accountChanges, getActiveAccountId } from "./localNamespace";
import {
  REPORT_SYNC_INGEST_RPC,
  REPORT_SYNC_PULL_RPC,
  REPORT_SYNC_PROTOCOL,
  asReportUpdateRequired,
  isReportUpdateRequiredError,
} from "./reportCompatibility";

const PUSH_PAUSE_KEY_PREFIX = "account-sync-budget-paused-until";
const INITIAL_UPLOAD_KEY_PREFIX = "polku-supabase-initial-upload";
const EVENT_SELECT = "id,user_id,instance,device_id,event_ulid,payload";
// The pull path now uses the versioned RPC. Keep this canonical wire field
// list live for the protected push/upload paths that share it.
void EVENT_SELECT;

const INITIAL_UPLOAD_CHECKPOINT_KEY_PREFIX = 'polku-supabase-initial-upload-checkpoint';
const UNKNOWN_TYPE_RE = /(?:^|: )unknown type$/;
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

export interface SupabaseSyncOptions extends CommonSyncOptions {
  kind?: "website";
  sameSession?: () => Promise<boolean>;
  client: SupabaseSyncClient;
  userId: string;
  /** The token of `userId`'s own sign-in, read anew for each try of a send; null when the browser holds somebody
   *  else's sign-in or none. Only a test of the sending itself leaves it out. */
  accessToken?: () => Promise<string | null>;
  instance: ProductId;
}

export interface InstalledSyncOptions extends CommonSyncOptions {
  kind: "installed";
  binding: Bound;
  userId: string;
  instance: "omalang";
  check?: () => void;
  onAttempt?: () => void;
  onHeld?: (code: ErrorCode) => void;
  held?: Set<string>;
  confirmed?: Set<string>;
}

type SyncOptions = SupabaseSyncOptions | InstalledSyncOptions;

interface CommonSyncOptions {
  storage?: StorageLike;
  nowMs?: number;
  deadlineMs?: number;
  /** Tries of one pull request; 3 unless named. */
  pullAttempts?: number;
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

function writeStorage(storage: StorageLike | null, key: string, value: string): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function nextUtcDay(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

// Keep the elapsed-time deadline even when localStorage refuses the write.
const budgetPauses = new Map<string, { until: number; elapsed: number; persisted: boolean }>();
const pauseClock = () => performance.now();

function pauseKeyFor(options: SyncOptions, direction: Direction = "push"): string {
  return scopedKey(direction === "push" ? PUSH_PAUSE_KEY_PREFIX : "account-sync-read-budget-paused-until", options.userId, options.instance);
}

export function accountPushPause(options: SyncOptions): SyncBudgetPausedError | null {
  return accountPause(options, "push");
}

export function accountPause(options: SyncOptions, direction: Direction): SyncBudgetPausedError | null {
  const key = pauseKeyFor(options, direction);
  const now = (options.clockMs ?? Date.now)();
  const pause = budgetPauses.get(key);
  const storage = browserStorage(options.storage);
  const stored = Number(readStorage(storage, key));
  if (!pause) return stored > now ? new SyncBudgetPausedError(stored) : null;

  const remaining = pause.elapsed - pauseClock();
  if (remaining > 0) return new SyncBudgetPausedError(now + remaining, pause.elapsed);
  if (pause.persisted && stored !== pause.until && stored > now) {
    budgetPauses.delete(key);
    return new SyncBudgetPausedError(stored);
  }
  if ((stored === pause.until && writeStorage(storage, key, "0")) || (!pause.persisted && !(stored > now))) {
    budgetPauses.delete(key);
  }
  return null;
}

function budgetDelay(error: object, now: number): number {
  const details = "details" in error ? error.details : undefined;
  try {
    const { server_now, reset_at } = JSON.parse(String(details));
    const delay = Date.parse(reset_at) - Date.parse(server_now);
    if (Number.isFinite(delay) && delay <= 86_400_000) return Math.max(0, delay);
  } catch {
    // Older ingest RPCs returned only the error code.
  }
  return nextUtcDay(now) - now;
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
  readonly status: number;
  readonly retryable: boolean;
  constructor(
    message: string,
    status: number,
    retryable = status === 429 || status >= 500,
  ) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.name = "SyncHttpError";
  }
}

/**
 * A deterministic PER-EVENT rejection from `ingest_events` (SQLSTATE 22023,
 * "event <index>: <reason>").
 *
 * Retrying the same batch would fail again. Park the rejected event and send the rest.
 */
export class EventRejectedError extends Error {
  readonly retryable = false;
  /** Zero-based index in the rejected slice, or null when unparseable. */
  readonly index: number | null;
  /** Raw server reason, stored on the quarantined event. */
  readonly reason: string;
  constructor(
    message: string,
    index: number | null,
    reason: string
  ) {
    super(message);
    this.index = index;
    this.reason = reason;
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
  status?: number,
  now = Date.now(),
): Error {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : null;
  if (operation === "push" && code === "P4290") {
    const delay = budgetDelay(error as object, now);
    return new SyncBudgetPausedError(now + delay, pauseClock() + delay);
  }
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String((error as { message: unknown }).message)
      : "database request failed";
  if (operation === "push") {
    const rejection = parseEventRejection(message);
    if (rejection || (code === "22023" && message.trim() === "event request body too large")) {
      return new EventRejectedError(
        `account sync push rejected an event: ${message}`,
        rejection?.index ?? null,
        rejection?.reason ?? message
      );
    }
  }
  if (code === "22023") return new SyncHttpError(message, status ?? 400, false);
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
  stopAtMs?: number,
  attempts = MAX_REMOTE_ATTEMPTS
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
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
        error instanceof SyncBudgetPausedError ||
        error instanceof PushNamespaceChangedError ||
        classifySyncFailure(error, true) === "needs-sign-in" ||
        (error instanceof SyncHttpError && !error.retryable) ||
        isReportUpdateRequiredError(error)
      ) {
        throw error;
      }
      lastError = error;
      if (
        attempt === attempts ||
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

function accountFence(options: SyncOptions) {
  const change = accountChanges();
  const installed = options.kind === "installed" ? installedFence(options.binding) : undefined;
  return () => {
    if (options.kind === "installed") {
      installed?.();
      options.check?.();
      if (options.binding.account !== options.userId) throw new InstalledFailure("changed");
    }
    if (getActiveAccountId() !== options.userId || change !== accountChanges()) {
      throw new PushNamespaceChangedError("account sync does not match the active local account namespace");
    }
  };
}

function installedDispatch(options: InstalledSyncOptions, check: () => void): InstalledDispatch {
  return {
    binding: options.binding, check,
    before(direction) {
      check();
      const pause = accountPause(options, direction);
      if (pause) throw pause;
      options.onAttempt?.();
      check();
    },
    budget(direction, delay) {
      const key = pauseKeyFor(options, direction);
      const until = (options.clockMs ?? Date.now)() + delay;
      const elapsed = pauseClock() + delay;
      const persisted = writeStorage(browserStorage(options.storage), key, String(until));
      budgetPauses.set(key, { until, elapsed, persisted });
      throw new SyncBudgetPausedError(until, elapsed);
    },
  };
}

async function checkRetrySession(options: SupabaseSyncOptions, signal: AbortSignal) {
  const own = options.sameSession ? await options.sameSession() :
    !options.accessToken || !!(await options.accessToken());
  if (signal.aborted) throw new RetryableSyncError("account sync request timed out");
  if (!own) throw new PushNamespaceChangedError("account sync does not match the signed-in account");
}

/** Push local events through the signed-in user's anon client. The first
 * account push includes the complete local log so GitHub-era events coexist. */
export async function pushSupabase(options: SyncOptions): Promise<void> {
  const userId = options.userId;
  const check = accountFence(options);
  const dispatch = options.kind === "installed" ? installedDispatch(options, check) : undefined;
  check();
  const storage = browserStorage(options.storage);
  const pause = accountPushPause(options);
  if (pause) throw pause;
  const now = options.clockMs ?? Date.now;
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
  check();

  // JSONB inserts whitespace after member separators and renders numbers
  // without exponents. Leave headroom and fall back to splitting if needed.
  const encoder = new TextEncoder();
  const byteBudget = Math.floor(MAX_SYNC_BODY_BYTES * 0.75);

  const installed = options.kind === "installed" ? options : undefined;
  const held = installed?.held ?? new Set<string>();
  // Legacy "synced" can mean GitHub. Only this binding's receipts let us
  // skip a raw row while the durable checkpoint is pinned behind a hold.
  const confirmed = installed?.confirmed ?? new Set<string>();
  let incomplete = false;
  function hold(id: string, reason: ErrorCode) {
    incomplete = true;
    held.add(id);
    installed?.onHeld?.(reason);
  }

  async function send(deviceId: string, batch: WireEvent[]): Promise<void> {
    // Replaces the batch itself: the call, a refused index and markSynced must
    // all speak of the same records.
    batch = batch.filter((event) => !isHeldKind(event.type));
    if (batch.length === 0) return;
    check();
    try {
      if (options.kind === "installed") {
        await sendInstalled(dispatch!, deviceId, batch);
      } else {
        let tries = 0;
        await retryRemote(async (signal) => {
          const retry = tries++ > 0;
          check();
          const token = await options.accessToken?.();
          // The wait above can outlive this try or the account.
          if (signal.aborted) throw new RetryableSyncError("account sync request timed out");
          check();
          if (options.accessToken && !token) {
            throw new PushNamespaceChangedError("account sync does not match the signed-in account");
          }
          const call = options.client.rpc(REPORT_SYNC_INGEST_RPC, {
            p_instance: options.instance,
            p_device_id: deviceId,
            p_events: batch,
            p_report_protocol: REPORT_SYNC_PROTOCOL,
          });
          // The call's own header wins over the client's current session (supabase-js fetchWithAuth).
          const request = token ? call.setHeader("Authorization", `Bearer ${token}`) : call;
          const { data, error, status } = await signalRequest(request, signal);
          check();
          if (retry) await checkRetrySession(options, signal);
          check();
          if (!error) {
            // The ingest function returns the inserted row count. An empty 404
            // is normalized by postgrest-js to status 204 with no data and no
            // error, and an empty 200 or null body carries no count either:
            // never mark records sent without the server's own number.
            if (typeof data === "number" && Number.isInteger(data) && data >= 0) return;
            throw new SyncHttpError(
              `account sync push failed (HTTP ${status}): ingest answer had no count`,
              typeof status === "number" ? status : 200,
              false
            );
          }
          const updateRequired = asReportUpdateRequired(error, REPORT_SYNC_INGEST_RPC);
          if (updateRequired) throw updateRequired;
          const failure = databaseError("push", error, status, now());
          if (failure instanceof SyncBudgetPausedError) {
            const key = pauseKeyFor(options);
            const persisted = writeStorage(storage, key, String(failure.until));
            if (failure.elapsedDeadline !== undefined) {
              budgetPauses.set(key, { until: failure.until, elapsed: failure.elapsedDeadline, persisted });
            }
          }
          throw failure;
        }, deadlineMs);
      }
    } catch (error) {
      check();
      if (error instanceof InstalledFailure) {
        if (error.code === "too-large" && batch.length > 1) {
          const half = Math.floor(batch.length / 2);
          await send(deviceId, batch.slice(0, half));
          check();
          await send(deviceId, batch.slice(half));
          return;
        }
        const index = error.code === "too-large" ? 0 : error.index;
        if (index === undefined || !batch[index]) throw error;
        hold(batch[index].id, error.code);
        await send(deviceId, batch.filter((_, i) => i !== index));
        return;
      }
      if (!(error instanceof EventRejectedError)) throw error;
      const index = error.index;
      if (index !== null && index >= batch.length) throw error;
      if (index !== null || batch.length === 1) {
        const rejected = batch[index ?? 0];
        // An older server doesn't know the grammar records yet: hold the kind
        // back instead of parking its records one by one.
        if (index !== null && GUIDED_RECORD_TYPES.has(rejected.type) && UNKNOWN_TYPE_RE.test(error.reason)) {
          holdGuidedKind(rejected.type);
          await send(deviceId, batch.filter((event) => event.type !== rejected.type));
          return;
        }
        check();
        await quarantineEvents([rejected.id], error.reason, userId);
        check();
        options.onQuarantine?.([{ id: rejected.id, reason: error.reason }]);
        const remaining = batch.filter((event) => event !== rejected);
        if (remaining.length) await send(deviceId, remaining);
      } else {
        const half = Math.floor(batch.length / 2);
        await send(deviceId, batch.slice(0, half));
        await send(deviceId, batch.slice(half));
      }
      return;
    }
    check();
    await markSynced(batch.map(({ id }) => id), userId);
    check();
    if (installed && needsInitialUpload) for (const { id } of batch) confirmed.add(id);
  }

  async function pushEvents(events: AnyEvent[]): Promise<void> {
    const payloadsByDevice = new Map<string, WireEvent[]>();
    const ready = installed ? events.filter(event => {
      if (event.quarantined || prohibited(event)) return false;
      if (event.synced && confirmed.has(event.id)) return false;
      if (held.has(event.id)) {
        incomplete = true;
        return false;
      }
      if (!awaitsPush({ ...event, synced: false }, undefined, true)) {
        hold(event.id, "unsupported");
        return false;
      }
      return true;
    }) : filterGuidedPointEventsForPush(events, GUIDED_POINT_EVENTS_SYNC_ENABLED)
      .filter(event => !event.quarantined);
    const wire = installed ? ready.flatMap(event => {
      // A Reader retract can grow past the limit during sanitation. Isolate
      // that ID rather than blocking all later progress in this raw page.
      try {
        return toWireBatch([event], reportHistory);
      } catch {
        hold(event.id, "invalid-event");
        return [];
      }
    }) : toWireBatch(ready, reportHistory);
    for (const payload of wire) {
      if (installed) {
        const rejection = installedRejection(payload, options.nowMs);
        if (rejection) {
          hold(payload.id, rejection);
          continue;
        }
      }
      const byDevice = payloadsByDevice.get(payload.device) ?? [];
      byDevice.push(payload);
      payloadsByDevice.set(payload.device, byDevice);
    }

    for (const [deviceId, payloads] of payloadsByDevice) {
      let batch: WireEvent[] = [];
      let bytes = 2;
      let jsonbBytes = 2;
      for (const payload of payloads) {
        const text = JSON.stringify(payload);
        const size = encoder.encode(text).length + 2;
        // Upper bound including PostgreSQL separator spaces and expansion of
        // scientific notation. Exclude string contents from both counts.
        let expanded = size;
        if (installed) {
          const structure = text.replace(/"(?:[^"\\]|\\.)*"/g, "");
          expanded += structure.match(/[,:]/g)?.length ?? 0;
          for (const match of structure.matchAll(/e([+-]?\d+)/gi)) expanded += Math.abs(Number(match[1]));
        }
        if (batch.length && (batch.length === (installed ? 100 : MAX_SYNC_EVENTS) ||
            bytes + size > byteBudget || (installed && jsonbBytes + expanded > MAX_SYNC_BODY_BYTES))) {
          await send(deviceId, batch);
          check();
          batch = [];
          bytes = jsonbBytes = 2;
        }
        jsonbBytes += expanded;
        batch.push(payload);
        bytes += size;
      }
      if (batch.length) await send(deviceId, batch);
      check();
    }
  }

  // Pending answers get the first calls, before any already-synced archive.
  if (!needsInitialUpload || installed) {
    check();
    const events = await loadUnsynced();
    check();
    await pushEvents(events);
    if (!needsInitialUpload) return;
    check();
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

  check();
  const total = await countRawEvents();
  check();
  options.onMigrationProgress?.(Math.min(completed, total), total);
  while (true) {
    check();
    const events = await loadRawBatch(afterId, MAX_SYNC_EVENTS);
    check();
    if (events.length === 0) break;
    await pushEvents(events);
    check();
    afterId = events[events.length - 1].id;
    completed = Math.min(total, completed + events.length);
    if (!incomplete) writeStorage(storage, checkpointKey, JSON.stringify({ afterId, completed }));
    options.onMigrationProgress?.(completed, total);
  }
  check();
  if (installed) {
    // IDs inserted behind the raw cursor during migration still need receipts.
    const pending = await loadUnsynced();
    check();
    await pushEvents(pending);
    check();
  }
  if (!incomplete && writeStorage(storage, initialUploadKey, 'done')) confirmed.clear();
}

// Legacy deferred rows are migrated on the first successful page commit.
const DEFERRED_KEY_PREFIX = "polku-sync-deferred-events";
class DeferredPullRow extends Error {}

function readDeferred(storage: StorageLike | null, key: string): DeferredSyncEvent[] {
  try {
    const parsed = JSON.parse(readStorage(storage, key) ?? "[]") as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is DeferredSyncEvent =>
          Boolean(entry) && typeof entry === "object" &&
          typeof (entry as DeferredSyncEvent).device === "string" &&
          typeof (entry as DeferredSyncEvent).ulid === "string")
      : [];
  } catch {
    return [];
  }
}

function revalidateDeferred(entry: DeferredSyncEvent): WireEvent | undefined {
  const validation = validateSyncPayload(
    JSON.stringify({ device: entry.device, events: [clampLegacyGrammarResponseMs(entry.payload)] }), Infinity
  );
  if (validation.ok && validation.body.events[0]?.id === entry.ulid) return validation.body.events[0];
}

function validatedWireEvent(
  row: EventRow,
  options: Pick<SupabaseSyncOptions, "userId" | "instance">,
  cursor: string,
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
    JSON.stringify({ device: row.device_id, events: [clampLegacyGrammarResponseMs(row.payload)] }),
    // The ingest RPC already checked the timestamp against server time.
    Infinity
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
export async function pullSupabase(options: SyncOptions): Promise<PullSliceResult> {
  const userId = options.userId;
  const check = accountFence(options);
  const dispatch = options.kind === "installed" ? installedDispatch(options, check) : undefined;
  check();
  const storage = browserStorage(options.storage);
  // Start legacy stores from zero once: their localStorage cursor could
  // have advanced past lost or evicted deferred rows.
  const storedCursor = await readSyncCursor(userId, options.instance);
  check();
  let cursor = storedCursor ?? "0";
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const pageBudget = Math.max(1, options.pullPageBudget ?? DEFAULT_PULL_PAGE_BUDGET);
  const timeBudgetMs = Math.max(1, options.pullTimeBudgetMs ?? DEFAULT_PULL_TIME_BUDGET_MS);
  const clockMs = options.clockMs ?? Date.now;
  const startedAt = clockMs();
  let pages = 0;
  let replayed = false;
  const deferredKey = scopedKey(DEFERRED_KEY_PREFIX, userId, options.instance);

  while (true) {
    check();
    const page = dispatch ? await readInstalled(dispatch, cursor) : undefined;
    check();
    let tries = 0;
    const { data } = options.kind === "installed" ? { data: page?.rows } : await retryRemote(async (signal) => {
      check();
      const retry = tries++ > 0;
      if (retry) await checkRetrySession(options, signal);
      // Check on every attempt: a switch during a retry delay must not send
      // the captured account's cursor under the new namespace.
      check();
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
      check();
      if (retry) await checkRetrySession(options, signal);
      check();
      if (result.error) {
        // A protocol/server refusal is deterministic: surface the typed
        // nonretryable error before any generic retryable mapping.
        const updateRequired = asReportUpdateRequired(result.error, REPORT_SYNC_PULL_RPC);
        if (updateRequired) throw updateRequired;
        throw databaseError("pull", result.error, result.status);
      }
      return result;
    }, deadlineMs, clockMs, startedAt + timeBudgetMs, options.pullAttempts);

    // The account may have switched while the page was in flight. Abort
    // before replaying, importing, invalidating, or persisting anything.
    check();
    if (!Array.isArray(data)) throw new Error("invalid pulled event page");
    if (data.length > MAX_SYNC_EVENTS) throw new Error("invalid pulled event page size");

    const rows = data as EventRow[];
    const pulled: WireEvent[] = [];
    const deferred: DeferredSyncEvent[] = [];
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
        pulled.push(validatedWireEvent(row, { userId, instance: options.instance }, cursor));
      } catch (error) {
        // Scope and row-identity failures still abort: they mean the query or
        // RLS is wrong, not that one event is newer than this app.
        if (!(error instanceof DeferredPullRow)) throw error;
        deferred.push({ device: row.device_id, ulid: row.event_ulid, payload: row.payload, reason: error.message });
      }
    }

    // Page by append-only server identity so late arrivals are never skipped.
    // The event store replays by the ingest-validated event timestamp and ULID.
    if (page) lastId = page.through;
    check();
    const inserted = await commitSyncPage(
      userId, options.instance, lastId, pulled, deferred,
      replayed ? undefined : (entry) => {
        const event = revalidateDeferred(entry);
        return event && dispatch && prohibited(event) ? undefined : event;
      },
      replayed || storedCursor !== undefined ? undefined : readDeferred(storage, deferredKey),
    );
    check();
    replayed = true;
    if (inserted > 0) invalidate();
    if (!page && rows.length === 0) return { caughtUp: true, pages };
    cursor = lastId;
    pages += 1;
    if (page ? !page.more : rows.length < MAX_SYNC_EVENTS) return { caughtUp: true, pages };
    if (pages >= pageBudget || clockMs() - startedAt >= timeBudgetMs) {
      return { caughtUp: false, pages };
    }
  }
}
