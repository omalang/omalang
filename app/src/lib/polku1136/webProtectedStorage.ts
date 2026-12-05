import { openDB } from "idb";
import {
  DELETION_JOURNAL_KEY,
  type DeletionJournalEntry,
  type DeletionState,
  type JournalRead,
  type ProtectedStoragePort,
  type StrictJournalPort,
} from "./deletionJournal";

const STORE_NAME = "kv";

function unavailable(): Promise<never> {
  return Promise.reject(new Error("protected storage unavailable"));
}

/** The part of an idb connection the proof store uses. */
export interface ProofDatabase {
  get(storeName: string, key: string): Promise<unknown>;
  put(storeName: string, value: string, key: string): Promise<unknown>;
  delete(storeName: string, key: string): Promise<void>;
  close(): void;
}

export interface ProofUpgradeTarget {
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string): unknown;
}

export interface ProofOpenCallbacks {
  upgrade(db: ProofUpgradeTarget): void;
  /** Another connection (for example Start fresh's deleteDatabase) waits for this one. */
  blocking(): void;
  /** The browser closed the connection abnormally. */
  terminated(): void;
}

export type ProofOpen = (
  name: string,
  version: number,
  callbacks: ProofOpenCallbacks
) => Promise<ProofDatabase>;

export interface WebProtectedStorageOptions {
  open?: ProofOpen;
  hasIndexedDB?: boolean;
}

const idbOpen: ProofOpen = (name, version, callbacks) =>
  openDB(name, version, {
    upgrade: (db) => callbacks.upgrade(db),
    blocking: () => callbacks.blocking(),
    terminated: () => callbacks.terminated(),
  });

/**
 * The web proof store. The database opens lazily on first use and the
 * connection is cached; it closes itself when another connection is blocked
 * on it (R18: Start fresh can then delete it), and the next use reopens.
 */
export function createWebProtectedStorage(
  dbName = "polku-deletion-proof",
  opts: WebProtectedStorageOptions = {}
): ProtectedStoragePort {
  const hasIndexedDB =
    opts.hasIndexedDB ?? typeof globalThis.indexedDB !== "undefined";
  if (!hasIndexedDB) {
    return {
      kind: "web-indexeddb",
      put: unavailable,
      get: unavailable,
      remove: unavailable,
    };
  }

  const open = opts.open ?? idbOpen;
  let cached: Promise<ProofDatabase> | null = null;

  function connection(): Promise<ProofDatabase> {
    if (cached !== null) return cached;
    let connected: ProofDatabase | null = null;
    const attempt: Promise<ProofDatabase> = open(dbName, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      },
      blocking() {
        if (cached === attempt) cached = null;
        if (connected !== null) {
          try {
            connected.close();
          } catch {
            // already closed
          }
        } else {
          void attempt.then(
            (db) => db.close(),
            () => undefined
          );
        }
      },
      terminated() {
        if (cached === attempt) cached = null;
      },
    }).then((db) => {
      connected = db;
      return db;
    });
    cached = attempt;
    attempt.catch(() => {
      if (cached === attempt) cached = null;
    });
    return attempt;
  }

  return {
    kind: "web-indexeddb",
    async put(key, value) {
      const db = await connection();
      await db.put(STORE_NAME, value, key);
    },
    async get(key) {
      const db = await connection();
      const value = await db.get(STORE_NAME, key);
      return typeof value === "string" ? value : null;
    },
    async remove(key) {
      const db = await connection();
      await db.delete(STORE_NAME, key);
    },
  };
}

const DELETION_STATES: ReadonlySet<string> = new Set<DeletionState>([
  "prepared",
  "sent",
  "deleted",
  "in-progress",
  "retryable",
  "failed",
  "outcome-unknown",
  "status-expired",
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isJournalEntry(value: unknown): value is DeletionJournalEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v.operationId === "string" &&
    typeof v.backendId === "string" &&
    isFiniteNumber(v.createdAt) &&
    isFiniteNumber(v.updatedAt) &&
    typeof v.state === "string" &&
    DELETION_STATES.has(v.state) &&
    (!("accountId" in v) || typeof v.accountId === "string") &&
    (!("localCleanup" in v) || v.localCleanup === "pending")
  );
}

/**
 * The journal in localStorage. Without an argument each method resolves
 * globalThis.localStorage itself, inside its own try, so construction never
 * touches storage (R14).
 */
export function createLocalStorageJournal(storage?: Storage): StrictJournalPort {
  const target = (): Storage => storage ?? globalThis.localStorage;
  return {
    async read() {
      try {
        const raw = target().getItem(DELETION_JOURNAL_KEY);
        if (raw === null) return null;
        return JSON.parse(raw) as DeletionJournalEntry;
      } catch {
        return null;
      }
    },
    async readStrict(): Promise<JournalRead> {
      const raw = target().getItem(DELETION_JOURNAL_KEY);
      if (raw === null) return { kind: "empty" };
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { kind: "unreadable" };
      }
      return isJournalEntry(parsed)
        ? { kind: "entry", entry: parsed }
        : { kind: "unreadable" };
    },
    async write(entry) {
      target().setItem(DELETION_JOURNAL_KEY, JSON.stringify(entry));
    },
    async clear() {
      target().removeItem(DELETION_JOURNAL_KEY);
    },
  };
}
