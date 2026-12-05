/**
 * Content pack loader (App P2): installs whole packs of a verified pointer
 * into the app's existing stores through sinks, one pack file at a time.
 *
 * - Hashes: each pack file's size and SHA-256 before it is parsed; every
 *   member's SHA-256, then its identity (the sink's check), before any member
 *   of that file is looked up or stored. A failure stores nothing from that file.
 * - Journal: a record per (language, release id, pack) in the sentence
 *   database's `releases` store, key `pack:<language>:<release id>:<pack>`.
 *   Every change is one read-and-write transaction and raises the record's
 *   revision. Only a missing member this call observed turns a record back
 *   into 'staging', and only when the record still has the revision that call
 *   examined. A done file keeps its member paths and byte total. P2-A4: a
 *   stored row that cannot be read is replaced only by an installed record;
 *   until then a repair keeps its progress in memory, so the row stays the
 *   unreadable one every reader of the raw rows fails closed on.
 * - Commit: after the last file, every member of every file is looked up in
 *   its store again (files with a missing member are fetched once more), the
 *   pack's order and totals are checked, and only then is the record marked
 *   'installed' (the pointer files are stored after that, r9). Readers use
 *   only packs that installedPacks lists.
 * - Publication: the record becomes 'installed', and the current mark moves,
 *   only in one transaction that also finds every member a sink keeps in this
 *   database (sentence objects) still held (`atPublish`). If one has gone,
 *   nothing is written: its file is fetched once more and the publish tried
 *   again; still missing, the call answers storage-refused. So no reader ever
 *   sees a pack installed, or a release current, with a member missing at that
 *   moment; what deletes it later is the deleter's to guard (App P3's sweep).
 * - Current mark (r8): readers open the current release by its sentence
 *   starter. So every commit that writes the mark (any pack, a content pack
 *   included) reads, in that same transaction, the stored sentences-starter
 *   record of the release it names; when that record is installed, every
 *   sentence object it records (the root among them) must be held, else
 *   nothing is written and the call answers storage-refused. The previous
 *   release stays current until that starter is whole (its install refetches).
 *   P2-A: that record must first be certified (certifiedInventory: every file
 *   of the pointer's entry has a valid member list and byte total, ascending,
 *   with the entry's totals and the root); a record that cannot be (a missing,
 *   empty or unreadable list, wrong totals) refuses the commit the same way.
 * - Inventory (P2-A): the pass that publishes takes each file's list from
 *   this call's fetch, else from a valid list of the record it holds then, and
 *   checks the whole against the entry's order and totals on that pass; on a
 *   mismatch every file this call did not fetch is fetched again. So an
 *   installed record names exactly what was checked, whatever row it finds
 *   (another caller may have recreated it). An installed record that cannot
 *   be certified is never answered as already installed.
 * - Pointer files after publication (r9): a current install only admits its
 *   pointer files before the publish (`admitsDeferred`: a frozen release
 *   answers release-frozen and nothing is published) and stores them after
 *   it. A refused or interrupted install never changes what the offline
 *   routes serve; one interrupted after its publish leaves the previous
 *   pointer bytes in place, and its next current install rewrites them (holds).
 * - Pointer files: the record keeps the SHA-256 of the pack's pointer files.
 *   A current install asks their sink whether it serves exactly those bytes
 *   (`holds`) and fetches again the done files holding any it does not, then
 *   rewrites them.
 * - Already installed: answered only after every sink owning the pack's
 *   members passes its readiness check (`present` with no paths) and, for the
 *   current release, the current mark names it and its pointer files are held.
 * - Older records: a record written before `pointerFiles` existed (r3 shape)
 *   is read with no pointer files recorded, by every reader.
 * - Cancellation: the signal is honoured before each fetch, while a file is
 *   read, before each store and after each file; once the commit has started
 *   (the record, then the pointer files) the call finishes and answers success,
 *   unless the publish finds a member gone: the refetch honours the signal.
 * - Memory: one pack file (at most max_file_bytes) is held at a time, read
 *   into a buffer of its exact size. Hashing passes that buffer and member
 *   views of it to WebCrypto with no copy of our own.
 */
import { sentenceDb } from '@/lib/sentenceStorageDb';
import { decodePackFile, isPackMemberPath, type PackEntry, type PackFileRef, type PackName, type PackPointer, type PackRelease } from './packFormat';
import type { PackFailure, PackFetch } from './packPointer';

/** How long a database may take to open (a blocked upgrade waits for other tabs). */
export const STORAGE_OPEN_TIMEOUT_MS = 10_000;

