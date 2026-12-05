/**
 * X6c: the account-deletion flow.
 *
 * PRECONDITION: every export runs inside the X6d cross-tab Web Lock
 * `polku.deletion.v1`, so actions from app tabs never overlap. The guards in
 * mutate (re-read, identity check, terminal precedence) are best-effort
 * against writers outside that lock: Start fresh in another tab or a manual
 * DevTools edit. localStorage has no compare-and-swap, so an outside write
 * landing between the re-read and the write can be lost (accepted, Sol
 * EXCEPTION).
 *
 * The exports do not reject for storage, session, endpoint or cleanup
 * failures; those become notices. A `stale` mutation stops the action, which
 * returns currentView with `record-changed`.
 */
import type { DeletionEndpoint, StatusResult } from "./deletionEndpoint";
import {
  PROOF_MAX_AGE_MS,
  deletionProofKey,
  isTerminalDeletionState,
  prepareDeletion,
  type DeletionJournalEntry,
  type DeletionState,
  type JournalPort,
  type JournalRead,
  type ProtectedStoragePort,
  type StrictJournalPort,
} from "./deletionJournal";

export type Mutation = "written" | "stale" | "storage-error";

export interface DeletionSession {
  accountId: string;
  accessToken: string;
}

export interface DeletionFlowDeps {
  storage: ProtectedStoragePort;
  journal: StrictJournalPort;
  endpoint: DeletionEndpoint;
  backendId: string;
  now(): number;
  isOnline(): boolean;
  getSession(): Promise<DeletionSession | null>;
  finishLocalDeletion(accountId: string): Promise<void>;
}

export type PendingState =
  | "prepared"
  | "sent"
  | "in-progress"
  | "retryable"
  | "outcome-unknown";

export type RecoveryView =
  | { kind: "none" }
  | { kind: "pending"; state: PendingState; accountId: string | null }
  | {
      kind: "final";
      state: "deleted" | "failed" | "status-expired";
      cleanupOwed: boolean;
    };

export type Notice =
  | "record-changed"
  | "record-unavailable"
  | "record-unreadable"
  | "local-cleanup-failed"
  | "account-unconfirmed"
  | "not-sent-storage"
  | "offline-submit"
  | "offline-check"
  | "rate-limited"
  | "check-unavailable"
  | "other-account-pending"
  | "other-backend-record"
  | null;

export interface FlowResult {
  view: RecoveryView;
  notice: Notice;
}

type RaisedNotice = Exclude<Notice, null>;

const NOTICE_ORDER: readonly RaisedNotice[] = [
  "record-changed",
  "record-unavailable",
  "record-unreadable",
  "local-cleanup-failed",
  "account-unconfirmed",
  "not-sent-storage",
  "offline-submit",
  "offline-check",
  "rate-limited",
  "check-unavailable",
  "other-account-pending",
  "other-backend-record",
];

/** Keeps the first raised notice in NOTICE_ORDER. */
class NoticeSink {
  private value: RaisedNotice | null = null;

  raise(notice: RaisedNotice): void {
    if (
      this.value === null ||
      NOTICE_ORDER.indexOf(notice) < NOTICE_ORDER.indexOf(this.value)
    ) {
      this.value = notice;
    }
  }

  get notice(): Notice {
    return this.value;
  }
}

class StaleStop extends Error {
  constructor() {
    super("deletion journal changed");
  }
}

interface Identity {
  readonly operationId: string;
  readonly backendId: string;
}

interface OperationContext extends Identity {
  readonly proof: string;
  readonly accountId: string | undefined;
  state: PendingState;
}

export interface JournalPatch {
  state?: DeletionState;
  /** `null` drops the field. */
  localCleanup?: "pending" | null;
}

export type JournalChange =
  | { write: JournalPatch }
  | { removeProof: true }
  | { clear: true };

type FlowOutcome =
  | "deleted"
  | "failed"
  | "in-progress"
  | "retryable"
  | "outcome-unknown"
  | "rate-limited"
  | "unavailable";

