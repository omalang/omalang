import {
  openReaderDB,
  accountReaderDbName,
  isAccountReaderName,
  readerDbName,
  type ReaderDBSchema,
  type StoredInstanceKnowledgeMark,
  type StoredLemmaKnownMark,
} from "./db";
import { checkCurrent, type ReaderSnapshot } from "./readerAccess";
import { isPrivateDocumentId } from "./documentManifest";
import { getReaderOwnerProfileId } from "./readerProfile";
import type { ReaderImportArtifacts } from "./importText";
import type {
  AccountSaveRefusalKind,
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
  accountSave?: PrivateDocument["accountSave"];
  store: "device" | "account";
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

function instanceMarkId(ownerProfileId: string, documentId: string, occurrenceId: string): string {
  return [ownerProfileId, documentId, occurrenceId].join(KEY_SEPARATOR);
}

function lemmaMarkId(ownerProfileId: string, notionId: string): string {
  return [ownerProfileId, notionId].join(KEY_SEPARATOR);
}

/** Reader metadata is real wall-clock time; the admin offset is scheduling only. */
function realTimestamp(): string {
  return new Date().toISOString();
}

export interface ReaderStore {
  store: "device" | "account";
  name: string;
  owner: string;
  snapshot: ReaderSnapshot;
}
export function readerStore(snapshot: ReaderSnapshot, store: ReaderStore["store"]): ReaderStore {
  checkCurrent(snapshot);
  if (store === "account" && snapshot.mode.kind !== "owner") throw new Error("Account required");
  return {
    store,
    snapshot,
    name: store === "account" ? accountReaderDbName(snapshot.accountId) : readerDbName(),
    owner: store === "account" ? "account:" + snapshot.accountId : getReaderOwnerProfileId(),
  };
}

// Explicit names are supported for isolated device fixtures only. An account
// database always requires the complete binding.
type Binding = ReaderStore | string | undefined;
function check(binding: Binding, owner?: string) {
  if (typeof binding === "object") {
    checkCurrent(binding.snapshot);
    const expected = readerStore(binding.snapshot, binding.store);
    if (
      expected.name !== binding.name ||
      expected.owner !== binding.owner ||
      (owner && owner !== binding.owner)
    )
      throw new Error("Reader owner changed");
  } else if (binding && isAccountReaderName(binding)) throw new Error("Account required");
}
async function db(binding: Binding, owner?: string): Promise<IDBPDatabase<ReaderDBSchema>> {
  check(binding, owner);
  const connection = await openReaderDB(typeof binding === "object" ? binding.name : binding);
  check(binding, owner);
  return connection;
}
function guard(binding: Binding, tx: { abort: () => void; done: Promise<void> }) {
  const abort = () => {
    try {
      tx.abort();
    } catch {
      /* Already finished. */
    }
  };
  const signal = typeof binding === "object" ? binding.snapshot.signal : undefined;
  const clear = () => signal?.removeEventListener("abort", abort);
  signal?.addEventListener("abort", abort, { once: true });
  void tx.done.then(clear, clear);
  if (signal?.aborted) abort();
}

/**
 * Persist one paste import as a single atomic transaction across every store.
 * All records share the document's revision, so a partial write can never
 * leave orphaned blocks/sentences/occurrences behind.
 */
export async function saveImportedDocument(
  artifacts: ReaderImportArtifacts,
  dbName?: Binding,
): Promise<PrivateDocument> {
  const connection = await db(dbName, artifacts.document.ownerProfileId);
  const tx = connection.transaction(
    ["documents", "revisions", "blocks", "sentences", "occurrences", "sources"],
    "readwrite",
  );
  guard(dbName, tx);
  try {
    const { document, revision, blocks, sentences, occurrences, sourceText } = artifacts;
    if (
      document.activeRevisionId !== revision.id ||
      revision.documentId !== document.id ||
      !!document.accountSave !== (typeof dbName === "object" && dbName.store === "account")
    )
      throw new Error("Invalid import");
    await tx.objectStore("documents").add(document);
    await tx.objectStore("revisions").add(revision);
    for (const row of blocks) await tx.objectStore("blocks").add(row);
    for (const row of sentences) await tx.objectStore("sentences").add(row);
    for (const row of occurrences) await tx.objectStore("occurrences").add(row);
    await tx.objectStore("sources").add({ documentId: document.id, text: sourceText });
    await tx.done;
    check(dbName);
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* Already aborted. */
    }
    throw error;
  }
  return artifacts.document;
}