export interface VerifiedMember {
  readonly path: string;
  readonly sha256: string;
  /** The member's bytes; a view into the pack file unless the member was deferred. */
  readonly data: Uint8Array;
}

/** Where members go. The first sink that accepts a path stores it. */
export interface PackSink {
  accepts(language: string, path: string): boolean;
  /** Members held back until every file of the pack is stored (mutable pointer files). */
  deferred?(language: string, path: string): boolean;
  /** The member's identity and content rules; runs before presence is looked up. */
  check(language: string, release: PackRelease, member: VerifiedMember): boolean;
  /**
   * The accepted, non-deferred paths already stored for this release; they are
   * not written again. Throws when the sink cannot serve what it stores (the
   * loader also calls it with no paths, as the readiness check of an installed pack).
   */
  present(language: string, release: PackRelease, paths: readonly string[]): Promise<ReadonlySet<string>>;
  /** The deferred members whose exact bytes (path and SHA-256) the sink serves now. */
  holds?(language: string, release: PackRelease, members: readonly { path: string; sha256: string }[]): Promise<ReadonlySet<string>>;
  /** Stores verified members; null when stored, else why not. */
  store(language: string, release: PackRelease, members: readonly VerifiedMember[]): Promise<PackFailure | null>;
  /**
   * r9: whether the sink will take these deferred members once the pack is
   * published (null), or why not (release-frozen). Writes nothing: the loader
   * asks before the publish and stores the members only after it.
   */
  admitsDeferred?(language: string, release: PackRelease, members: readonly VerifiedMember[]): Promise<PackFailure | null>;
  /**
   * For members this sink keeps in the journal's own database: `store` is the
   * object store the loader opens in the transaction that publishes the pack,
   * and `held` answers which of `paths` it holds then. It may await only
   * requests on that store. The pack is published only when all are held.
   */
  readonly atPublish?: {
    readonly store: string;
    held(store: { getKey(key: string): Promise<unknown> }, language: string, paths: readonly string[]): Promise<ReadonlySet<string>>;
  };
}

export interface PackLoaderDeps {
  readonly fetch: PackFetch;
  readonly sinks: readonly PackSink[];
  readonly now?: () => number;
  readonly openTimeoutMs?: number;
}

export interface InstallRequest {
  /** 'previous' only for a session pinned to it (FORMAT §10); new work uses 'current'. */
  readonly release: 'current' | 'previous';
  /** Installed in the pointer's order, so starter packs come first. */
  readonly packs: readonly PackName[];
  /** Also re-check installed packs and fetch the files whose members have gone (after an eviction). */
  readonly recheck?: boolean;
  readonly signal?: AbortSignal;
}

export interface PackOutcome {
  readonly pack: PackName;
  /** 'absent': this release has no such pack (for example sv has no grammar). */
  readonly state: 'installed' | 'already-installed' | 'absent';
  readonly filesFetched: number;
  readonly membersWritten: number;
  readonly membersSkipped: number;
}

export type InstallResult =
  | { readonly ok: true; readonly release: string; readonly packs: readonly PackOutcome[] }
  | {
      readonly ok: false;
      readonly failure: PackFailure;
      readonly release?: string;
      readonly pack?: PackName;
      readonly file?: string;
      readonly packs: readonly PackOutcome[];
    };

export interface PackInstallRecord {
  readonly schema: 1;
  readonly language: string;
  readonly release: string;
  readonly pack: PackName;
  readonly state: 'staging' | 'installed';
  readonly courseVersion: string;
  readonly sentenceRoot: string | null;
  /** Every file of the pack (SHA-256), pointer order. */
  readonly files: readonly string[];
  /** Files whose members are all stored, pointer order. */
  readonly filesDone: readonly string[];
  /** Member paths of each done file, by file SHA-256. */
  readonly fileMembers: Readonly<Record<string, readonly string[]>>;
  /** Member byte total of each done file, by file SHA-256. */
  readonly fileBytes: Readonly<Record<string, number>>;
  /** SHA-256 of each pointer (deferred) member of the pack, by path, as verified when its file was read. */
  readonly pointerFiles: Readonly<Record<string, string>>;
  /** Raised by every write; a change based on an older revision is not applied. */
  readonly revision: number;
  readonly updatedAt: number;
}

const PREFIX = 'pack:';
const CURRENT_PREFIX = 'packs-current:';

function recordKey(language: string, release: string, pack: PackName): string {
  return `${PREFIX}${language}:${release}:${pack}`;
}

function prefixRange(prefix: string): IDBKeyRange {
  return IDBKeyRange.bound(prefix, `${prefix}￿`);
}

