import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { accountOwnedStorageKey, ANONYMOUS_ACCOUNT_ID } from "../localNamespace";
import { PRODUCT, type ProductId } from "../product";
import type {
  DocumentBlock,
  DocumentRevision,
  PrivateDocument,
  PrivateSentence,
  TokenOccurrence,
} from "./types";
import type { ReaderInstanceLevel } from "./knowledge";

/**
 * IndexedDB for reader documents.
 *
 * These are device/account-scoped user data, NOT synced progress events, so
 * the store is entirely separate from `language-app-events` and emits no
 * progress events (plan §3: "isolated private events"). It mirrors the
 * `events.ts` idioms: an `idb` `DBSchema`, a single memoised open promise,
 * and a versioned `upgrade` that only ever adds — never rewrites — stores.
 *
 * The database name is PRODUCT-namespaced (`polku-reader-lab` /
 * `polku-reader-ykipolku`). Lab and YKIPolku are separate deployments that
 * can share a browser profile; namespacing the DB keeps their libraries
 * apart. ACCOUNT isolation is a second axis, carried inside the DB by the
 * `ownerProfileId` on every document and the `by-owner` index — the listing
 * filters by owner so two profiles never see each other's documents.
 *
 * A `sources` store keeps the exact pasted text separate from the normalized
 * analysis records, so the whole source reconstructs byte-for-byte and
 * `originalChecksum` stays verifiable across a round-trip.
 */
export const READER_DB_VERSION = 3;

export interface StoredSource {
  documentId: string;
  text: string;
}

export interface StoredInstanceKnowledgeMark {
  id: string;
  ownerProfileId: string;
  documentId: string;
  occurrenceId: string;
  notionId?: string;
  level: ReaderInstanceLevel;
  updatedAt: string;
}

export interface StoredLemmaKnownMark {
  id: string;
  ownerProfileId: string;
  notionId: string;
  updatedAt: string;
}

export interface ReaderDBSchema extends DBSchema {
  documents: {
    key: string;
    value: PrivateDocument;
    indexes: { "by-owner": string; "by-owner-created": [string, string]; "by-owner-save": [string, string] };
  };
  revisions: {
    key: string;
    value: DocumentRevision;
    indexes: { "by-document": string };
  };
  blocks: {
    key: string;
    value: DocumentBlock;
    indexes: { "by-revision": string };
  };
  sentences: {
    key: string;
    value: PrivateSentence;
    indexes: { "by-revision": string };
  };
  occurrences: {
    key: string;
    value: TokenOccurrence;
    indexes: { "by-sentence": string };
  };
  sources: {
    key: string;
    value: StoredSource;
  };
  instanceKnowledgeMarks: {
    key: string;
    value: StoredInstanceKnowledgeMark;
    indexes: {
      "by-owner-document": [string, string];
      "by-owner-notion": [string, string];
    };
  };
  lemmaKnownMarks: {
    key: string;
    value: StoredLemmaKnownMark;
    indexes: { "by-owner": string };
  };
}

export function readerDbName(product: ProductId = PRODUCT.id): string {
  return `polku-reader-${product}`;
}

export function accountReaderDbName(accountId: string) {
  if (!accountId || accountId === ANONYMOUS_ACCOUNT_ID) throw new Error("Account required");
  return accountOwnedStorageKey(readerDbName(), accountId);
}

const registry = "polku-reader-databases-v1";
export function isAccountReaderName(name: string) {
  const match = /^polku-reader-(omalang|ykipolku|lab):\1:([^:]+)$/.exec(name);
  if (!match) return false;
  try {
    const id = decodeURIComponent(match[2]);
    return id !== ANONYMOUS_ACCOUNT_ID && encodeURIComponent(id) === match[2];
  } catch {
    return false;
  }
}
export function knownReaderDatabases(): string[] {
  if (typeof window === "undefined") return [];
  const parsed: unknown = JSON.parse(window.localStorage.getItem(registry) ?? "[]");
  if (!Array.isArray(parsed)) throw new Error("Reader registry unavailable");
  return parsed.filter((n): n is string => typeof n === "string" && isAccountReaderName(n));
}
function register(name: string) {
  if (!isAccountReaderName(name) || typeof window === "undefined") return;
  const known = knownReaderDatabases();
  if (!known.includes(name)) window.localStorage.setItem(registry, JSON.stringify([...known, name]));
  if (!knownReaderDatabases().includes(name)) throw new Error("Cannot register Reader storage");
}