export function pendingRefusal(document: PrivateDocument): AccountSaveRefusalKind | undefined {
  const { accountSave, activeRevisionId } = document;
  if (accountSave?.state !== "pending" || typeof activeRevisionId !== "string" || !activeRevisionId)
    return;
  const refusal = accountSave.refusal;
  if (refusal?.revisionId !== activeRevisionId) return;
  if (refusal.kind === "conflict" || refusal.kind === "limit") return refusal.kind;
}

type AccountSave = NonNullable<PrivateDocument["accountSave"]>;

function pendingSave(revisionId: string, kind?: AccountSaveRefusalKind): AccountSave {
  return kind ? { state: "pending", refusal: { kind, revisionId } } : { state: "pending" };
}

/**
 * List one owner's documents, newest first. Filters by `ownerProfileId` via
 * the `by-owner` index, so a profile never sees another profile's library —
 * the account-isolation guarantee.
 */
export async function listDocuments(ownerProfileId: string, dbName?: Binding): Promise<DocumentListEntry[]> {
  const connection = await db(dbName, ownerProfileId);
  const tx = connection.transaction(["documents", "revisions", "sources"], "readonly");
  const documents = await tx.objectStore("documents").index("by-owner").getAll(ownerProfileId);
  const revisionStore = tx.objectStore("revisions");
  const sourceStore = tx.objectStore("sources");

  const entries: DocumentListEntry[] = [];
  for (const document of documents) {
    check(dbName);
    const revision = await revisionStore.get(document.activeRevisionId);
    check(dbName);
    const source = document.byteLength === undefined ? await sourceStore.get(document.id) : null;
    const store = typeof dbName === "object" ? dbName.store : "device";
    const entry: DocumentListEntry = {
      id: document.id,
      title: document.title,
      language: document.targetLang,
      createdAt: document.createdAt,
      characterCount: revision?.characterCount ?? 0,
      wordCount: countWords(revision),
      sentenceCount: revision?.sentenceCount ?? 0,
      byteLength: document.byteLength ?? (source ? ENCODER.encode(source.text).byteLength : 0),
      store,
    };
    if (store === "account") {
      const save = document.accountSave;
      if (save?.state === "pending")
        entry.accountSave = pendingSave(document.activeRevisionId, pendingRefusal(document));
      if (save?.state === "saved") entry.accountSave = { state: "saved", id: save.id };
    }
    entries.push(entry);
  }
  await tx.done;
  // Newest first; ties broken by id so ordering is deterministic.
  entries.sort((a, b) =>
    a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1,
  );
  check(dbName);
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
  dbName: ReaderStore,
): Promise<PrivateDocument | undefined> {
  const connection = await db(dbName);
  const row = await connection.get("documents", documentId);
  check(dbName);
  if (row && row.ownerProfileId !== dbName.owner) throw new Error("Reader owner changed");
  return row;
}

