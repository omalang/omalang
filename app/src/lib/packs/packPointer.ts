/**
 * Content pack pointer (App P2): fetches `/content/<language>/packs/pack.json`
 * and its `.sha256` sidecar with no-store, checks the sidecar against the exact
 * pointer bytes, then every field of the pointer and each release's `id`
 * (FORMAT FOR P2 §1-§3 of the P1 spec). Nothing is stored here.
 */
import { sha256 } from '@/lib/sentenceStorageDb';
import {
  MAX_PACK_FILE_BYTES,
  PACK_NAMES,
  PACK_POINTER_SCHEMA,
  STARTER_LESSONS,
  STARTER_PACKS,
  isPackName,
  isSha256,
  releaseIdSource,
  type PackEntry,
  type PackFileRef,
  type PackPointer,
  type PackRelease,
} from './packFormat';

/** A version is one path segment in the release URLs. */
function isReleaseVersion(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
}

/** Why a pack step failed. Every loader call answers one of these instead of throwing. */
export type PackFailure =
  /** A fetch threw or answered other than 200 (pointer, sidecar or pack file). Retry later. */
  | 'network'
  /** The sidecar does not match pack.json (a deploy is mid-way). Retry later; keep what is installed. */
  | 'pointer-mismatch'
  /** The pointer, a pack file's framing or a member path breaks the format. */
  | 'invalid'
  /** A pack file or a member does not match its SHA-256 or size. Nothing from that file is stored. */
  | 'hash-mismatch'
  /** The asked release is not in the pointer any more. */
  | 'release-gone'
  /**
   * The offline copy of this course version is frozen (a promoted download) and
   * lacks a pointer file of this pack or holds a different body. No pointer
   * file and no frozen row was written and the pack is not committed for this
   * call; verified versioned files of the pack stored before the check stay,
   * each with its ledger reference. A retry answers the same until the frozen
   * rows change; P4 decides (promote a newer release, or skip the pack).
   */
  | 'release-frozen'
  /** The browser refused a write: no room (quota or the app's cap) or the store refused the data. */
  | 'storage-refused'
  /** IndexedDB, CacheStorage or the gzip codec is missing, or the database is blocked. */
  | 'storage-unavailable'
  /** The caller's signal aborted. An install resumes on the next call. */
  | 'aborted';

export type PointerResult = { ok: true; pointer: PackPointer } | { ok: false; failure: PackFailure };

export class PackPointerError extends Error {
  constructor(message: string, readonly failure: 'invalid' | 'pointer-mismatch' = 'invalid') {
    super(message);
    this.name = 'PackPointerError';
  }
}

const SIDECAR = /^([0-9a-f]{64})\n$/;
const LANGUAGE = /^[a-z][a-z0-9-]{0,15}$/;
const FILE_NAME = /^[0-9a-f]{64}\.[a-z0-9]{1,16}$/;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function keysAre(value: Json, keys: string): boolean {
  return Object.keys(value).join(',') === keys;
}

function count(value: unknown, min: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min;
}

function fileRef(value: unknown): PackFileRef {
  if (!isRecord(value) || !keysAre(value, 'file,sha256,bytes')) throw new PackPointerError('invalid pack file entry');
  const { file, sha256: digest, bytes } = value;
  if (!isSha256(digest)) throw new PackPointerError('invalid pack file sha256');
  // The file name comes from the pointer and is never built here; it must still
  // be one path segment that starts with the file's own digest.
  if (typeof file !== 'string' || !FILE_NAME.test(file) || !file.startsWith(`${digest}.`)) {
    throw new PackPointerError(`invalid pack file name ${JSON.stringify(file)}`);
  }
  if (!count(bytes, 1) || bytes > MAX_PACK_FILE_BYTES) throw new PackPointerError(`invalid size for ${file}`);
  return { file, sha256: digest, bytes };
}

function packEntry(value: unknown): PackEntry {
  if (!isRecord(value) || !keysAre(value, 'name,starter,members,member_bytes,files')) throw new PackPointerError('invalid pack entry');
  const { name, starter, members, member_bytes: memberBytes, files } = value;
  if (!isPackName(name)) throw new PackPointerError(`unknown pack ${JSON.stringify(name)}`);
  if (starter !== STARTER_PACKS.includes(name)) throw new PackPointerError(`${name}: wrong starter flag`);
  if (!count(members, 1) || !count(memberBytes, 0)) throw new PackPointerError(`${name}: invalid member totals`);
  if (!Array.isArray(files) || files.length === 0) throw new PackPointerError(`${name}: no files`);
  return { name, starter, members, member_bytes: memberBytes, files: files.map(fileRef) };
}