const dbPromises = new Map<string, Promise<IDBPDatabase<ReaderDBSchema>>>();

export function openReaderDB(name: string = readerDbName()): Promise<IDBPDatabase<ReaderDBSchema>> {
  let promise = dbPromises.get(name);
  if (!promise) {
    register(name);
    promise = openDB<ReaderDBSchema>(name, READER_DB_VERSION, {
      blocking() {
        // Start fresh (or another tab's delete) needs this connection gone.
        const current = dbPromises.get(name);
        dbPromises.delete(name);
        void current?.then(
          (db) => db.close(),
          () => undefined,
        );
      },
      terminated() {
        dbPromises.delete(name);
      },
      upgrade(db, oldVersion, _newVersion, transaction) {
        if (oldVersion < 1) {
          const documents = db.createObjectStore("documents", { keyPath: "id" });
          documents.createIndex("by-owner", "ownerProfileId");
          documents.createIndex("by-owner-created", ["ownerProfileId", "createdAt"]);

          const revisions = db.createObjectStore("revisions", { keyPath: "id" });
          revisions.createIndex("by-document", "documentId");

          const blocks = db.createObjectStore("blocks", { keyPath: "id" });
          blocks.createIndex("by-revision", "revisionId");

          const sentences = db.createObjectStore("sentences", { keyPath: "id" });
          sentences.createIndex("by-revision", "revisionId");

          const occurrences = db.createObjectStore("occurrences", { keyPath: "id" });
          occurrences.createIndex("by-sentence", "sentenceId");

          db.createObjectStore("sources", { keyPath: "documentId" });
        }
        if (oldVersion < 2) {
          const instanceMarks = db.createObjectStore("instanceKnowledgeMarks", {
            keyPath: "id",
          });
          instanceMarks.createIndex("by-owner-document", ["ownerProfileId", "documentId"]);
          instanceMarks.createIndex("by-owner-notion", ["ownerProfileId", "notionId"]);
          const lemmaMarks = db.createObjectStore("lemmaKnownMarks", {
            keyPath: "id",
          });
          lemmaMarks.createIndex("by-owner", "ownerProfileId");
        }
        if (oldVersion < 3) {
          transaction
            .objectStore("documents")
            .createIndex("by-owner-save", ["ownerProfileId", "accountSave.state"]);
        }
        // Future gates add translations / readingPositions / privateItems etc.
        // by bumping READER_DB_VERSION and adding stores in later `oldVersion`
        // branches — existing stores are never rewritten.
      },
    });
    promise.catch(() => {
      if (dbPromises.get(name) === promise) dbPromises.delete(name);
    });
    dbPromises.set(name, promise);
  }
  return promise;
}

/** Test-only: drop the memoised connection(s) so a fresh fake-indexeddb can
 *  be opened between cases. */
export function resetReaderDbCache(): void {
  dbPromises.clear();
}

/** How long a deletion may take: as in startFresh.ts and events.ts. */
const DELETE_WAIT_MS = 4_000;

async function deleteIndexedDatabase(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    // Blocked isn't refused yet, and the wait counts from the request: as in events.ts.
    const wait = setTimeout(() => reject(new Error("Reader storage busy")), DELETE_WAIT_MS);
    request.onsuccess = () => { clearTimeout(wait); resolve(); };
    request.onerror = () => { clearTimeout(wait); reject(new Error("Reader storage unavailable")); };
  });
}

export async function closeReaderDatabase(name: string) {
  const pending = dbPromises.get(name);
  dbPromises.delete(name);
  const connection = pending ? await pending.catch(() => null) : null;
  if (connection) connection.close();
}
export async function closeAndDeleteReaderDatabase(name: string = readerDbName()): Promise<void> {
  await closeReaderDatabase(name);
  await deleteIndexedDatabase(name);
  if (!isAccountReaderName(name) || typeof window === "undefined") return;
  if (
    typeof indexedDB.databases === "function" &&
    (await indexedDB.databases()).some((db) => db.name === name)
  )
    throw new Error("Reader database remains");
  const known = knownReaderDatabases();
  if (known.includes(name))
    window.localStorage.setItem(registry, JSON.stringify(known.filter((n) => n !== name)));
  if (knownReaderDatabases().includes(name)) throw new Error("Reader registration remains");
}