/** Load one document's full content for rendering / reconstruction. */
export async function getDocumentContent(
  documentId: string,
  dbName: ReaderStore,
): Promise<DocumentContent | undefined> {
  const connection = await db(dbName);
  const document = await getDocument(documentId, dbName);
  if (!document) return undefined;
  check(dbName);
  const revision = await connection.get("revisions", document.activeRevisionId);
  check(dbName);
  if (revision?.documentId !== documentId) return undefined;
  const blocks = (await connection.getAllFromIndex("blocks", "by-revision", revision.id)).sort(
    (a, b) => a.order - b.order,
  );
  check(dbName);
  const sentences = (await connection.getAllFromIndex("sentences", "by-revision", revision.id)).sort(
    (a, b) => a.order - b.order,
  );
  const occurrences: TokenOccurrence[] = [];
  for (const sentence of sentences) {
    check(dbName);
    const tokens = await connection.getAllFromIndex("occurrences", "by-sentence", sentence.id);
    tokens.sort((a, b) => a.tokenStart - b.tokenStart);
    occurrences.push(...tokens);
  }
  check(dbName);
  const source = await connection.get("sources", documentId);
  check(dbName);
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
  dbName?: Binding,
): Promise<StoredInstanceKnowledgeMark> {
  const stored: StoredInstanceKnowledgeMark = {
    id: instanceMarkId(mark.ownerProfileId, mark.documentId, mark.occurrenceId),
    ...mark,
    updatedAt: realTimestamp(),
  };
  const connection = await db(dbName, mark.ownerProfileId);
  const tx = connection.transaction(["documents", "instanceKnowledgeMarks"], "readwrite");
  guard(dbName, tx);
  if ((await tx.objectStore("documents").get(mark.documentId))?.ownerProfileId !== mark.ownerProfileId)
    throw new Error("Document unavailable");
  check(dbName);
  await tx.objectStore("instanceKnowledgeMarks").put(stored);
  await tx.done;
  check(dbName);
  return stored;
}

export async function getInstanceKnowledgeMarks(
  ownerProfileId: string,
  documentId: string,
  dbName?: Binding,
): Promise<StoredInstanceKnowledgeMark[]> {
  const connection = await db(dbName, ownerProfileId);
  if ((await connection.get("documents", documentId))?.ownerProfileId !== ownerProfileId) return [];
  check(dbName);
  const marks = await connection.getAllFromIndex("instanceKnowledgeMarks", "by-owner-document", [
    ownerProfileId,
    documentId,
  ]);
  check(dbName);
  return marks;
}

export async function getLemmaKnownMarks(
  ownerProfileId: string,
  notionIds: readonly string[],
  dbName?: Binding,
): Promise<Set<string>> {
  const connection = await db(dbName, ownerProfileId);
  const known = new Set<string>();
  for (const notionId of new Set(notionIds)) {
    check(dbName);
    if (await connection.get("lemmaKnownMarks", lemmaMarkId(ownerProfileId, notionId))) {
      known.add(notionId);
    }
  }
  check(dbName);
  return known;
}

/**
 * Mark a notion known throughout Reader and atomically remove every lower
 * per-instance override for it in this account, including closed documents.
 */
export async function markLemmaKnown(
  ownerProfileId: string,
  notionId: string,
  dbName?: Binding,
): Promise<StoredLemmaKnownMark> {
  const connection = await db(dbName, ownerProfileId);
  const tx = connection.transaction(["instanceKnowledgeMarks", "lemmaKnownMarks"], "readwrite");
  guard(dbName, tx);
  const instanceStore = tx.objectStore("instanceKnowledgeMarks");
  const keys = await instanceStore.index("by-owner-notion").getAllKeys([ownerProfileId, notionId]);
  for (const key of keys) await instanceStore.delete(key);
  const stored: StoredLemmaKnownMark = {
    id: lemmaMarkId(ownerProfileId, notionId),
    ownerProfileId,
    notionId,
    updatedAt: realTimestamp(),
  };
  await tx.objectStore("lemmaKnownMarks").put(stored);
  await tx.done;
  check(dbName);
  return stored;
}

/** What `markLemmaLearning` changed, and what stood there before: all that `restoreLemmaMarks` needs. */
export interface LemmaMarksBefore {
  ownerProfileId: string;
  documentId: string;
  notionId: string;
  places: StoredInstanceKnowledgeMark[];
  known?: StoredLemmaKnownMark;
  written: StoredInstanceKnowledgeMark[];
  at: string;
}