function isRecord(value: unknown): value is PackInstallRecord {
  const row = value as PackInstallRecord | null;
  return !!row && typeof row === 'object' && row.schema === 1 && (row.state === 'staging' || row.state === 'installed') &&
    Array.isArray(row.files) && Array.isArray(row.filesDone) && typeof row.fileMembers === 'object' && row.fileMembers !== null &&
    typeof row.fileBytes === 'object' && row.fileBytes !== null &&
    (row.pointerFiles === undefined || (typeof row.pointerFiles === 'object' && row.pointerFiles !== null)) &&
    Number.isSafeInteger(row.revision);
}

/** A journal record as every reader sees it; an older record without `pointerFiles` has none recorded. */
function readRecord(value: unknown): PackInstallRecord | undefined {
  return isRecord(value) ? { ...value, pointerFiles: value.pointerFiles ?? {} } : undefined;
}

/** P2-A: a done file's member list and byte total as a reader may trust them (a list of member paths); else undefined. */
function recordedFile(record: PackInstallRecord, sha: string): { paths: readonly string[]; bytes: number } | undefined {
  const paths: unknown = record.fileMembers[sha];
  const bytes: unknown = record.fileBytes[sha];
  if (!Array.isArray(paths) || !paths.every((path) => isPackMemberPath(path))) return undefined;
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return undefined;
  return { paths, bytes };
}

/**
 * P2-A: the member paths of `record`, in order, when its inventory is complete
 * for `release` (the pointer's release it belongs to): its pack's entry has the
 * same files, each with a valid member list and byte total, ascending across
 * files, with the entry's member count and byte total, and a sentences-starter
 * names the release's root object. Otherwise null: a missing, empty, unreadable
 * or partial inventory never counts as complete. A record written before
 * pointerFiles existed is certified the same way.
 */
export function certifiedInventory(release: PackRelease, record: PackInstallRecord): readonly string[] | null {
  const entry = release.packs.find((candidate) => candidate.name === record.pack);
  if (!entry || record.release !== release.id || !sameList(record.files, entry.files.map((ref) => ref.sha256))) return null;
  const parts: { paths: readonly string[]; bytes: number }[] = [];
  for (const sha of record.files) {
    const part = recordedFile(record, sha);
    if (part === undefined) return null;
    parts.push(part);
  }
  try {
    checkTotals(entry, parts);
  } catch {
    return null;
  }
  const paths = parts.flatMap((part) => part.paths);
  if (entry.name === 'sentences-starter' && release.sentence_root !== null && !paths.includes(`sentences/objects/${release.sentence_root}.json`)) return null;
  return paths;
}

/** FORMAT §2: a sentence object is stored under the hash its own bytes have. */
const OBJECT_PATH = /^sentences\/objects\/([0-9a-f]{64})\.json$/;

class InstallStop extends Error {
  constructor(readonly failure: PackFailure, readonly file?: string) {
    super(failure);
  }
}

/** SHA-256 of `bytes`, lowercase hex, without copying them first. */
export async function digestHex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