const NONE: RecoveryView = { kind: "none" };

function pendingView(
  state: PendingState,
  accountId: string | undefined | null
): RecoveryView {
  return { kind: "pending", state, accountId: accountId ?? null };
}

function finalView(state: DeletionState, cleanupOwed: boolean): RecoveryView {
  return {
    kind: "final",
    state: state as "deleted" | "failed" | "status-expired",
    cleanupOwed,
  };
}

function viewOf(entry: DeletionJournalEntry): RecoveryView {
  return isTerminalDeletionState(entry.state)
    ? finalView(entry.state, entry.localCleanup === "pending")
    : pendingView(entry.state as PendingState, entry.accountId);
}

function idOf(entry: DeletionJournalEntry): Identity {
  return { operationId: entry.operationId, backendId: entry.backendId };
}

function isExpired(deps: DeletionFlowDeps, entry: DeletionJournalEntry): boolean {
  return (
    !isTerminalDeletionState(entry.state) &&
    deps.now() - entry.createdAt > PROOF_MAX_AGE_MS
  );
}

/**
 * The one mutation convention. Never throws: re-reads the journal strictly,
 * refuses (`stale`) when the record is no longer this operation, when a state
 * write would overwrite a terminal state, or when a clear would drop a
 * non-terminal record; otherwise performs the change.
 */
export async function mutate(
  deps: DeletionFlowDeps,
  ctx: Identity,
  change: JournalChange
): Promise<Mutation> {
  let read: JournalRead;
  try {
    read = await deps.journal.readStrict();
  } catch {
    return "storage-error";
  }
  if (
    read.kind !== "entry" ||
    read.entry.operationId !== ctx.operationId ||
    read.entry.backendId !== ctx.backendId
  ) {
    return "stale";
  }
  const entry = read.entry;
  const terminal = isTerminalDeletionState(entry.state);
  if ("write" in change && change.write.state !== undefined && terminal) {
    return "stale";
  }
  if ("clear" in change && !terminal) return "stale";

  try {
    if ("write" in change) {
      const { localCleanup: patchFlag, ...rest } = change.write;
      const flag = "localCleanup" in change.write ? patchFlag : entry.localCleanup;
      const merged: DeletionJournalEntry = {
        ...entry,
        ...rest,
        updatedAt: deps.now(),
      };
      const { localCleanup: _dropped, ...plain } = merged;
      const next: DeletionJournalEntry =
        flag === "pending" ? { ...plain, localCleanup: "pending" } : plain;
      await deps.journal.write(next);
    } else if ("removeProof" in change) {
      await deps.storage.remove(deletionProofKey(ctx.operationId));
    } else {
      await deps.journal.clear();
    }
  } catch {
    return "storage-error";
  }
  return "written";
}

async function mutateOrStop(
  deps: DeletionFlowDeps,
  ctx: Identity,
  change: JournalChange
): Promise<"written" | "storage-error"> {
  const result = await mutate(deps, ctx, change);
  if (result === "stale") throw new StaleStop();
  return result;
}

/** A strict read that never mutates; only a same-backend entry is shown. */
async function currentView(deps: DeletionFlowDeps): Promise<RecoveryView> {
  try {
    const read = await deps.journal.readStrict();
    if (read.kind === "entry" && read.entry.backendId === deps.backendId) {
      return viewOf(read.entry);
    }
  } catch {
    // shown as none
  }
  return NONE;
}

async function run(
  deps: DeletionFlowDeps,
  body: (notices: NoticeSink) => Promise<RecoveryView>
): Promise<FlowResult> {
  const notices = new NoticeSink();
  try {
    const view = await body(notices);
    return { view, notice: notices.notice };
  } catch (error) {
    if (error instanceof StaleStop) {
      return { view: await currentView(deps), notice: "record-changed" };
    }
    throw error;
  }
}