/** An error on the way takes back what the transaction wrote; left alone, it would commit that. */
async function allOrNothing<T>(tx: { abort: () => void; done: Promise<void> }, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    void tx.done.catch(() => {});
    try {
      tx.abort();
    } catch {
      /* Already finished. */
    }
    await tx.done.catch(() => {});
    throw error;
  }
}

const sameMark = (one: StoredInstanceKnowledgeMark | undefined, other: StoredInstanceKnowledgeMark) =>
  one?.notionId === other.notionId && one?.level === other.level && one?.updatedAt === other.updatedAt;

/**
 * Mark a word Learning: `level` at these places of it in one open text, and its known mark goes, which holds in all of
 * the account's own texts. In one transaction, all or nothing. A place marked for another word keeps that mark, and
 * other texts keep theirs.
 */
export async function markLemmaLearning(
  word: { ownerProfileId: string; documentId: string; notionId: string; occurrenceIds: readonly string[]; level: ReaderInstanceLevel },
  dbName?: Binding,
): Promise<LemmaMarksBefore> {
  const { ownerProfileId, documentId, notionId, level } = word;
  const connection = await db(dbName, ownerProfileId);
  const tx = connection.transaction(["documents", "instanceKnowledgeMarks", "lemmaKnownMarks"], "readwrite");
  guard(dbName, tx);
  return allOrNothing(tx, async () => {
    const marks = tx.objectStore("instanceKnowledgeMarks");
    const knownMarks = tx.objectStore("lemmaKnownMarks");
    if ((await tx.objectStore("documents").get(documentId))?.ownerProfileId !== ownerProfileId)
      throw new Error("Document unavailable");
    const at = realTimestamp();
    const before: LemmaMarksBefore = {
      ownerProfileId, documentId, notionId, places: [], written: [], at,
      known: await knownMarks.get(lemmaMarkId(ownerProfileId, notionId)),
    };
    for (const occurrenceId of new Set(word.occurrenceIds)) {
      const id = instanceMarkId(ownerProfileId, documentId, occurrenceId);
      const old = await marks.get(id);
      if (old?.notionId && old.notionId !== notionId) continue;
      if (old) before.places.push(old);
      const mark = { id, ownerProfileId, documentId, occurrenceId, notionId, level, updatedAt: at };
      await marks.put(mark);
      before.written.push(mark);
    }
    if (before.known) await knownMarks.delete(before.known.id);
    check(dbName);
    await tx.done;
    check(dbName);
    return before;
  });
}

/**
 * Undo of `markLemmaLearning`: exactly the marks from before, in one transaction. What was changed since stays: a place
 * marked anew keeps its new mark, and the known mark returns only if nothing newer was said about the word anywhere.
 */
export async function restoreLemmaMarks(before: LemmaMarksBefore, dbName?: Binding): Promise<void> {
  const { ownerProfileId, notionId, known } = before;
  const connection = await db(dbName, ownerProfileId);
  const tx = connection.transaction(["instanceKnowledgeMarks", "lemmaKnownMarks"], "readwrite");
  guard(dbName, tx);
  return allOrNothing(tx, async () => {
    const marks = tx.objectStore("instanceKnowledgeMarks");
    const knownMarks = tx.objectStore("lemmaKnownMarks");
    const old = new Map(before.places.map((mark) => [mark.id, mark]));
    let newer = (await knownMarks.get(lemmaMarkId(ownerProfileId, notionId))) !== undefined;
    const ours = new Set(before.written.map((mark) => mark.id));
    for (const mark of await marks.index("by-owner-notion").getAll([ownerProfileId, notionId]))
      if (!ours.has(mark.id) && mark.updatedAt >= before.at) newer = true;
    for (const mark of before.written) {
      if (!sameMark(await marks.get(mark.id), mark)) { newer = true; continue; }
      const back = old.get(mark.id);
      if (back) await marks.put(back);
      else await marks.delete(mark.id);
    }
    if (known && !newer) await knownMarks.put(known);
    check(dbName);
    await tx.done;
    check(dbName);
  });
}