/** Opens a database, or rejects after `ms` (a blocked upgrade otherwise waits until other tabs close it). */
export async function openWithin<T>(open: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(open),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('storage open timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A publish found members gone from their store; nothing was written (r7). */
class MissingAtPublish extends Error {
  constructor(readonly paths: readonly string[]) {
    super('pack members missing at publish');
  }
}

/** Members whose sink keeps them in this database, checked by the publishing transaction. */
interface PublishCheck {
  readonly sink: PackSink;
  readonly paths: readonly string[];
}

/**
 * One read-and-write transaction on a journal record and the language's
 * current mark. A changed record is stored with the next revision. Returns
 * the record after the change. With `publish`, the same transaction first
 * reads every listed member's store and, if one is not held, throws
 * MissingAtPublish and writes nothing (r7). With `mark` (the release the
 * current mark will name), it then takes that release's sentences-starter
 * record as it stands after this change and, if it is stored but cannot be
 * read (P2-A3), or installed but cannot be
 * certified (P2-A), or an object it names is not held (r8), throws
 * storage-refused and writes nothing.
 */
async function updateRecord(
  language: string,
  key: string,
  change: (stored: PackInstallRecord | undefined, mark: string | undefined) => PackInstallRecord,
  mark?: PackRelease,
  publish: readonly PublishCheck[] = [],
): Promise<PackInstallRecord> {
  const checks = publish.filter((check) => check.sink.atPublish !== undefined && check.paths.length > 0);
  const stores = new Set(['releases', ...checks.map((check) => check.sink.atPublish!.store)]);
  // r8: a commit that writes the mark also reads the objects of the starter it selects.
  if (mark !== undefined) stores.add('objects');
  const db = await sentenceDb();
  const tx = db.transaction([...stores], 'readwrite');
  const releases = tx.objectStore('releases');
  const done = tx.done;
  void done.catch(() => undefined);
  try {
    const missing: string[] = [];
    for (const { sink, paths } of checks) {
      const held = await sink.atPublish!.held(tx.objectStore(sink.atPublish!.store), language, paths);
      for (const path of paths) if (!held.has(path)) missing.push(path);
    }
    if (missing.length > 0) throw new MissingAtPublish(missing);
    const value: unknown = await releases.get(key);
    const stored = readRecord(value);
    const markKey = `${CURRENT_PREFIX}${language}`;
    const marked: unknown = await releases.get(markKey);
    let next = change(stored, typeof marked === 'string' ? marked : undefined);
    if (mark !== undefined) {
      // r8, P2-A: the mark moves only to a release whose starter, as it stands
      // after this transaction, is not installed, or is certified complete and
      // holds every sentence object it names (the root among them).
      const starterKey = recordKey(language, mark.id, 'sentences-starter');
      const starterValue: unknown = key === starterKey ? next : await releases.get(starterKey);
      const starter = key === starterKey ? next : readRecord(starterValue);
      // P2-A3: a starter row that is stored but cannot be read is not an absent
      // one; the mark does not move past it (the starter's install repairs it).
      if (starter === undefined && starterValue !== undefined) throw new InstallStop('storage-refused');
      if (starter?.state === 'installed') {
        const paths = certifiedInventory(mark, starter);
        if (paths === null) throw new InstallStop('storage-refused');
        const objects = tx.objectStore('objects');
        for (const path of paths) {
          const hash = OBJECT_PATH.exec(path)?.[1];
          if (hash !== undefined && (await objects.getKey(hash)) === undefined) throw new InstallStop('storage-refused');
        }
      }
    }
    // P2-A4: a stored row that cannot be read (P2-A3) is replaced only by an
    // installed record (a repair's publish, with a checked inventory). Until
    // then the change is answered and not written: a repair that fails or is
    // interrupted leaves the retained row as it was, and a cleanup that reads
    // every row still fails closed on it, not on an empty staging row it would
    // take for an abandoned download.
    const keepsUnreadable = stored === undefined && value !== undefined && next.state !== 'installed';
    if (next !== stored && !keepsUnreadable) {
      next = { ...next, revision: (stored?.revision ?? 0) + 1 };
      await releases.put(next, key);
    }
    if (mark !== undefined) await releases.put(mark.id, markKey);
    await done;
    return next;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function withDone(record: PackInstallRecord, file: string, paths: readonly string[], bytes: number, now: number): PackInstallRecord {
  const fileMembers = { ...record.fileMembers, [file]: paths };
  const fileBytes = { ...record.fileBytes, [file]: bytes };
  return { ...record, fileMembers, fileBytes, filesDone: record.files.filter((sha) => sha in fileMembers), updatedAt: now };
}

function withoutDone(record: PackInstallRecord, files: ReadonlySet<string>, now: number): PackInstallRecord {
  const fileMembers = Object.fromEntries(Object.entries(record.fileMembers).filter(([sha]) => !files.has(sha)));
  const fileBytes = Object.fromEntries(Object.entries(record.fileBytes).filter(([sha]) => !files.has(sha)));
  return { ...record, state: 'staging', fileMembers, fileBytes, filesDone: record.files.filter((sha) => sha in fileMembers), updatedAt: now };
}

function throwIfAborted(signal: AbortSignal | undefined, file?: string): void {
  if (signal?.aborted) throw new InstallStop('aborted', file);
}

/** Reads a response into a buffer of exactly `size` bytes; null when it is longer or shorter. */
async function readExact(response: Response, size: number): Promise<Uint8Array | null> {
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength === size ? bytes : null;
  }
  const out = new Uint8Array(size);
  const reader = response.body.getReader();
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.byteLength > size) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    out.set(value, offset);
    offset += value.byteLength;
  }
  return offset === size ? out : null;
}

async function fetchPackFile(language: string, ref: PackFileRef, fetcher: PackFetch, signal?: AbortSignal): Promise<Uint8Array> {
  let bytes: Uint8Array | null;
  try {
    const response = await fetcher(`/content/${language}/packs/${ref.file}`, { signal });
    if (response.status !== 200) throw new InstallStop('network', ref.file);
    bytes = await readExact(response, ref.bytes);
  } catch (error) {
    if (error instanceof InstallStop) throw error;
    throw new InstallStop(signal?.aborted ? 'aborted' : 'network', ref.file);
  }
  if (!bytes || (await digestHex(bytes)) !== ref.sha256) throw new InstallStop('hash-mismatch', ref.file);
  return bytes;
}

function sinkFor(sinks: readonly PackSink[], language: string, path: string, file?: string): PackSink {
  const sink = sinks.find((candidate) => candidate.accepts(language, path));
  if (!sink) throw new InstallStop('invalid', file);
  return sink;
}

/**
 * Fetches one pack file, checks its size and SHA-256, parses it and checks
 * every member's SHA-256, that a sentence object's name is that SHA-256 and,
 * when sinks are given, the member's identity. Throws InstallStop.
 */
async function fetchMembers(
  language: string,
  release: PackRelease,
  entry: PackEntry,
  ref: PackFileRef,
  fetcher: PackFetch,
  sinks: readonly PackSink[] | undefined,
  signal?: AbortSignal,
): Promise<VerifiedMember[]> {
  const bytes = await fetchPackFile(language, ref, fetcher, signal);
  let decoded;
  try {
    decoded = decodePackFile(bytes);
  } catch {
    throw new InstallStop('invalid', ref.file);
  }
  if (decoded.header.language !== language || decoded.header.pack !== entry.name) throw new InstallStop('invalid', ref.file);
  for (const member of decoded.members) {
    if ((await digestHex(member.data)) !== member.sha256) throw new InstallStop('hash-mismatch', ref.file);
    const named = OBJECT_PATH.exec(member.path)?.[1];
    if (named !== undefined && named !== member.sha256) throw new InstallStop('invalid', ref.file);
  }
  const members = decoded.members.map((member) => ({ path: member.path, sha256: member.sha256, data: member.data }));
  if (sinks) {
    for (const member of members) {
      if (!sinkFor(sinks, language, member.path, ref.file).check(language, release, member)) throw new InstallStop('invalid', ref.file);
    }
  }
  return members;
}

/** FORMAT §6/§8: members ascend across the pack's files, and match the declared totals. */
function checkTotals(entry: PackEntry, files: readonly { paths: readonly string[]; bytes: number }[], file?: string): void {
  let previous: string | undefined;
  let count = 0;
  let bytes = 0;
  for (const part of files) {
    for (const path of part.paths) {
      if (previous !== undefined && !(previous < path)) throw new InstallStop('invalid', file);
      previous = path;
      count++;
    }
    bytes += part.bytes;
  }
  if (count !== entry.members || bytes !== entry.member_bytes) throw new InstallStop('invalid', file);
}

function push<K, V>(groups: Map<K, V[]>, key: K, value: V): void {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}

async function installOne(
  language: string,
  release: PackRelease,
  entry: PackEntry,
  deps: PackLoaderDeps,
  request: InstallRequest,
): Promise<PackOutcome> {
  const now = deps.now ?? Date.now;
  const files = entry.files.map((ref) => ref.sha256);
  const key = recordKey(language, release.id, entry.name);
  const current = request.release === 'current';
  /** Installed, same files, no recheck and, for current, the current mark names this release. */
  let candidate = false;
  // Begin: never demotes a record (only an observed missing member does).
  let record = await updateRecord(language, key, (stored, mark) => {
    if (stored && sameList(stored.files, files)) {
      candidate = stored.state === 'installed' && !request.recheck && (!current || mark === release.id) && certifiedInventory(release, stored) !== null;
      return stored;
    }
    return {
      schema: 1, language, release: release.id, pack: entry.name, state: 'staging',
      courseVersion: release.course_version, sentenceRoot: release.sentence_root,
      files, filesDone: [], fileMembers: {}, fileBytes: {}, pointerFiles: {}, revision: 0, updatedAt: now(),
    };
  });
  const isDeferred = (path: string) => sinkFor(deps.sinks, language, path).deferred?.(language, path) === true;
  const donePaths = files.flatMap((sha) => recordedFile(record, sha)?.paths ?? []);
  if (candidate) {
    // Already installed, check 1: every sink owning the pack's other members can serve them (B6).
    for (const sink of new Set(donePaths.filter((path) => !isDeferred(path)).map((path) => sinkFor(deps.sinks, language, path)))) {
      await sink.present(language, release, []);
    }
  }
  // Check 2 (current only): the pointer files served now are this release's bytes (B9).
  const unheld = current ? await unheldPointers(language, release, deps.sinks, donePaths.filter(isDeferred), record.pointerFiles) : new Set<string>();
  if (candidate && unheld.size === 0) {
    return { pack: entry.name, state: 'already-installed', filesFetched: 0, membersWritten: 0, membersSkipped: 0 };
  }
  const deferred = new Map<PackSink, VerifiedMember[]>();
  /** Files processed in this call (members and byte total), including those holding a deferred member. */
  const processed = new Map<string, { paths: readonly string[]; bytes: number }>();
  /** P2-A: done files whose recorded list did not certify; fetched again. */
  const distrusted = new Set<string>();
  let filesFetched = 0;
  let membersWritten = 0;
  let membersSkipped = 0;

  let refetched = false;
  let committing = false;
  let verifiedPointers: Record<string, string> = {};
  for (;;) {
    for (const ref of entry.files) {
      if (processed.has(ref.sha256)) continue;
      const done = recordedFile(record, ref.sha256)?.paths;
      if (done && !distrusted.has(ref.sha256) && !done.some((path) => unheld.has(path))) continue;
      throwIfAborted(request.signal, ref.file);
      const members = await fetchMembers(language, release, entry, ref, deps.fetch, deps.sinks, request.signal);
      filesFetched++;
      const groups = new Map<PackSink, VerifiedMember[]>();
      let holdsDeferred = false;
      for (const member of members) {
        const sink = sinkFor(deps.sinks, language, member.path, ref.file);
        if (sink.deferred?.(language, member.path)) {
          // Copied out so the file buffer can go; a file holding one is marked done only at commit.
          if (!deferred.has(sink) || !deferred.get(sink)!.some((held) => held.path === member.path)) {
            push(deferred, sink, { ...member, data: member.data.slice() });
          }
          holdsDeferred = true;
        } else {
          push(groups, sink, member);
        }
      }
      for (const [sink, group] of groups) {
        const present = await sink.present(language, release, group.map((member) => member.path));
        const missing = group.filter((member) => !present.has(member.path));
        membersSkipped += group.length - missing.length;
        membersWritten += missing.length;
        throwIfAborted(request.signal, ref.file);
        if (missing.length > 0) {
          const failure = await sink.store(language, release, missing);
          if (failure) throw new InstallStop(failure, ref.file);
        }
      }
      const paths = members.map((member) => member.path);
      const bytes = members.reduce((sum, member) => sum + member.data.byteLength, 0);
      processed.set(ref.sha256, { paths, bytes });
      if (!holdsDeferred) {
        record = await updateRecord(language, key, (stored) => withDone(stored ?? record, ref.sha256, paths, bytes, now()));
      }
      throwIfAborted(request.signal, ref.file);
    }

    // P2-A: the inventory this pass may publish: each file's list from this
    // call's fetch, else the record's valid list. It must match the entry's
    // order and totals on every pass; if it does not, the files this call did
    // not fetch are fetched again (a recreated row, or a list an older build
    // left); a mismatch in what this call fetched itself answers invalid.
    const parts = new Map<string, { paths: readonly string[]; bytes: number }>();
    for (const sha of files) parts.set(sha, processed.get(sha) ?? recordedFile(record, sha) ?? { paths: [], bytes: 0 });
    try {
      checkTotals(entry, files.map((sha) => parts.get(sha)!));
    } catch (error) {
      const recorded = files.filter((sha) => !processed.has(sha) && !distrusted.has(sha));
      if (recorded.length === 0) throw error;
      for (const sha of recorded) distrusted.add(sha);
      continue;
    }
    // Completeness: every non-deferred member of every file must be in its store now.
    const byFile = new Map<string, readonly string[]>();
    for (const sha of files) byFile.set(sha, parts.get(sha)!.paths);
    const bySink = new Map<PackSink, string[]>();
    const fileOf = new Map<string, string>();
    for (const [sha, paths] of byFile) {
      for (const path of paths) {
        const sink = sinkFor(deps.sinks, language, path);
        if (sink.deferred?.(language, path)) continue;
        push(bySink, sink, path);
        fileOf.set(path, sha);
      }
    }
    const incomplete = new Set<string>();
    for (const [sink, paths] of bySink) {
      const present = await sink.present(language, release, paths);
      for (const path of paths) if (!present.has(path)) incomplete.add(fileOf.get(path)!);
    }
    if (incomplete.size === 0) {
      if (!committing) {
        throwIfAborted(request.signal);
        // Commit. Pointer files describe the current release only: a previous
        // release never writes them. r9: here they are only admitted (a frozen
        // release answers release-frozen before anything is published); they
        // are stored after the publish below.
        if (current) {
          for (const [sink, members] of deferred) {
            const failure = (await sink.admitsDeferred?.(language, release, members)) ?? null;
            if (failure) throw new InstallStop(failure);
          }
        }
        verifiedPointers = Object.fromEntries([...deferred.values()].flat().map((member) => [member.path, member.sha256]));
        committing = true;
      }
      // Publish (r7): installed, and current, only in a transaction that finds
      // every member its sink keeps in this database still held; with the
      // inventory this pass checked (P2-A), every file, whatever row it finds.
      try {
        await updateRecord(language, key, (stored) => {
          let next = stored ?? record;
          for (const [sha, part] of parts) next = withDone(next, sha, part.paths, part.bytes, now());
          return { ...next, state: 'installed', pointerFiles: { ...next.pointerFiles, ...verifiedPointers }, updatedAt: now() };
        }, current ? release : undefined, [...bySink].map(([sink, paths]) => ({ sink, paths })));
      } catch (error) {
        if (!(error instanceof MissingAtPublish)) throw error;
        for (const path of error.paths) incomplete.add(fileOf.get(path)!);
      }
      if (incomplete.size === 0) {
        // r9: the pointer files, only once the pack is published, so a refused
        // or interrupted install never changes what the offline routes serve.
        if (current) {
          for (const [sink, members] of deferred) {
            const failure = await sink.store(language, release, members);
            if (failure) throw new InstallStop(failure);
          }
        }
        for (const group of deferred.values()) membersWritten += current ? group.length : 0;
        return { pack: entry.name, state: 'installed', filesFetched, membersWritten, membersSkipped };
      }
    }
    if (refetched) throw new InstallStop('storage-refused');
    // Invalidate only the revision this check examined; a newer one (another
    // caller repaired or committed it) is looked at again instead.
    const examined = record;
    let stale = false;
    record = await updateRecord(language, key, (stored) => {
      if (stored && stored.revision !== examined.revision) {
        stale = true;
        return stored;
      }
      return withoutDone(stored ?? examined, incomplete, now());
    });
    if (stale) continue;
    refetched = true;
    for (const sha of incomplete) processed.delete(sha);
  }
}

/** The given pointer paths whose sink does not serve the recorded bytes now (no recorded SHA-256, or no `holds`: not served). */
async function unheldPointers(
  language: string,
  release: PackRelease,
  sinks: readonly PackSink[],
  paths: readonly string[],
  recorded: Readonly<Record<string, string>>,
): Promise<Set<string>> {
  const unheld = new Set<string>();
  const bySink = new Map<PackSink, { path: string; sha256: string }[]>();
  for (const path of paths) {
    const sha256 = recorded[path];
    if (sha256 === undefined) unheld.add(path);
    else push(bySink, sinkFor(sinks, language, path), { path, sha256 });
  }
  for (const [sink, members] of bySink) {
    const held = sink.holds ? await sink.holds(language, release, members) : new Set<string>();
    for (const member of members) if (!held.has(member.path)) unheld.add(member.path);
  }
  return unheld;
}

function failureOf(error: unknown): { failure: PackFailure; file?: string } {
  if (error instanceof InstallStop) return { failure: error.failure, file: error.file };
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return { failure: 'storage-refused' };
  return { failure: 'storage-unavailable' };
}

/**
 * Installs the asked packs of the pointer's current or previous release.
 * Never throws: a failure answers ok false with the first failure, and the
 * packs finished before it stay installed. No deduplication: concurrent calls
 * are safe (idempotent writes, transactional journal) and each honours only
 * its own signal; callers that want one download share their own promise.
 */
export async function installPacks(pointer: PackPointer, request: InstallRequest, deps: PackLoaderDeps): Promise<InstallResult> {
  const release = request.release === 'current' ? pointer.current : pointer.previous;
  const outcomes: PackOutcome[] = [];
  if (!release) return { ok: false, failure: 'release-gone', packs: outcomes };
  try {
    await openWithin(() => sentenceDb(), deps.openTimeoutMs ?? STORAGE_OPEN_TIMEOUT_MS);
  } catch {
    return { ok: false, failure: 'storage-unavailable', packs: outcomes };
  }
  const wanted = new Set(request.packs);
  for (const name of request.packs) {
    if (!release.packs.some((entry) => entry.name === name)) {
      outcomes.push({ pack: name, state: 'absent', filesFetched: 0, membersWritten: 0, membersSkipped: 0 });
    }
  }
  for (const entry of release.packs) {
    if (!wanted.has(entry.name)) continue;
    try {
      outcomes.push(await installOne(pointer.language, release, entry, deps, request));
    } catch (error) {
      return { ok: false, ...failureOf(error), release: release.id, pack: entry.name, packs: outcomes };
    }
  }
  return { ok: true, release: release.id, packs: outcomes };
}

export type VerifiedPackResult = { readonly ok: true } | { readonly ok: false; readonly failure: PackFailure; readonly file?: string };

/**
 * Fetches and verifies one pack without opening any store (P3's in-memory
 * fallback when objects cannot be stored). `onFile` gets each file's verified
 * members, views into that file's buffer, before the next file is fetched;
 * copy what you keep. With `sinks`, every member must pass a sink's check.
 * Order and totals are checked after the last file. An absent pack answers ok
 * with no call.
 */
export async function fetchVerifiedPack(
  pointer: PackPointer,
  request: { readonly release: 'current' | 'previous'; readonly pack: PackName; readonly signal?: AbortSignal },
  deps: { readonly fetch: PackFetch; readonly sinks?: readonly PackSink[] },
  onFile: (members: readonly VerifiedMember[]) => void | Promise<void>,
): Promise<VerifiedPackResult> {
  const release = request.release === 'current' ? pointer.current : pointer.previous;
  if (!release) return { ok: false, failure: 'release-gone' };
  const entry = release.packs.find((candidate) => candidate.name === request.pack);
  if (!entry) return { ok: true };
  const parts: { paths: readonly string[]; bytes: number }[] = [];
  try {
    for (const ref of entry.files) {
      throwIfAborted(request.signal, ref.file);
      const members = await fetchMembers(pointer.language, release, entry, ref, deps.fetch, deps.sinks, request.signal);
      parts.push({ paths: members.map((member) => member.path), bytes: members.reduce((sum, member) => sum + member.data.byteLength, 0) });
      await onFile(members);
    }
    checkTotals(entry, parts);
    return { ok: true };
  } catch (error) {
    const { failure, file } = failureOf(error);
    return { ok: false, failure: error instanceof InstallStop ? failure : 'invalid', file };
  }
}

async function readJournal<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    await openWithin(() => sentenceDb(), STORAGE_OPEN_TIMEOUT_MS);
    return await work();
  } catch {
    return fallback;
  }
}

