/**
 * Content pack format (App P1): the pack file (`polku.pack/1`) and the
 * per-language pointer (`polku.packs/1`) that the pack builder writes and the
 * client pack loader (P2) reads. App-internal: no other lane reads it.
 *
 * A pack file is one static file holding whole content files ("members")
 * byte for byte:
 *
 *   "POLKUPACK1\n"
 *   <header length H, decimal ASCII, no leading zeros> "\n"
 *   <H bytes: the header, JSON in UTF-8>
 *   <member bytes, concatenated in header order, nothing between or after>
 *
 * Pure: no fs, fetch, DOM, crypto or clock. Erasable TypeScript only: this
 * module is also loaded by plain Node 24 type stripping
 * (scripts/content/build-packs.mjs).
 */

export const PACK_FILE_SCHEMA = "polku.pack/1";
export const PACK_POINTER_SCHEMA = "polku.packs/1";
export const PACK_MAGIC = "POLKUPACK1\n";
/** The starter boundary: the first 200 lessons per language. */
export const STARTER_LESSONS = 200;
/** The largest pack file: 25 MiB, the Cloudflare Pages per-file limit. */
export const MAX_PACK_FILE_BYTES = 25 * 1024 * 1024;

/** Every pack name, in the order a release lists them. */
export const PACK_NAMES = [
  "flashcards-starter",
  "sentences-starter",
  "grammar",
  "flashcards-further",
  "sentences-further",
  "search",
] as const;
export type PackName = (typeof PACK_NAMES)[number];
export const STARTER_PACKS: readonly PackName[] = ["flashcards-starter", "sentences-starter", "grammar"];

export class PackFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackFormatError";
  }
}

const encoder = new TextEncoder();
const SHA256 = /^[0-9a-f]{64}$/;
const LANGUAGE = /^[a-z][a-z0-9-]{0,15}$/;
const MAX_HEADER_DIGITS = 10;

/** A SHA-256 digest as every pack field carries it: a string of 64 lowercase hex characters, nothing else. */
export function isSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}

export function isPackName(value: unknown): value is PackName {
  return typeof value === "string" && (PACK_NAMES as readonly string[]).includes(value);
}

/**
 * A member path: the file's path under /content/<language>/, "/"-separated,
 * 1 to 512 UTF-8 bytes; no empty, "." or ".." segment; no "\", ":" or
 * control character. Examples: "manifest.json", "chunks/6e4bf510/001.json",
 * "sentences/objects/<sha256>.json".
 */
export function isPackMemberPath(path: unknown): path is string {
  if (typeof path !== "string" || path.length === 0) return false;
  if (encoder.encode(path).byteLength > 512) return false;
  for (const segment of path.split("/")) {
    if (segment.length === 0 || segment === "." || segment === "..") return false;
    if (/[\\:\u0000-\u001f\u007f]/.test(segment)) return false;
  }
  return true;
}

