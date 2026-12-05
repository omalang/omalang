/**
 * X6d: one serialized recovery controller.
 *
 * Every flow entry point (deletionFlow.ts) runs inside one lock: the
 * cross-tab Web Lock `polku.deletion.v1` in the app, or a memory lock in
 * tests. The Settings row and the recovery panel go through the same
 * controller, so their actions never overlap (the Row's and the panel's
 * `busy` are separate, AccountSettingsRow.tsx `busy`).
 *
 * Availability (X6 'Configuration'):
 * - off: readDeletionCapability is null. No action, no panel, no storage.
 * - unsupported: configured, but navigator.locks.request is missing.
 * - ready: configured, with Web Locks.
 * There is no delete_own_account path in any state.
 */
import { finishDeletedAccountLocally, getDeletionSession } from "@/lib/account";
import {
  readDeletionCapability,
  type DeletionCapability,
  type DeletionCapabilityEnv,
} from "./deletionCapability";
import { createFetchDeletionEndpoint } from "./deletionEndpoint";
import {
  checkStatus,
  dismissFinal,
  loadRecovery,
  submitDeletion,
  type DeletionFlowDeps,
  type FlowResult,
  type Notice,
  type RecoveryView,
} from "./deletionFlow";
import {
  hasPendingLocalCleanup,
  type ProtectedStoragePort,
  type StrictJournalPort,
} from "./deletionJournal";
import {
  createLocalStorageJournal,
  createWebProtectedStorage,
} from "./webProtectedStorage";

export const DELETION_LOCK_NAME = "polku.deletion.v1";

// ---------------------------------------------------------------- lock ports

export interface DeletionLockPort {
  run<T>(task: () => Promise<T>): Promise<T>;
}

/** A promise chain: tasks run one after another, a rejection does not break the chain. */
export function createMemoryLock(): DeletionLockPort {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const next = tail.then(() => task());
      tail = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
  };
}

interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

type LockNavigator =
  | { locks?: Partial<LockManagerLike> | null }
  | null
  | undefined;

/** The cross-tab Web Lock, or null when navigator.locks.request is missing. */
export function createWebLock(
  nav: LockNavigator = (globalThis as { navigator?: LockNavigator }).navigator
): DeletionLockPort | null {
  const locks = nav?.locks;
  if (!locks || typeof locks.request !== "function") return null;
  const manager = locks as LockManagerLike;
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      return manager.request<T>(DELETION_LOCK_NAME, () => task());
    },
  };
}

// ---------------------------------------------------------------- controller

export type RecoveryBusy = "load" | "check" | "submit" | "dismiss";

export interface RecoverySnapshot {
  readonly view: RecoveryView;
  readonly notice: Notice;
  readonly busy: RecoveryBusy | null;
}

export interface DeletionRecovery {
  subscribe(listener: () => void): () => void;
  getSnapshot(): RecoverySnapshot;
  /** loadRecovery, then one checkStatus when pending, autoCheck and online. */
  load(options: { autoCheck: boolean }): Promise<FlowResult>;
  check(): Promise<FlowResult>;
  dismiss(): Promise<FlowResult>;
  /** load({ autoCheck: false }): replays an owed local cleanup. */
  retryCleanup(): Promise<FlowResult>;
  /** The session is read only inside the flow, inside the lock (R11). */
  submit(expectedAccountId: string): Promise<FlowResult>;
}

const NONE_VIEW: RecoveryView = { kind: "none" };

function sameView(a: RecoveryView, b: RecoveryView): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export function createDeletionRecovery({
  deps,
  lock,
}: {
  deps: DeletionFlowDeps;
  lock: DeletionLockPort;
}): DeletionRecovery {
  let snapshot: RecoverySnapshot = { view: NONE_VIEW, notice: null, busy: null };
  const listeners = new Set<() => void>();
  let queued = 0;

  function update(patch: Partial<RecoverySnapshot>): void {
    const view = patch.view ?? snapshot.view;
    const notice = "notice" in patch ? (patch.notice ?? null) : snapshot.notice;
    const busy = "busy" in patch ? (patch.busy ?? null) : snapshot.busy;
    const viewSame = sameView(view, snapshot.view);
    if (viewSame && notice === snapshot.notice && busy === snapshot.busy) return;
    snapshot = { view: viewSame ? snapshot.view : view, notice, busy };
    for (const listener of [...listeners]) listener();
  }

  function apply(result: FlowResult): void {
    update({ view: result.view, notice: result.notice });
  }

  async function enqueue(
    kind: RecoveryBusy,
    task: () => Promise<FlowResult>
  ): Promise<FlowResult> {
    queued += 1;
    if (snapshot.busy === null) update({ busy: kind });
    try {
      return await lock.run(async () => {
        update({ busy: kind });
        const result = await task();
        // Applied inside the lock, so results apply in queue order.
        apply(result);
        return result;
      });
    } finally {
      queued -= 1;
      if (queued === 0) update({ busy: null });
    }
  }

  function load({ autoCheck }: { autoCheck: boolean }): Promise<FlowResult> {
    return enqueue("load", async () => {
      const loaded = await loadRecovery(deps);
      if (!(autoCheck && loaded.view.kind === "pending" && deps.isOnline())) {
        return loaded;
      }
      apply(loaded);
      update({ busy: "check" });
      return checkStatus(deps);
    });
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    load,
    check: () => enqueue("check", () => checkStatus(deps)),
    dismiss: () => enqueue("dismiss", () => dismissFinal(deps)),
    retryCleanup: () => load({ autoCheck: false }),
    submit: (expectedAccountId) =>
      enqueue("submit", () => submitDeletion(deps, expectedAccountId)),
  };
}