/** Every pack record of a language (or of every language), staging ones included. Never rejects: [] when storage fails. */
export function packRecords(language?: string): Promise<PackInstallRecord[]> {
  return readJournal(async () => {
    const values: unknown[] = await (await sentenceDb()).getAll('releases', prefixRange(language === undefined ? PREFIX : `${PREFIX}${language}:`));
    return values.flatMap((value) => readRecord(value) ?? []);
  }, []);
}

/** The committed packs of a language: the only ones a reader may use. Never rejects: [] when storage fails. */
export async function installedPacks(language: string): Promise<PackInstallRecord[]> {
  return (await packRecords(language)).filter((record) => record.state === 'installed');
}

/** The release id of the last committed install of the pointer's current release. Never rejects. */
export function currentPackRelease(language: string): Promise<string | undefined> {
  return readJournal(async () => {
    const value: unknown = await (await sentenceDb()).get('releases', `${CURRENT_PREFIX}${language}`);
    return typeof value === 'string' ? value : undefined;
  }, undefined);
}

/**
 * Drops the records (staging or installed) of releases the pointer no longer
 * names, keeping current and previous, and a current mark that names a
 * dropped release. Stored members stay: sentence objects are shared by hash
 * and trimmed by the sentence cache and its prune; content files are evicted
 * through the offline ledger. Never rejects: answers how many records went,
 * 0 when storage fails (then nothing was dropped).
 */