function release(value: unknown): PackRelease {
  if (!isRecord(value) || !keysAre(value, 'id,course_version,sentence_root,grammar_release,packs')) {
    throw new PackPointerError('invalid release');
  }
  const { id, course_version: courseVersion, sentence_root: sentenceRoot, grammar_release: grammarRelease, packs } = value;
  if (!isSha256(id)) throw new PackPointerError('invalid release id');
  if (!isReleaseVersion(courseVersion)) throw new PackPointerError('invalid course_version');
  if (sentenceRoot !== null && !isSha256(sentenceRoot)) {
    throw new PackPointerError('invalid sentence_root');
  }
  if (grammarRelease !== null && (typeof grammarRelease !== 'string' || grammarRelease.length === 0)) {
    throw new PackPointerError('invalid grammar_release');
  }
  if (!Array.isArray(packs) || packs.length === 0) throw new PackPointerError('a release needs packs');
  const entries = packs.map(packEntry);
  let last = -1;
  for (const entry of entries) {
    const position = PACK_NAMES.indexOf(entry.name);
    if (position <= last) throw new PackPointerError(`packs out of order at ${entry.name}`);
    last = position;
  }
  return { id, course_version: courseVersion, sentence_root: sentenceRoot, grammar_release: grammarRelease, packs: entries };
}

/** Checks the pointer text's fields (not its digests). Throws PackPointerError. */
export function parsePackPointer(text: string, language: string): PackPointer {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new PackPointerError('pack.json is not JSON');
  }
  if (!isRecord(value) || !keysAre(value, 'schema,language,starter_lessons,max_file_bytes,current,previous')) {
    throw new PackPointerError('invalid pack.json keys');
  }
  if (value.schema !== PACK_POINTER_SCHEMA) throw new PackPointerError(`unsupported schema ${JSON.stringify(value.schema)}`);
  if (value.language !== language) throw new PackPointerError('pack.json is for another language');
  if (value.starter_lessons !== STARTER_LESSONS) throw new PackPointerError('unexpected starter_lessons');
  if (value.max_file_bytes !== MAX_PACK_FILE_BYTES) throw new PackPointerError('unexpected max_file_bytes');
  const current = release(value.current);
  const previous = value.previous === null ? null : release(value.previous);
  if (previous && previous.id === current.id) throw new PackPointerError('previous equals current');
  return {
    schema: PACK_POINTER_SCHEMA,
    language,
    starter_lessons: STARTER_LESSONS,
    max_file_bytes: MAX_PACK_FILE_BYTES,
    current,
    previous,
  };
}

/**
 * Checks the pointer pair: (a) the sidecar is 64 lowercase hex and "\n" and
 * equals the SHA-256 of the exact pointer bytes; then every field; then each
 * release's `id`. Throws PackPointerError.
 */
export async function verifyPackPointer(bytes: Uint8Array, sidecar: string, language: string): Promise<PackPointer> {
  const expected = SIDECAR.exec(sidecar)?.[1];
  if (expected === undefined) throw new PackPointerError('invalid pack.json.sha256');
  if ((await sha256(bytes)) !== expected) throw new PackPointerError('pack.json does not match its sidecar', 'pointer-mismatch');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new PackPointerError('pack.json is not UTF-8');
  }
  const pointer = parsePackPointer(text, language);
  const encoder = new TextEncoder();
  for (const item of [pointer.current, pointer.previous]) {
    if (item && (await sha256(encoder.encode(releaseIdSource(item)))) !== item.id) {
      throw new PackPointerError(`release id does not match release ${item.id}`);
    }
  }
  return pointer;
}

export type PackFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Fetches and checks the pointer pair of one language. Never throws. */
export async function fetchPackPointer(language: string, fetcher: PackFetch, signal?: AbortSignal): Promise<PointerResult> {
  if (!LANGUAGE.test(language)) return { ok: false, failure: 'invalid' };
  const base = `/content/${language}/packs/pack.json`;
  let bytes: Uint8Array;
  let sidecar: string;
  try {
    const [pointerResponse, sidecarResponse] = await Promise.all([
      fetcher(base, { cache: 'no-store', signal }),
      fetcher(`${base}.sha256`, { cache: 'no-store', signal }),
    ]);
    if (pointerResponse.status !== 200 || sidecarResponse.status !== 200) return { ok: false, failure: 'network' };
    bytes = new Uint8Array(await pointerResponse.arrayBuffer());
    sidecar = await sidecarResponse.text();
  } catch {
    return { ok: false, failure: signal?.aborted ? 'aborted' : 'network' };
  }
  try {
    return { ok: true, pointer: await verifyPackPointer(bytes, sidecar, language) };
  } catch (error) {
    return { ok: false, failure: error instanceof PackPointerError ? error.failure : 'invalid' };
  }
}