// ---------------------------------------------------- errors and availability

export type DeletionStartErrorCode = "confirmation_mismatch" | "deletion_unavailable";

export class DeletionStartError extends Error {
  readonly code: DeletionStartErrorCode;

  constructor(code: DeletionStartErrorCode) {
    super(
      code === "confirmation_mismatch"
        ? "deletion confirmation does not match"
        : "account deletion is unavailable"
    );
    this.name = "DeletionStartError";
    this.code = code;
  }
}

export type DeletionAvailability =
  | { kind: "off" }
  | { kind: "unsupported" }
  | { kind: "ready"; recovery: DeletionRecovery };

const controllers = new Map<string, DeletionRecovery>();

/** Test seam: forget the module-level controllers. */
export function resetDeletionRecoveryCacheForTests(): void {
  controllers.clear();
}

function isOnline(): boolean {
  const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
  return nav?.onLine !== false;
}

/**
 * The production ports. Nothing here touches storage: the proof store and
 * the journal are created on first use, and the journal resolves
 * localStorage inside each call (R14). This is the only place that picks
 * the protected-storage adapter (Tauri seam).
 */
function buildDeps(capability: DeletionCapability): DeletionFlowDeps {
  let proofStore: ProtectedStoragePort | null = null;
  const proofs = (): ProtectedStoragePort =>
    (proofStore ??= createWebProtectedStorage());
  let journalPort: StrictJournalPort | null = null;
  const journal = (): StrictJournalPort =>
    (journalPort ??= createLocalStorageJournal());

  return {
    storage: {
      kind: "web-indexeddb",
      put: (key, value) => proofs().put(key, value),
      get: (key) => proofs().get(key),
      remove: (key) => proofs().remove(key),
    },
    journal: {
      read: () => journal().read(),
      readStrict: () => journal().readStrict(),
      write: (entry) => journal().write(entry),
      clear: () => journal().clear(),
    },
    endpoint: createFetchDeletionEndpoint({
      url: capability.url,
      anonKey: capability.anonKey,
    }),
    backendId: capability.backendId,
    now: () => Date.now(),
    isOnline,
    getSession: () => getDeletionSession(),
    finishLocalDeletion: (accountId) => finishDeletedAccountLocally(accountId),
  };
}

export function getDeletionAvailability(
  env?: DeletionCapabilityEnv
): DeletionAvailability {
  const capability = readDeletionCapability(env);
  if (capability === null) return { kind: "off" };
  const lock = createWebLock();
  if (lock === null) return { kind: "unsupported" };
  let recovery = controllers.get(capability.backendId);
  if (recovery === undefined) {
    recovery = createDeletionRecovery({ deps: buildDeps(capability), lock });
    controllers.set(capability.backendId, recovery);
  }
  return { kind: "ready", recovery };
}

// ------------------------------------------------- entry points used by the UI

export interface DeletionAccount {
  id: string;
  username: string;
}

/** Both checks run before any storage access or request. */
export async function startAccountDeletion(
  availability: DeletionAvailability | null,
  account: DeletionAccount,
  confirmation: string
): Promise<FlowResult> {
  if (confirmation !== account.username) {
    throw new DeletionStartError("confirmation_mismatch");
  }
  if (availability === null || availability.kind !== "ready") {
    throw new DeletionStartError("deletion_unavailable");
  }
  return availability.recovery.submit(account.id);
}

/** undefined unless ready, so the Row renders no Delete button. */
export function deletionActionFor(
  availability: DeletionAvailability | null,
  account: DeletionAccount,
  onDeleted: () => void | Promise<void>
): ((confirmation: string) => Promise<void>) | undefined {
  if (availability === null || availability.kind !== "ready") return undefined;
  return async (confirmation: string) => {
    const result = await startAccountDeletion(availability, account, confirmation);
    if (
      result.view.kind === "final" &&
      result.view.state === "deleted" &&
      result.notice === null
    ) {
      await onDeleted();
    }
  };
}

export interface ReplayOptions {
  getStorage?: () => Pick<Storage, "getItem">;
  getAvailability?: () => DeletionAvailability;
}

/** Boot replay: only when the journal records an owed local cleanup. */
export async function replayDeletionCleanupIfOwed({
  getStorage = () => globalThis.localStorage,
  getAvailability = () => getDeletionAvailability(),
}: ReplayOptions = {}): Promise<void> {
  try {
    if (!hasPendingLocalCleanup(getStorage())) return;
    const availability = getAvailability();
    // Off or foreign configuration: the obligation stays in place.
    if (availability.kind !== "ready") return;
    await availability.recovery.load({ autoCheck: false });
  } catch {
    // Boot must never fail on the replay.
  }
}