export interface PackMemberEntry {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface PackMemberData {
  readonly path: string;
  readonly sha256: string;
  readonly data: Uint8Array;
}

export interface PackFileHeader {
  readonly schema: typeof PACK_FILE_SCHEMA;
  readonly language: string;
  readonly pack: PackName;
  readonly members: readonly PackMemberEntry[];
}

function checkMembers(language: string, pack: string, members: readonly PackMemberEntry[]): void {
  if (!LANGUAGE.test(language)) throw new PackFormatError(`invalid language ${JSON.stringify(language)}`);
  if (!isPackName(pack)) throw new PackFormatError(`invalid pack name ${JSON.stringify(pack)}`);
  if (members.length === 0) throw new PackFormatError(`${language} ${pack}: a pack file needs at least one member`);
  let previous: string | null = null;
  for (const member of members) {
    if (!isPackMemberPath(member.path)) throw new PackFormatError(`invalid member path ${JSON.stringify(member.path)}`);
    if (previous !== null && !(previous < member.path)) {
      throw new PackFormatError(`members are not in ascending path order at ${member.path}`);
    }
    if (!Number.isSafeInteger(member.bytes) || member.bytes < 0) throw new PackFormatError(`invalid size for ${member.path}`);
    if (!isSha256(member.sha256)) throw new PackFormatError(`invalid sha256 for ${member.path}`);
    previous = member.path;
  }
}

function headerJson(language: string, pack: string, members: readonly PackMemberEntry[]): string {
  return JSON.stringify({
    schema: PACK_FILE_SCHEMA,
    language,
    pack,
    members: members.map((member) => ({ path: member.path, bytes: member.bytes, sha256: member.sha256 })),
  });
}

/** The exact byte size of the pack file that holds `members`. */
export function packFileSize(language: string, pack: PackName, members: readonly PackMemberEntry[]): number {
  const header = encoder.encode(headerJson(language, pack, members)).byteLength;
  let body = 0;
  for (const member of members) body += member.bytes;
  return encoder.encode(`${PACK_MAGIC}${header}\n`).byteLength + header + body;
}

/** Encodes one pack file. Members must be in ascending path order; `sha256` is the caller's. */
export function encodePackFile(language: string, pack: PackName, members: readonly PackMemberData[]): Uint8Array {
  const entries = members.map((member) => ({ path: member.path, bytes: member.data.byteLength, sha256: member.sha256 }));
  checkMembers(language, pack, entries);
  const header = encoder.encode(headerJson(language, pack, entries));
  const prefix = encoder.encode(`${PACK_MAGIC}${header.byteLength}\n`);
  let total = prefix.byteLength + header.byteLength;
  for (const member of members) total += member.data.byteLength;
  const out = new Uint8Array(total);
  out.set(prefix, 0);
  out.set(header, prefix.byteLength);
  let offset = prefix.byteLength + header.byteLength;
  for (const member of members) {
    out.set(member.data, offset);
    offset += member.data.byteLength;
  }
  return out;
}

export interface DecodedPackFile {
  readonly header: PackFileHeader;
  /** Each member's bytes as a view into the decoded file. Hashes are not checked here. */
  readonly members: readonly (PackMemberEntry & { readonly data: Uint8Array })[];
}

/** Parses and checks a pack file's framing and header. The caller checks every member's SHA-256. */
export function decodePackFile(bytes: Uint8Array): DecodedPackFile {
  const magic = encoder.encode(PACK_MAGIC);
  if (bytes.byteLength < magic.byteLength || magic.some((value, index) => bytes[index] !== value)) {
    throw new PackFormatError("not a pack file");
  }
  let cursor = magic.byteLength;
  let digits = "";
  while (cursor < bytes.byteLength && bytes[cursor] !== 0x0a) {
    const value = bytes[cursor];
    if (value < 0x30 || value > 0x39 || digits.length >= MAX_HEADER_DIGITS) throw new PackFormatError("invalid header length");
    digits += String.fromCharCode(value);
    cursor += 1;
  }
  if (cursor >= bytes.byteLength || digits.length === 0 || (digits.length > 1 && digits[0] === "0")) {
    throw new PackFormatError("invalid header length");
  }
  cursor += 1;
  const headerLength = Number(digits);
  if (headerLength === 0 || cursor + headerLength > bytes.byteLength) throw new PackFormatError("truncated header");
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(cursor, cursor + headerLength)));
  } catch {
    throw new PackFormatError("header is not UTF-8 JSON");
  }
  cursor += headerLength;
  const record = header as Record<string, unknown> | null;
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).join(",") !== "schema,language,pack,members" ||
    record.schema !== PACK_FILE_SCHEMA ||
    typeof record.language !== "string" ||
    typeof record.pack !== "string" ||
    !Array.isArray(record.members)
  ) {
    throw new PackFormatError("invalid header");
  }
  const entries: PackMemberEntry[] = [];
  for (const raw of record.members as unknown[]) {
    const member = raw as Record<string, unknown> | null;
    if (!member || typeof member !== "object" || Array.isArray(member) || Object.keys(member).join(",") !== "path,bytes,sha256") {
      throw new PackFormatError("invalid member entry");
    }
    entries.push({ path: member.path as string, bytes: member.bytes as number, sha256: member.sha256 as string });
  }
  checkMembers(record.language, record.pack, entries);
  let body = 0;
  for (const entry of entries) body += entry.bytes;
  if (cursor + body !== bytes.byteLength) throw new PackFormatError("member bytes do not match the file size");
  const members = entries.map((entry) => {
    const data = bytes.subarray(cursor, cursor + entry.bytes);
    cursor += entry.bytes;
    return { ...entry, data };
  });
  return {
    header: { schema: PACK_FILE_SCHEMA, language: record.language, pack: record.pack as PackName, members: entries },
    members,
  };
}