type Slot =
  | { kind: "stop" }
  | { kind: "empty" }
  | { kind: "foreign"; entry: DeletionJournalEntry }
  | { kind: "same"; entry: DeletionJournalEntry };

async function classifySlot(deps: DeletionFlowDeps, n: NoticeSink): Promise<Slot> {
  let read: JournalRead;
  try {
    read = await deps.journal.readStrict();
  } catch {
    n.raise("record-unavailable");
    return { kind: "stop" };
  }
  if (read.kind === "unreadable") {
    n.raise("record-unreadable");
    return { kind: "stop" };
  }
  if (read.kind === "empty") return { kind: "empty" };
  if (read.entry.backendId !== deps.backendId) {
    return { kind: "foreign", entry: read.entry };
  }
  return { kind: "same", entry: read.entry };
}

/** Returns true when no cleanup is owed any more. */
async function runCleanup(
  deps: DeletionFlowDeps,
  id: Identity,
  accountId: string | undefined,
  n: NoticeSink,
  clearFlag = true
): Promise<boolean> {
  if (accountId !== undefined && accountId !== "") {
    try {
      await deps.finishLocalDeletion(accountId);
    } catch {
      n.raise("local-cleanup-failed");
      return false;
    }
  }
  // A storage-error here is silent: the replay is idempotent.
  if (clearFlag) await mutateOrStop(deps, id, { write: { localCleanup: null } });
  return true;
}

async function expire(
  deps: DeletionFlowDeps,
  entry: DeletionJournalEntry,
  n: NoticeSink
): Promise<RecoveryView> {
  const id = idOf(entry);
  const written = await mutateOrStop(deps, id, { write: { state: "status-expired" } });
  if (written === "storage-error") n.raise("record-unavailable");
  // The proof must not outlive the window; removal is attempted either way.
  await mutateOrStop(deps, id, { removeProof: true });
  return finalView("status-expired", false);
}

async function settleTerminal(
  deps: DeletionFlowDeps,
  entry: DeletionJournalEntry,
  n: NoticeSink
): Promise<RecoveryView> {
  const id = idOf(entry);
  // storage-error is silent and retried on every load.
  await mutateOrStop(deps, id, { removeProof: true });
  let owed = false;
  if (entry.localCleanup === "pending") {
    owed = !(await runCleanup(deps, id, entry.accountId, n));
  }
  return finalView(entry.state, owed);
}

async function settleSame(
  deps: DeletionFlowDeps,
  entry: DeletionJournalEntry,
  n: NoticeSink
): Promise<RecoveryView> {
  if (isExpired(deps, entry)) return expire(deps, entry, n);
  if (isTerminalDeletionState(entry.state)) return settleTerminal(deps, entry, n);
  return viewOf(entry);
}

function fromStatus(result: StatusResult): FlowOutcome {
  return result === "not-found" ? "retryable" : result;
}

async function safeStatus(
  deps: DeletionFlowDeps,
  ctx: OperationContext
): Promise<StatusResult> {
  try {
    return await deps.endpoint.status({
      operationId: ctx.operationId,
      proof: ctx.proof,
    });
  } catch {
    return "unavailable";
  }
}

async function readSession(deps: DeletionFlowDeps): Promise<DeletionSession | null> {
  try {
    return await deps.getSession();
  } catch {
    return null;
  }
}

