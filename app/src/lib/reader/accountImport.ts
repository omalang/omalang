import { getAccountClient } from "../account";
import { sha256Hex } from "./checksum";
import { isPrivateDocumentId } from "./documentManifest";
import { MAX_PASTE_BYTES, pasteByteLength } from "./importText";
import { admitsReaderLanguage, isReaderLang } from "./language";
import { tokenize } from "./pipelineTokenize";
import { checkCurrent, denyReader, stillCurrent, type ReaderSnapshot } from "./readerAccess";
import {
  getDocument,
  listPending,
  markRefused,
  markSaved,
  pendingRefusal,
  readerStore,
  readPendingSource,
} from "./repository";
import type { AccountSaveRefusalKind } from "./types";
import { rejected } from "./verification";

const malformed = /\0|[\ud800-\udfff]/u;
const blank = /^[\s\p{Cc}]*$/u;

export function validateAccountPaste(source: string, title: string) {
  if (malformed.test(source) || blank.test(source) || pasteByteLength(source) > MAX_PASTE_BYTES)
    throw new Error("Enter valid text up to 2 MB.");
  if (malformed.test(title) || blank.test(title) || Array.from(title.trim()).length > 512)
    throw new Error("Enter a title of 1 to 512 characters.");
}

export function planPasteParts(source: string, title: string) {
  validateAccountPaste(source, title);
  const parts: string[] = [];
  let start = 0,
    offset = 0,
    width = 0,
    split = 0,
    splitWidth = 0;
  let leading = "";
  function emit(end: number) {
    const piece = source.slice(start, end);
    start = end;
    if (blank.test(piece)) {
      if (parts.length) parts[parts.length - 1] += piece;
      else leading += piece;
    } else {
      parts.push(leading + piece);
      leading = "";
    }
  }
  for (const scalar of source) {
    offset += scalar.length;
    width++;
    if (width >= 16384 && /\s/u.test(scalar)) {
      split = offset;
      splitWidth = width;
    }
    if (width === 32768) {
      emit(split || offset);
      width = split ? width - splitWidth : 0;
      split = splitWidth = 0;
    }
  }
  if (start < offset) emit(offset);
  const tokens = parts.map((part) =>
    part.split("\n").reduce((n, line) => n + tokenize(line.trim()).length, 0),
  );
  if (!parts.length || parts.length > 128 || tokens.some((n) => n < 1)) throw new Error("Invalid text");
  return { parts, tokens };
}

export type SaveOutcome = "saved" | "duplicate" | "pending" | AccountSaveRefusalKind | "cancelled";
type Automatic = { revisionId: string };
type Entry = { promise: Promise<SaveOutcome>; automatic: boolean; claimants: ReaderSnapshot[] };
const attempts = new Map<string, Entry>();

function enqueueAttempt(
  snapshot: ReaderSnapshot,
  id: string,
  automatic?: Automatic,
): { entry: Entry; joined: boolean } {
  if (!stillCurrent(snapshot) || snapshot.mode.kind !== "owner")
    return {
      entry: { promise: Promise.resolve("cancelled"), automatic: false, claimants: [] },
      joined: false,
    };
  const key = [snapshot.product, snapshot.accountId, id].join(":");
  const existing = attempts.get(key);
  if (existing) return { entry: existing, joined: true };
  const promise = attempt({ ...snapshot }, id, automatic).finally(() => attempts.delete(key));
  const entry: Entry = { promise, automatic: !!automatic, claimants: [] };
  attempts.set(key, entry);
  return { entry, joined: false };
}

export function sendPending(snapshot: ReaderSnapshot, id: string): Promise<SaveOutcome> {
  const { entry, joined } = enqueueAttempt(snapshot, id);
  if (!joined || !entry.automatic) return entry.promise;
  // The click owns feedback, even if a reconnect started the request.
  const claimant = { ...snapshot };
  entry.claimants.push(claimant);
  return entry.promise.then((result) => {
    if (result !== "cancelled" || !stillCurrent(claimant)) return result;
    return enqueueAttempt(claimant, id).entry.promise;
  });
}

