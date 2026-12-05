import { openDB, type DBSchema, type IDBPDatabase } from "idb";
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
export const READER_DB_VERSION = 2;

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
    indexes: { "by-owner": string; "by-owner-created": [string, string] };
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

const dbPromises = new Map<string, Promise<IDBPDatabase<ReaderDBSchema>>>();

export function openReaderDB(
  name: string = readerDbName()
): Promise<IDBPDatabase<ReaderDBSchema>> {
  let promise = dbPromises.get(name);
  if (!promise) {
    promise = openDB<ReaderDBSchema>(name, READER_DB_VERSION, {
      upgrade(db, oldVersion) {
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
          instanceMarks.createIndex("by-owner-document", [
            "ownerProfileId",
            "documentId",
          ]);
          instanceMarks.createIndex("by-owner-notion", [
            "ownerProfileId",
            "notionId",
          ]);
          const lemmaMarks = db.createObjectStore("lemmaKnownMarks", {
            keyPath: "id",
          });
          lemmaMarks.createIndex("by-owner", "ownerProfileId");
        }
        // Future gates add translations / readingPositions / privateItems etc.
        // by bumping READER_DB_VERSION and adding stores in later `oldVersion`
        // branches — existing stores are never rewritten.
      },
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

async function deleteIndexedDatabase(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error(name));
    request.onblocked = () => reject(new Error(name));
  });
}

export async function closeAndDeleteReaderDatabase(name: string = readerDbName()): Promise<void> {
  const pending = dbPromises.get(name);
  dbPromises.delete(name);
  const connection = pending ? await pending.catch(() => null) : null;
  if (connection) connection.close();
  await deleteIndexedDatabase(name);
}