async function applyResult(
  deps: DeletionFlowDeps,
  ctx: OperationContext,
  result: FlowOutcome,
  n: NoticeSink
): Promise<RecoveryView> {
  switch (result) {
    case "deleted": {
      const owesCleanup = ctx.accountId !== undefined && ctx.accountId !== "";
      const written = await mutateOrStop(deps, ctx, {
        write: { state: "deleted", localCleanup: owesCleanup ? "pending" : undefined },
      });
      if (written === "written") {
        await mutateOrStop(deps, ctx, { removeProof: true });
        const done = owesCleanup ? await runCleanup(deps, ctx, ctx.accountId, n) : true;
        return finalView("deleted", !done);
      }
      // The server confirmed this operation: clean up anyway, keep the proof.
      // The journal stays non-terminal, so the next check re-records it.
      n.raise("record-unavailable");
      const done = owesCleanup
        ? await runCleanup(deps, ctx, ctx.accountId, n, false)
        : true;
      return finalView("deleted", !done);
    }
    case "failed": {
      const written = await mutateOrStop(deps, ctx, { write: { state: "failed" } });
      if (written === "written") {
        await mutateOrStop(deps, ctx, { removeProof: true });
      } else {
        n.raise("record-unavailable");
      }
      return finalView("failed", false);
    }
    case "in-progress":
    case "retryable":
    case "outcome-unknown": {
      const written = await mutateOrStop(deps, ctx, { write: { state: result } });
      if (written === "storage-error") n.raise("record-unavailable");
      return pendingView(result, ctx.accountId);
    }
    case "rate-limited":
      n.raise("rate-limited");
      return pendingView(ctx.state, ctx.accountId);
    case "unavailable":
      n.raise("check-unavailable");
      return pendingView(ctx.state, ctx.accountId);
  }
}

function strictView(journal: StrictJournalPort): JournalPort {
  return {
    async read() {
      const read = await journal.readStrict();
      if (read.kind === "entry") return read.entry;
      if (read.kind === "empty") return null;
      throw new Error("deletion journal unreadable");
    },
    write: (entry) => journal.write(entry),
    clear: () => journal.clear(),
  };
}

/** Boot and panel load: no request. */
export function loadRecovery(deps: DeletionFlowDeps): Promise<FlowResult> {
  return run(deps, async (n) => {
    const slot = await classifySlot(deps, n);
    if (slot.kind !== "same") return NONE;
    return settleSame(deps, slot.entry, n);
  });
}

/** One read-only status check for the pending same-backend operation. */
export function checkStatus(deps: DeletionFlowDeps): Promise<FlowResult> {
  return run(deps, async (n) => {
    const slot = await classifySlot(deps, n);
    if (slot.kind !== "same") return NONE;
    const entry = slot.entry;
    if (isTerminalDeletionState(entry.state) || isExpired(deps, entry)) {
      return settleSame(deps, entry, n);
    }
    let proof: string | null;
    try {
      proof = await deps.storage.get(deletionProofKey(entry.operationId));
    } catch {
      n.raise("record-unavailable");
      return viewOf(entry);
    }
    if (proof === null) return expire(deps, entry, n);
    if (!deps.isOnline()) {
      n.raise("offline-check");
      return viewOf(entry);
    }
    const ctx: OperationContext = {
      operationId: entry.operationId,
      backendId: entry.backendId,
      proof,
      accountId: entry.accountId,
      state: entry.state as PendingState,
    };
    return applyResult(deps, ctx, fromStatus(await safeStatus(deps, ctx)), n);
  });
}