/**
 * Splits a pack's members (ascending path order) into pack files of at most
 * `maxFileBytes` each: members are taken in order and a new file starts when
 * the next member would push the current file over the limit. A member that
 * does not fit in a file of its own is an error.
 */
export function splitPackParts(
  language: string,
  pack: PackName,
  members: readonly PackMemberEntry[],
  maxFileBytes: number = MAX_PACK_FILE_BYTES
): PackMemberEntry[][] {
  checkMembers(language, pack, members);
  const empty = encoder.encode(headerJson(language, pack, [])).byteLength;
  const magic = encoder.encode(PACK_MAGIC).byteLength;
  const parts: PackMemberEntry[][] = [];
  let current: PackMemberEntry[] = [];
  let entryBytes = 0;
  let body = 0;
  const sizeWith = (entry: number, data: number, count: number) => {
    const header = empty + entry + Math.max(0, count - 1);
    return magic + String(header).length + 1 + header + data;
  };
  for (const member of members) {
    const entry = encoder.encode(JSON.stringify({ path: member.path, bytes: member.bytes, sha256: member.sha256 })).byteLength;
    if (sizeWith(entry, member.bytes, 1) > maxFileBytes) {
      throw new PackFormatError(`${language} ${pack}: ${member.path} does not fit in one pack file`);
    }
    if (current.length > 0 && sizeWith(entryBytes + entry, body + member.bytes, current.length + 1) > maxFileBytes) {
      parts.push(current);
      current = [];
      entryBytes = 0;
      body = 0;
    }
    current.push(member);
    entryBytes += entry;
    body += member.bytes;
  }
  parts.push(current);
  return parts;
}

/** A pack file's name in /content/<language>/packs/: its own SHA-256. */
export function packFileName(sha256: string): string {
  if (!isSha256(sha256)) throw new PackFormatError("invalid pack sha256");
  return `${sha256}.pack`;
}

export interface PackFileRef {
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface PackEntry {
  readonly name: PackName;
  readonly starter: boolean;
  readonly members: number;
  readonly member_bytes: number;
  readonly files: readonly PackFileRef[];
}

export interface PackRelease {
  readonly id: string;
  readonly course_version: string;
  readonly sentence_root: string | null;
  readonly grammar_release: string | null;
  readonly packs: readonly PackEntry[];
}

export interface PackPointer {
  readonly schema: typeof PACK_POINTER_SCHEMA;
  readonly language: string;
  readonly starter_lessons: number;
  readonly max_file_bytes: number;
  readonly current: PackRelease;
  readonly previous: PackRelease | null;
}

function releaseBody(release: Omit<PackRelease, "id">) {
  return {
    course_version: release.course_version,
    sentence_root: release.sentence_root,
    grammar_release: release.grammar_release,
    packs: release.packs.map((pack) => ({
      name: pack.name,
      starter: pack.starter,
      members: pack.members,
      member_bytes: pack.member_bytes,
      files: pack.files.map((file) => ({ file: file.file, sha256: file.sha256, bytes: file.bytes })),
    })),
  };
}

/** The text whose SHA-256 (UTF-8, no newline) is a release's `id`. */
export function releaseIdSource(release: Omit<PackRelease, "id">): string {
  return JSON.stringify(releaseBody(release));
}

function releaseJson(release: PackRelease) {
  return { id: release.id, ...releaseBody(release) };
}

/** The exact `pack.json` text: fixed key order, two-space indent, one trailing newline. */
export function encodePointer(pointer: PackPointer): string {
  return `${JSON.stringify(
    {
      schema: PACK_POINTER_SCHEMA,
      language: pointer.language,
      starter_lessons: pointer.starter_lessons,
      max_file_bytes: pointer.max_file_bytes,
      current: releaseJson(pointer.current),
      previous: pointer.previous === null ? null : releaseJson(pointer.previous),
    },
    null,
    2
  )}\n`;
}