/**
 * Delete a document and every record it owns — revisions, blocks, sentences,
 * occurrences, and the stored source — in one atomic transaction. Canonical
 * progress and the event log are untouched (this DB is fully separate).
 */
export async function deleteDocument(documentId: string, dbName: ReaderStore): Promise<void> {
  const connection = await db(dbName);
  const tx = connection.transaction(
    ["documents", "revisions", "blocks", "sentences", "occurrences", "sources", "instanceKnowledgeMarks"],
    "readwrite",
  );
  guard(dbName, tx);
  const document = await tx.objectStore("documents").get(documentId);
  if (!document || document.ownerProfileId !== dbName.owner) return;
  check(dbName);
  const revisionStore = tx.objectStore("revisions");
  const revisions = await revisionStore.index("by-document").getAllKeys(documentId);
  const blockStore = tx.objectStore("blocks");
  const sentenceStore = tx.objectStore("sentences");
  const occurrenceStore = tx.objectStore("occurrences");

  for (const revisionId of revisions) {
    const blockKeys = await blockStore.index("by-revision").getAllKeys(revisionId);
    for (const key of blockKeys) await blockStore.delete(key);

    const sentenceKeys = await sentenceStore.index("by-revision").getAllKeys(revisionId);
    for (const sentenceId of sentenceKeys) {
      const occurrenceKeys = await occurrenceStore.index("by-sentence").getAllKeys(sentenceId);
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

export async function listPending(binding: ReaderStore) {
  if (binding.store !== "account") return [];
  const connection = await db(binding);
  const rows = await connection.getAllFromIndex("documents", "by-owner-save", [binding.owner, "pending"]);
  check(binding);
  return rows;
}

export async function readPendingSource(binding: ReaderStore, id: string) {
  if (binding.store !== "account") return;
  const connection = await db(binding);
  const tx = connection.transaction(["documents", "revisions", "sources"]);
  const document = await tx.objectStore("documents").get(id);
  check(binding);
  if (document?.ownerProfileId !== binding.owner || document.accountSave?.state !== "pending") return;
  const revision = await tx.objectStore("revisions").get(document.activeRevisionId);
  check(binding);
  if (revision?.documentId !== id || revision.status !== "ready") return;
  const source = await tx.objectStore("sources").get(id);
  check(binding);
  if (source) return { document, revision, source: source.text };
}

async function updatePendingAccountSave(
  binding: ReaderStore,
  id: string,
  revision: string,
  next: (row: PrivateDocument) => AccountSave | false,
) {
  if (binding.store !== "account" || typeof revision !== "string" || !revision) return false;
  const connection = await db(binding);
  const tx = connection.transaction("documents", "readwrite");
  guard(binding, tx);
  try {
    const row = await tx.store.get(id);
    check(binding);
    const accountSave =
      row?.ownerProfileId === binding.owner &&
      row.accountSave?.state === "pending" &&
      row.activeRevisionId === revision &&
      next(row);
    if (accountSave) await tx.store.put({ ...row, accountSave });
    await tx.done;
    check(binding);
    return !!accountSave;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* Already finished. */
    }
    await tx.done.catch(() => undefined);
    throw error;
  }
}

export async function markSaved(binding: ReaderStore, id: string, revision: string, remote: string) {
  if (!isPrivateDocumentId(remote)) return false;
  return updatePendingAccountSave(binding, id, revision, () => ({ state: "saved", id: remote }));
}

export async function markRefused(
  binding: ReaderStore,
  id: string,
  revision: string,
  kind: AccountSaveRefusalKind,
  previous: AccountSaveRefusalKind | undefined,
) {
  if (kind !== "conflict" && kind !== "limit") return false;
  return updatePendingAccountSave(binding, id, revision, (row) =>
    pendingRefusal(row) === previous && pendingSave(revision, kind),
  );
}