export function prunePackRecords(pointer: PackPointer): Promise<number> {
  return readJournal(async () => {
    const keep = new Set([pointer.current.id, pointer.previous?.id]);
    const db = await sentenceDb();
    const tx = db.transaction('releases', 'readwrite');
    let dropped = 0;
    const work = (async () => {
      let cursor = await tx.store.openCursor(prefixRange(`${PREFIX}${pointer.language}:`));
      while (cursor) {
        const record = readRecord(cursor.value);
        // P2-A3: a row that cannot be read stays while its key names a kept
        // release, so a reader that inspects every row (P3's sweep) still finds
        // it and fails closed; the next install of that pack repairs it.
        const rowKey = String(cursor.key);
        const kept = record ? keep.has(record.release) : [...keep].some((id) => id !== undefined && rowKey.startsWith(`${PREFIX}${pointer.language}:${id}:`));
        if (!kept) {
          await cursor.delete();
          dropped++;
        }
        cursor = await cursor.continue();
      }
      const currentKey = `${CURRENT_PREFIX}${pointer.language}`;
      const current: unknown = await tx.store.get(currentKey);
      if (current !== undefined && !keep.has(current as string)) await tx.store.delete(currentKey);
    })();
    const failed = (await Promise.allSettled([work, tx.done])).find((result) => result.status === 'rejected');
    if (failed) throw (failed as PromiseRejectedResult).reason;
    return dropped;
  }, 0);
}