async function attempt(snapshot: ReaderSnapshot, id: string, automatic?: Automatic): Promise<SaveOutcome> {
  if (globalThis.navigator?.onLine === false) return "pending";
  try {
    const store = readerStore(snapshot, "account");
    const row = await readPendingSource(store, id);
    checkCurrent(snapshot);
    if (!row) return "cancelled";
    const { document, revision, source } = row;
    if (
      automatic &&
      (document.activeRevisionId !== automatic.revisionId || pendingRefusal(document) === "conflict")
    )
      return "cancelled";
    const lang = document.targetLang;
    if (
      !isReaderLang(lang) ||
      !admitsReaderLanguage(lang) ||
      document.inputType !== "paste" ||
      !document.rightsAssertedAt ||
      document.byteLength !== pasteByteLength(source) ||
      document.originalChecksum !== (await sha256Hex(source))
    )
      return "pending";
    checkCurrent(snapshot);
    const { parts, tokens } = planPasteParts(source, document.title);
    const client = await getAccountClient();
    checkCurrent(snapshot);
    const latest = await getDocument(id, store);
    checkCurrent(snapshot);
    if (latest?.activeRevisionId !== revision.id || latest.accountSave?.state !== "pending")
      return "cancelled";
    const priorRefusal = pendingRefusal(latest);
    if (automatic && (latest.activeRevisionId !== automatic.revisionId || priorRefusal === "conflict"))
      return "cancelled";
    const { data, error, status } = await client
      .rpc("import_reader_text_v1", {
        p_expected_user: snapshot.accountId,
        p_title: document.title,
        p_language: lang,
        p_parts: parts,
        p_tokens: tokens,
      })
      .abortSignal(snapshot.signal);
    checkCurrent(snapshot);
    if (rejected(error) || status === 401 || status === 403) {
      denyReader(snapshot);
      return "cancelled";
    }
    if (error) {
      const kind = error.code === "PT409" ? "conflict" : error.code === "PT429" ? "limit" : undefined;
      if (!kind) return "pending";
      const committed = await markRefused(store, id, revision.id, kind, priorRefusal);
      checkCurrent(snapshot);
      return committed ? kind : "cancelled";
    }
    if (data?.accountId && data.accountId !== snapshot.accountId) denyReader(snapshot);
    checkCurrent(snapshot);
    if (
      data?.accountId !== snapshot.accountId ||
      typeof data.id !== "string" ||
      !isPrivateDocumentId(data.id) ||
      data.lang !== lang ||
      data.bytes !== document.byteLength ||
      !Number.isInteger(data.sections) ||
      data.sections < 1 ||
      typeof data.duplicate !== "boolean"
    )
      return "pending";
    if (!(await markSaved(store, id, revision.id, data.id))) return "cancelled";
    checkCurrent(snapshot);
    return data.duplicate ? "duplicate" : "saved";
  } catch (error) {
    if (rejected(error)) denyReader(snapshot);
    return stillCurrent(snapshot) ? "pending" : "cancelled";
  }
}

export async function retryPending(snapshot: ReaderSnapshot) {
  if (snapshot.mode.kind !== "owner" || !stillCurrent(snapshot)) return;
  const store = readerStore(snapshot, "account");
  const rows = await listPending(store);
  checkCurrent(snapshot);
  for (const row of rows) {
    if (!stillCurrent(snapshot)) return;
    if (pendingRefusal(row) === "conflict") continue;
    const { entry, joined } = enqueueAttempt(snapshot, row.id, { revisionId: row.activeRevisionId });
    const result = await entry.promise;
    if (!stillCurrent(snapshot)) return;
    if (!joined && result !== "pending" && result !== "cancelled" && !entry.claimants.some(stillCurrent))
      announceSave(result);
  }
  return (await listPending(store)).length;
}

export function announceSave(outcome: SaveOutcome) {
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent("reader-save", { detail: outcome }));
}
export function saveMessage(outcome: SaveOutcome) {
  if (outcome === "duplicate") return "Already in your library";
  if (outcome === "limit") return "Saved on this device. Account import limit reached. Try again later.";
  if (outcome === "conflict")
    return "This text conflicts with an existing library entry. Your device copy is safe.";
  return null;
}
