export interface ProtectedStoragePort {
  readonly kind: "web-indexeddb" | "native-secure" | "memory-test";
  put(key: string, value: string): Promise<void>;
  get(key: string): Promise<string | null>;
  remove(key: string): Promise<void>;
}

export type DeletionState =
  | "prepared"
  | "sent"
  | "deleted"
  | "in-progress"
  | "retryable"
  | "failed"
  | "outcome-unknown"
  | "status-expired";

export interface DeletionJournalEntry {
  readonly operationId: string;
  readonly backendId: string;
  readonly createdAt: number;
  readonly state: DeletionState;
  readonly updatedAt: number;
  /** The account that started this operation (X6c principal binding). */
  readonly accountId?: string;
  /** Set with a terminal `deleted` while the device still owes local cleanup. */
  readonly localCleanup?: "pending";
}

export interface JournalPort {
  read(): Promise<DeletionJournalEntry | null>;
  write(entry: DeletionJournalEntry): Promise<void>;
  clear(): Promise<void>;
}

/** A strict journal read: an unreadable slot is never mistaken for an empty one. */
export type JournalRead =
  | { kind: "empty" }
  | { kind: "entry"; entry: DeletionJournalEntry }
  | { kind: "unreadable" };

export interface StrictJournalPort extends JournalPort {
  /** Rejects when storage itself is unavailable. */
  readStrict(): Promise<JournalRead>;
}

export const DELETION_JOURNAL_KEY = "polku.deletion.journal.v1";

/** The recovery proof lasts 30 days. */
export const PROOF_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

const PROOF_PREFIX = "deletion-proof:";
const NON_TERMINAL_STATES = new Set<DeletionState>([
  "prepared",
  "sent",
  "in-progress",
  "retryable",
  "outcome-unknown",
]);
const TERMINAL_STATES = new Set<DeletionState>([
  "deleted",
  "failed",
  "status-expired",
]);

type RandomBytes = (n: number) => Uint8Array;

function proofKey(operationId: string): string {
  return PROOF_PREFIX + operationId;
}

/** The protected-storage key that holds an operation's recovery proof. */
export function deletionProofKey(operationId: string): string {
  return proofKey(operationId);
}

export function isTerminalDeletionState(state: DeletionState): boolean {
  return TERMINAL_STATES.has(state);
}

/** True when the stored journal records an owed local cleanup; false on any error. */
export function hasPendingLocalCleanup(storage: Pick<Storage, "getItem">): boolean {
  try {
    const raw = storage.getItem(DELETION_JOURNAL_KEY);
    if (raw === null) return false;
    const parsed: unknown = JSON.parse(raw);
    return (
      parsed !== null &&
      typeof parsed === "object" &&
      (parsed as { localCleanup?: unknown }).localCleanup === "pending"
    );
  } catch {
    return false;
  }
}

function defaultRandom(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function base64UrlChar(index: number): string {
  return BASE64URL_ALPHABET.charAt(index);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : undefined;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : undefined;

    out += base64UrlChar(b0 >> 2);
    out += base64UrlChar(((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4));

    if (b1 === undefined) break;

    out += base64UrlChar(((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6));

    if (b2 === undefined) break;

    out += base64UrlChar(b2 & 0x3f);
  }
  return out;
}

export function newOperation(
  random: RandomBytes = defaultRandom
): { operationId: string; proof: string } {
  return {
    operationId: bytesToBase64Url(random(16)),
    proof: bytesToBase64Url(random(32)),
  };
}

export interface PrepareDeletionDeps {
  storage: ProtectedStoragePort;
  journal: JournalPort;
  backendId: string;
  now(): number;
  random?: RandomBytes;
  accountId?: string;
}

export interface ResumeCleanupDeps {
  storage: ProtectedStoragePort;
  journal: JournalPort;
}

export interface JournalOutcomeDeps {
  storage: ProtectedStoragePort;
  journal: JournalPort;
  now(): number;
}

export async function resumeCleanup(deps: ResumeCleanupDeps): Promise<void> {
  const entry = await deps.journal.read();
  if (entry === null || !TERMINAL_STATES.has(entry.state)) return;

  const key = proofKey(entry.operationId);
  const proof = await deps.storage.get(key);
  if (proof !== null) {
    await deps.storage.remove(key);
  }
}

/**
 * Concurrent preparations from multiple tabs are not serialized here; a lost
 * recovery proof in that millisecond race is a known gap (Web Locks journal
 * guard) and is not blocking because server deletion is idempotent.
 */
export async function prepareDeletion(deps: PrepareDeletionDeps): Promise<{
  operationId: string;
  proof: string;
}> {
  const existing = await deps.journal.read();

  if (existing && TERMINAL_STATES.has(existing.state)) {
    await resumeCleanup({ storage: deps.storage, journal: deps.journal });
  } else if (
    existing &&
    existing.backendId === deps.backendId &&
    NON_TERMINAL_STATES.has(existing.state)
  ) {
    const proof = await deps.storage.get(proofKey(existing.operationId));
    if (proof === null) throw new Error("deletion proof missing");
    return { operationId: existing.operationId, proof };
  }

  const { operationId, proof } = newOperation(deps.random);
  const key = proofKey(operationId);
  const createdAt = deps.now();

  try {
    await deps.storage.put(key, proof);
    await deps.journal.write({
      operationId,
      backendId: deps.backendId,
      createdAt,
      state: "prepared",
      updatedAt: createdAt,
      ...(deps.accountId !== undefined ? { accountId: deps.accountId } : {}),
    });
  } catch {
    try {
      await deps.storage.remove(key);
    } catch {
      // best effort
    }
    throw new Error("deletion cannot start: proof could not be stored");
  }

  return { operationId, proof };
}

export async function recordOutcome(
  deps: JournalOutcomeDeps,
  state: DeletionState
): Promise<void> {
  const existing = await deps.journal.read();
  if (existing === null) throw new Error("deletion journal entry missing");

  await deps.journal.write({
    ...existing,
    state,
    updatedAt: deps.now(),
  });

  if (TERMINAL_STATES.has(state)) {
    await deps.storage.remove(proofKey(existing.operationId));
  }
}

export async function expireIfStale(
  deps: JournalOutcomeDeps,
  maxAgeMs = 30 * 24 * 3600 * 1000
): Promise<boolean> {
  const existing = await deps.journal.read();
  if (existing === null || !NON_TERMINAL_STATES.has(existing.state)) {
    return false;
  }

  const now = deps.now();
  if (now - existing.createdAt <= maxAgeMs) return false;

  await deps.journal.write({
    ...existing,
    state: "status-expired",
    updatedAt: now,
  });
  await deps.storage.remove(proofKey(existing.operationId));
  return true;
}

export function isExemptFromSignOutCleanup(key: string): boolean {
  return key === DELETION_JOURNAL_KEY || key.startsWith(PROOF_PREFIX);
}

export function createMemoryProtectedStorage(
  opts: { failPut?: boolean } = {}
): ProtectedStoragePort {
  const values = new Map<string, string>();

  return {
    kind: "memory-test",
    async put(key, value) {
      if (opts.failPut) throw new Error("protected storage unavailable");
      values.set(key, value);
    },
    async get(key) {
      return values.get(key) ?? null;
    },
    async remove(key) {
      values.delete(key);
    },
  };
}

export function createMemoryJournal(): JournalPort {
  let entry: DeletionJournalEntry | null = null;

  return {
    async read() {
      return entry;
    },
    async write(next) {
      entry = next;
    },
    async clear() {
      entry = null;
    },
  };
}
