import {
  openReaderDB,
  readerDbName,
  type ReaderDBSchema,
  type StoredInstanceKnowledgeMark,
  type StoredLemmaKnownMark,
} from "./db";
import type { ReaderImportArtifacts } from "./importText";
import type {
  DocumentBlock,
  DocumentRevision,
  PrivateDocument,
  PrivateSentence,
  TokenOccurrence,
} from "./types";
import type { IDBPDatabase } from "idb";
import type { ReaderInstanceLevel } from "./knowledge";

/** A row in the library listing: enough to render title/language/size/date
 *  and delete, without loading any text. */
export interface DocumentListEntry {
  id: string;
  title: string;
  language: PrivateDocument["targetLang"];
  createdAt: string;
  characterCount: number;
  wordCount: number;
  sentenceCount: number;
  byteLength: number;
}

/** Everything needed to render (and reconstruct) one document. */
export interface DocumentContent {
  document: PrivateDocument;
  revision: DocumentRevision;
  blocks: DocumentBlock[];
  sentences: PrivateSentence[];
  occurrences: TokenOccurrence[];
  sourceText: string;
}

const ENCODER = new TextEncoder();
const KEY_SEPARATOR = "\u0000";

function instanceMarkId(
  ownerProfileId: string,
  documentId: string,
  occurrenceId: string
): string {
  return [ownerProfileId, documentId, occurrenceId].join(KEY_SEPARATOR);
}

function lemmaMarkId(ownerProfileId: string, notionId: string): string {
  return [ownerProfileId, notionId].join(KEY_SEPARATOR);
}

/** Reader metadata is real wall-clock time; the admin offset is scheduling only. */
function realTimestamp(): string {
  return new Date().toISOString();
}

async function db(
  name?: string
): Promise<IDBPDatabase<ReaderDBSchema>> {
  return openReaderDB(name ?? readerDbName());
}

/**
 * Persist one paste import as a single atomic transaction across every store.
 * All records share the document's revision, so a partial write can never
 * leave orphaned blocks/sentences/occurrences behind.
 */
export async function saveImportedDocument(
  artifacts: ReaderImportArtifacts,
  dbName?: string
): Promise<PrivateDocument> {
  const connection = await db(dbName);
  const tx = connection.transaction(
    ["documents", "revisions", "blocks", "sentences", "occurrences", "sources"],
    "readwrite"
  );
  await tx.objectStore("documents").put(artifacts.document);
  await tx.objectStore("revisions").put(artifacts.revision);
  const blocks = tx.objectStore("blocks");
  for (const block of artifacts.blocks) await blocks.put(block);
  const sentences = tx.objectStore("sentences");
  for (const sentence of artifacts.sentences) await sentences.put(sentence);
  const occurrences = tx.objectStore("occurrences");
  for (const occurrence of artifacts.occurrences) await occurrences.put(occurrence);
  await tx
    .objectStore("sources")
    .put({ documentId: artifacts.document.id, text: artifacts.sourceText });
  await tx.done;
  return artifacts.document;
}

/**
 * List one owner's documents, newest first. Filters by `ownerProfileId` via
 * the `by-owner` index, so a profile never sees another profile's library —
 * the account-isolation guarantee.
 */
export async function listDocuments(
  ownerProfileId: string,
  dbName?: string
): Promise<DocumentListEntry[]> {
  const connection = await db(dbName);
  const tx = connection.transaction(["documents", "revisions", "sources"], "readonly");
  const documents = await tx
    .objectStore("documents")
    .index("by-owner")
    .getAll(ownerProfileId);
  const revisionStore = tx.objectStore("revisions");
  const sourceStore = tx.objectStore("sources");

  const entries: DocumentListEntry[] = [];
  for (const document of documents) {
    const revision = await revisionStore.get(document.activeRevisionId);
    const source = await sourceStore.get(document.id);
    entries.push({
      id: document.id,
      title: document.title,
      language: document.targetLang,
      createdAt: document.createdAt,
      characterCount: revision?.characterCount ?? 0,
      wordCount: countWords(revision),
      sentenceCount: revision?.sentenceCount ?? 0,
      byteLength: source ? ENCODER.encode(source.text).byteLength : 0,
    });
  }
  await tx.done;
  // Newest first; ties broken by id so ordering is deterministic.
  entries.sort((a, b) =>
    a.createdAt === b.createdAt
      ? a.id < b.id
        ? 1
        : -1
      : a.createdAt < b.createdAt
        ? 1
        : -1
  );
  return entries;
}

/** wordCount is not a stored revision field; the token count is the closest
 *  persisted proxy for the listing. Reading time is recomputed at view time
 *  from the real word tokens. */
function countWords(revision: DocumentRevision | undefined): number {
  return revision?.tokenCount ?? 0;
}

export async function getDocument(
  documentId: string,
  dbName?: string
): Promise<PrivateDocument | undefined> {
  const connection = await db(dbName);
  return connection.get("documents", documentId);
}

