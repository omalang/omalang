import { sha256Hex } from "./checksum";
import {
  createDocumentBlockId,
  createDocumentRevisionId,
  createPrivateDocumentId,
  createPrivateSentenceId,
  createTokenOccurrenceId,
} from "./ids";
import { segmentPasteInput } from "./segment";
import { tokenizeSentence } from "./tokenize";
import type {
  DocumentBlock,
  DocumentRevision,
  Lang,
  PrivateDocument,
  PrivateSentence,
  TokenOccurrence,
} from "./types";

/** Versions pinned into every imported record so future migrations can tell
 *  which import/parser produced an artifact. */
export const READER_IMPORT_VERSION = "reader-import.v1";
export const READER_PARSER_VERSION = "reader-core.v1";

/**
 * Size cap for a single paste (owner resolution §9.4: 2 MB paste/.txt).
 * Enforced on the UTF-8 byte length of the source, matching how the cap is
 * stated to the learner. The import UI shows and enforces the same number.
 */
export const MAX_PASTE_BYTES = 2 * 1024 * 1024;

/** Words-per-minute used for the reading-time estimate shown at import. A
 *  deliberately conservative silent-reading rate for a second-language text. */
export const READING_WORDS_PER_MINUTE = 180;

const ENCODER = new TextEncoder();
const MAX_TITLE_SCALARS = 120;

/** Real wall-clock timestamp, second precision, `%Y-%m-%dT%H:%M:%SZ`.
 *  Document metadata timestamps are REAL time — the admin fast-forward
 *  (appNow) is a scheduling lens and must never leak into stored `added-at`
 *  / `createdAt` (see TIMEKEEPING RULE). */
function realTimestamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Real-time ULID clock injected into id creation so neither the id prefix
 *  nor the metadata carries the fast-forward offset. */
const realClock = () => Date.now();

export class PasteTooLargeError extends Error {
  readonly byteLength: number;
  readonly maxBytes: number;
  constructor(byteLength: number, maxBytes: number) {
    super(`Pasted text is ${byteLength} bytes; the limit is ${maxBytes} bytes.`);
    this.name = "PasteTooLargeError";
    this.byteLength = byteLength;
    this.maxBytes = maxBytes;
  }
}

export class EmptyPasteError extends Error {
  constructor() {
    super("Pasted text is empty.");
    this.name = "EmptyPasteError";
  }
}

/** Everything one paste import produces: the persistable records plus the
 *  exact source text and the summary figures the confirm step shows. */
export interface ReaderImportArtifacts {
  document: PrivateDocument;
  revision: DocumentRevision;
  blocks: DocumentBlock[];
  sentences: PrivateSentence[];
  occurrences: TokenOccurrence[];
  /** The exact pasted text, byte-for-byte, so the whole source round-trips
   *  and `originalChecksum` is verifiable. */
  sourceText: string;
  wordCount: number;
  characterCount: number;
  estimatedReadingMinutes: number;
}

export interface BuildImportOptions {
  text: string;
  language: Lang;
  ownerProfileId: string;
  /** Optional explicit title; defaults to the first non-empty line. */
  title?: string;
}

/** Byte length of a string as UTF-8, the unit the paste cap is stated in. */
export function pasteByteLength(text: string): number {
  return ENCODER.encode(text).byteLength;
}

/** Default document title: the first non-empty line, trimmed and bounded. */
export function defaultTitleFromText(text: string): string {
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (line !== "") {
      const scalars = Array.from(line);
      return scalars.length > MAX_TITLE_SCALARS
        ? `${scalars.slice(0, MAX_TITLE_SCALARS).join("")}…`
        : line;
    }
  }
  return "Untitled";
}

/**
 * Turn a raw paste into the full record set the repository persists. Pure and
 * async (it awaits SHA-256 checksums); it performs no IndexedDB I/O. Enforces
 * the empty/oversize guards so both the UI and any headless caller reject
 * absurd input the same way.
 */
export async function buildImportFromPaste(
  options: BuildImportOptions
): Promise<ReaderImportArtifacts> {
  const { text, language, ownerProfileId } = options;
  if (text.trim() === "") throw new EmptyPasteError();
  const byteLength = pasteByteLength(text);
  if (byteLength > MAX_PASTE_BYTES) {
    throw new PasteTooLargeError(byteLength, MAX_PASTE_BYTES);
  }

  const documentId = createPrivateDocumentId(undefined, undefined, realClock);
  const revisionId = createDocumentRevisionId(undefined, undefined, realClock);

  const { blocks, sentences } = segmentPasteInput(text, {
    revisionId,
    language,
    createBlockId: () => createDocumentBlockId(undefined, undefined, realClock),
    createSentenceId: () =>
      createPrivateSentenceId(undefined, undefined, realClock),
  });

  const occurrences: TokenOccurrence[] = [];
  let wordCount = 0;
  for (const sentence of sentences) {
    const tokens = tokenizeSentence(sentence, {
      createOccurrenceId: () =>
        createTokenOccurrenceId(undefined, undefined, realClock),
    });
    for (const token of tokens) {
      if (token.kind === "word") wordCount += 1;
      // Persist the pure TokenOccurrence shape; `kind` is an import-time
      // convenience, not part of the stored contract.
      const { kind: _kind, ...occurrence } = token;
      void _kind;
      occurrences.push(occurrence);
    }
  }

  const characterCount = Array.from(text).length;
  const estimatedReadingMinutes = Math.max(
    1,
    Math.round(wordCount / READING_WORDS_PER_MINUTE)
  );

  const originalChecksum = await sha256Hex(text);
  const normalizedChecksum = await sha256Hex(
    blocks.map((block) => block.analysisText).join("\n")
  );

  const createdAt = realTimestamp();
  const title = (options.title ?? defaultTitleFromText(text)).trim() || "Untitled";

  const document: PrivateDocument = {
    id: documentId,
    ownerProfileId,
    title,
    inputType: "paste",
    targetLang: language,
    supportLang: "en",
    originalChecksum,
    activeRevisionId: revisionId,
    importVersion: READER_IMPORT_VERSION,
    parserVersion: READER_PARSER_VERSION,
    createdAt,
    openedAt: createdAt,
    preparation: "quick",
    // Confirming a paste import is the private-use rights assertion (plan
    // Gate 1 step 1). Real wall-clock time, like every other metadata stamp.
    rightsAssertedAt: createdAt,
  };

  const revision: DocumentRevision = {
    id: revisionId,
    documentId,
    normalizedChecksum,
    blockIds: blocks.map((block) => block.id),
    cursors: { normalize: createdAt, segment: createdAt },
    status: "ready",
    characterCount,
    tokenCount: occurrences.length,
    sentenceCount: sentences.length,
  };

  return {
    document,
    revision,
    blocks,
    sentences,
    occurrences,
    sourceText: text,
    wordCount,
    characterCount,
    estimatedReadingMinutes,
  };
}