/** Start or resume this account's deletion (R11 principal binding). */
export function submitDeletion(
  deps: DeletionFlowDeps,
  expectedAccountId: string
): Promise<FlowResult> {
  return run(deps, async (n) => {
    // 1. Principal check.
    const s1 = await readSession(deps);
    if (s1?.accountId !== expectedAccountId) {
      n.raise("account-unconfirmed");
      return currentView(deps);
    }

    // 2.-5. Slot.
    const slot = await classifySlot(deps, n);
    if (slot.kind === "stop") return NONE;
    if (slot.kind === "foreign") {
      n.raise("other-backend-record");
      return NONE;
    }
    let retry: DeletionJournalEntry | null = null;
    if (slot.kind === "same") {
      const entry = slot.entry;
      if (isExpired(deps, entry)) return expire(deps, entry, n);
      if (!isTerminalDeletionState(entry.state)) {
        if (entry.accountId !== expectedAccountId) {
          n.raise("other-account-pending");
          return viewOf(entry);
        }
        retry = entry;
      } else {
        if (entry.state === "deleted" && entry.accountId === expectedAccountId) {
          return settleTerminal(deps, entry, n);
        }
        const id = idOf(entry);
        if (entry.localCleanup === "pending") {
          if (!(await runCleanup(deps, id, entry.accountId, n))) {
            return finalView(entry.state, true);
          }
        }
        const removed = await mutateOrStop(deps, id, { removeProof: true });
        if (removed === "storage-error") {
          n.raise("not-sent-storage");
          return currentView(deps);
        }
      }
    }

    // 6. Offline: nothing is queued.
    if (!deps.isOnline()) {
      n.raise("offline-submit");
      return currentView(deps);
    }

    // 7. The operation.
    let op: OperationContext;
    if (retry !== null) {
      let proof: string | null;
      try {
        proof = await deps.storage.get(deletionProofKey(retry.operationId));
      } catch {
        n.raise("not-sent-storage");
        return viewOf(retry);
      }
      if (proof === null) return expire(deps, retry, n);
      op = {
        operationId: retry.operationId,
        backendId: retry.backendId,
        proof,
        accountId: expectedAccountId,
        state: retry.state as PendingState,
      };
    } else {
      try {
        const prepared = await prepareDeletion({
          storage: deps.storage,
          journal: strictView(deps.journal),
          backendId: deps.backendId,
          now: () => deps.now(),
          accountId: expectedAccountId,
        });
        op = {
          operationId: prepared.operationId,
          backendId: deps.backendId,
          proof: prepared.proof,
          accountId: expectedAccountId,
          state: "prepared",
        };
      } catch {
        n.raise("not-sent-storage");
        return currentView(deps);
      }
    }

    // 8. Revalidate the principal.
    const s2 = await readSession(deps);
    if (s2 === null || s2.accountId !== expectedAccountId) {
      n.raise("account-unconfirmed");
      return currentView(deps);
    }

    // 9. Mark sent; the only await between revalidation and the request.
    const marked = await mutateOrStop(deps, op, { write: { state: "sent" } });
    if (marked === "storage-error") {
      n.raise("not-sent-storage");
      return pendingView(op.state, op.accountId);
    }
    op.state = "sent";

    // 10. POST.
    let begun;
    try {
      begun = await deps.endpoint.begin({
        operationId: op.operationId,
        proof: op.proof,
        accessToken: s2.accessToken,
      });
    } catch {
      begun = "outcome-unknown" as const;
    }
    if (begun === "deleted" || begun === "in-progress" || begun === "failed") {
      return applyResult(deps, op, begun, n);
    }

    // 11. A 401 alone never confirms deletion: one follow-up status check.
    const unknown = await mutateOrStop(deps, op, {
      write: { state: "outcome-unknown" },
    });
    if (unknown === "storage-error") n.raise("record-unavailable");
    op.state = "outcome-unknown";
    if (!deps.isOnline()) {
      n.raise("offline-check");
      return pendingView("outcome-unknown", op.accountId);
    }
    return applyResult(deps, op, fromStatus(await safeStatus(deps, op)), n);
  });
}

/** Dismiss a final record: owed cleanup first, then the proof, then the record. */
export function dismissFinal(deps: DeletionFlowDeps): Promise<FlowResult> {
  return run(deps, async (n) => {
    const slot = await classifySlot(deps, n);
    if (slot.kind !== "same") return NONE;
    const entry = slot.entry;
    if (!isTerminalDeletionState(entry.state)) return viewOf(entry);
    const id = idOf(entry);
    if (entry.localCleanup === "pending") {
      if (!(await runCleanup(deps, id, entry.accountId, n))) {
        return finalView(entry.state, true);
      }
    }
    if ((await mutateOrStop(deps, id, { removeProof: true })) === "storage-error") {
      n.raise("record-unavailable");
      return finalView(entry.state, false);
    }
    if ((await mutateOrStop(deps, id, { clear: true })) === "storage-error") {
      n.raise("record-unavailable");
      return finalView(entry.state, false);
    }
    return NONE;
  });
}