/** Load one document's full content for rendering / reconstruction. */
export async function getDocumentContent(
  documentId: string,
  dbName?: string
): Promise<DocumentContent | undefined> {
  const connection = await db(dbName);
  const document = await connection.get("documents", documentId);
  if (!document) return undefined;
  const revision = await connection.get("revisions", document.activeRevisionId);
  if (!revision) return undefined;
  const blocks = (
    await connection.getAllFromIndex("blocks", "by-revision", revision.id)
  ).sort((a, b) => a.order - b.order);
  const sentences = (
    await connection.getAllFromIndex("sentences", "by-revision", revision.id)
  ).sort((a, b) => a.order - b.order);
  const occurrences: TokenOccurrence[] = [];
  for (const sentence of sentences) {
    const tokens = await connection.getAllFromIndex(
      "occurrences",
      "by-sentence",
      sentence.id
    );
    tokens.sort((a, b) => a.tokenStart - b.tokenStart);
    occurrences.push(...tokens);
  }
  const source = await connection.get("sources", documentId);
  return {
    document,
    revision,
    blocks,
    sentences,
    occurrences,
    sourceText: source?.text ?? "",
  };
}

export async function saveInstanceKnowledgeMark(
  mark: {
    ownerProfileId: string;
    documentId: string;
    occurrenceId: string;
    notionId?: string;
    level: ReaderInstanceLevel;
  },
  dbName?: string
): Promise<StoredInstanceKnowledgeMark> {
  const stored: StoredInstanceKnowledgeMark = {
    id: instanceMarkId(mark.ownerProfileId, mark.documentId, mark.occurrenceId),
    ...mark,
    updatedAt: realTimestamp(),
  };
  const connection = await db(dbName);
  await connection.put("instanceKnowledgeMarks", stored);
  return stored;
}

export async function getInstanceKnowledgeMarks(
  ownerProfileId: string,
  documentId: string,
  dbName?: string
): Promise<StoredInstanceKnowledgeMark[]> {
  const connection = await db(dbName);
  return connection.getAllFromIndex(
    "instanceKnowledgeMarks",
    "by-owner-document",
    [ownerProfileId, documentId]
  );
}

export async function getLemmaKnownMarks(
  ownerProfileId: string,
  notionIds: readonly string[],
  dbName?: string
): Promise<Set<string>> {
  const connection = await db(dbName);
  const known = new Set<string>();
  for (const notionId of new Set(notionIds)) {
    if (await connection.get("lemmaKnownMarks", lemmaMarkId(ownerProfileId, notionId))) {
      known.add(notionId);
    }
  }
  return known;
}

/**
 * Mark a notion known throughout Reader and atomically remove every lower
 * per-instance override for it in this account, including closed documents.
 */
export async function markLemmaKnown(
  ownerProfileId: string,
  notionId: string,
  dbName?: string
): Promise<StoredLemmaKnownMark> {
  const connection = await db(dbName);
  const tx = connection.transaction(
    ["instanceKnowledgeMarks", "lemmaKnownMarks"],
    "readwrite"
  );
  const instanceStore = tx.objectStore("instanceKnowledgeMarks");
  const keys = await instanceStore
    .index("by-owner-notion")
    .getAllKeys([ownerProfileId, notionId]);
  for (const key of keys) await instanceStore.delete(key);
  const stored: StoredLemmaKnownMark = {
    id: lemmaMarkId(ownerProfileId, notionId),
    ownerProfileId,
    notionId,
    updatedAt: realTimestamp(),
  };
  await tx.objectStore("lemmaKnownMarks").put(stored);
  await tx.done;
  return stored;
}

/**
 * Delete a document and every record it owns — revisions, blocks, sentences,
 * occurrences, and the stored source — in one atomic transaction. Canonical
 * progress and the event log are untouched (this DB is fully separate).
 */
export async function deleteDocument(
  documentId: string,
  dbName?: string
): Promise<void> {
  const connection = await db(dbName);
  const document = await connection.get("documents", documentId);
  const tx = connection.transaction(
    [
      "documents",
      "revisions",
      "blocks",
      "sentences",
      "occurrences",
      "sources",
      "instanceKnowledgeMarks",
    ],
    "readwrite"
  );
  const revisionStore = tx.objectStore("revisions");
  const revisions = await revisionStore.index("by-document").getAllKeys(documentId);
  const blockStore = tx.objectStore("blocks");
  const sentenceStore = tx.objectStore("sentences");
  const occurrenceStore = tx.objectStore("occurrences");

  for (const revisionId of revisions) {
    const blockKeys = await blockStore.index("by-revision").getAllKeys(revisionId);
    for (const key of blockKeys) await blockStore.delete(key);

    const sentenceKeys = await sentenceStore
      .index("by-revision")
      .getAllKeys(revisionId);
    for (const sentenceId of sentenceKeys) {
      const occurrenceKeys = await occurrenceStore
        .index("by-sentence")
        .getAllKeys(sentenceId);
      for (const key of occurrenceKeys) await occurrenceStore.delete(key);
      await sentenceStore.delete(sentenceId);
    }
    await revisionStore.delete(revisionId);
  }
  await tx.objectStore("sources").delete(documentId);
  if (document) {
    const markStore = tx.objectStore("instanceKnowledgeMarks");
    const markKeys = await markStore
      .index("by-owner-document")
      .getAllKeys([document.ownerProfileId, documentId]);
    for (const key of markKeys) await markStore.delete(key);
  }
  await tx.objectStore("documents").delete(documentId);
  await tx.done;
}
