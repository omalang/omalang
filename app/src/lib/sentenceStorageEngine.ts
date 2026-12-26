import { sentenceDb, readObject, saveObject, sha256, pinSentenceObjects, pinnedSentenceObjects, MAX_SENTENCE_OBJECT_BYTES } from './sentenceStorageDb';
import { expandSentence, NUMBER_FREE_POLICY, savedSentenceId, sentenceEligible, type BootstrapDirectory, type BootstrapField, type BootstrapPage, type BootstrapPageEntry, type CompactSentence, type Directory, type Rows, type SentenceMeta, type SentenceRoot, type StorageRequest, type StorageSelection } from './sentenceStorageTypes';

const decoder = new TextDecoder();
const hashPattern = /^[a-f0-9]{64}$/;
/** The publisher gives a release the second policy when it has a gap over several
 *  words, so that an app from before those gaps refuses it. */
const SENTENCE_POLICIES: ReadonlySet<string> = new Set(['card-only/bootstrap-64-16-v1', 'card-only/bootstrap-64-16-v2', NUMBER_FREE_POLICY]);
export const PRUNE_BATCH_OBJECTS = 500;
export const WARM_SENTENCES_PER_CARD = 3;
/** The most bytes of refused objects an engine keeps in memory. */
const MAX_UNSAVED_BYTES = 16 * 1024 * 1024;
// Match the publisher's sorted compact UTF-8 JSON, including its final newline.
// Build strings directly: JSON.stringify(object) reorders numeric-looking keys.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '['+value.map(canonicalJson).join(',')+']';
  if (value !== null && typeof value === 'object') return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalJson((value as Record<string,unknown>)[key])).join(',')+'}';
  return JSON.stringify(value);
}
type IndexPage<T> = Rows<T> | Directory;
/** Lower scores rank first. The curve version keeps saved orders separate when the scale changes. */
export const WEIGHT_SCALE = 4;
export const WEIGHT_CURVE_VERSION = 'polku-cloze-exposure-weight-v2';
export const RANK_VERSION = 'omalang-sentence-rank-v4';
/** A weights page carries its release pin and scale alongside the rows so the
 *  engine can reject a table from another course version. */
interface WeightsPage { kind: string; rows?: Record<string, number>; course_version?: string; scale?: number; encoding?: string; count?: number; packed?: string }

/** A weights object stores ascending card numbers as comma-separated base-36 delta and value pairs. */
export function unpackWeights(doc: WeightsPage): Record<string, number> {
  if (doc.encoding !== 'delta-b36-v1' || typeof doc.packed !== 'string') throw new Error('Unknown sentence weights encoding');
  const rows: Record<string, number> = {};
  let card = 0;
  for (const pair of doc.packed.split(',')) {
    if (!pair) continue;
    const dot = pair.indexOf('.');
    const delta = parseInt(pair.slice(0, dot), 36), value = parseInt(pair.slice(dot + 1), 36);
    if (dot < 1 || !Number.isInteger(delta) || !Number.isInteger(value)) throw new Error('Invalid sentence weights');
    card += delta;
    rows[String(card)] = value;
  }
  if (Object.keys(rows).length !== doc.count) throw new Error('Invalid sentence weights');
  return rows;
}
/** The weights' cards in their packed order (ascending), which `ranks` is positional over. */
export function packedWeightCards(doc: WeightsPage): string[] {
  if (doc.encoding !== 'delta-b36-v1' || typeof doc.packed !== 'string') throw new Error('Unknown sentence weights encoding');
  const cards: string[] = [];
  let card = 0;
  for (const pair of doc.packed.split(',')) {
    if (!pair) continue;
    card += parseInt(pair.slice(0, pair.indexOf('.')), 36);
    cards.push(String(card));
  }
  return cards;
}

/** `fixed2-b64-v1` card ranks: each release card's
 *  0-based first-lesson path rank, `width` base-64 digits per card in the
 *  pinned weights' card order; all digits at their maximum = not on the path. */
export interface RanksDoc { kind?: string; course_version?: string; encoding?: string; width?: number; alphabet?: string; count?: number; ranks?: string; weights?: string }

/** card -> rank, or -1 for a card with no path lesson. Throws on anything
 *  that does not line up with the pinned weights. */
export function unpackRanks(doc: RanksDoc, cards: readonly string[], weightsHash: string): Map<string, number> {
  if (doc.kind !== 'ranks' || doc.encoding !== 'fixed2-b64-v1' || doc.weights !== weightsHash) throw new Error('Unknown sentence ranks');
  const width = doc.width, alphabet = doc.alphabet, ranks = doc.ranks;
  if (!Number.isInteger(width) || (width as number) < 1 || (width as number) > 4 || typeof alphabet !== 'string' ||
      alphabet.length !== 64 || new Set(alphabet).size !== 64) throw new Error('Invalid sentence ranks');
  if (doc.count !== cards.length || typeof ranks !== 'string' || ranks.length !== cards.length * (width as number)) throw new Error('Invalid sentence ranks');
  const digit = new Map(Array.from(alphabet, (ch, i) => [ch, i]));
  const missing = 64 ** (width as number) - 1;
  const table = new Map<string, number>();
  for (let i = 0; i < cards.length; i++) {
    let value = 0;
    for (let k = 0; k < (width as number); k++) {
      const d = digit.get(ranks[i * (width as number) + k]);
      if (d === undefined) throw new Error('Invalid sentence ranks');
      value = value * 64 + d;
    }
    table.set(cards[i], value === missing ? -1 : value);
  }
  return table;
}

/** Where a learner stands on the path (spec r2 §2), from the release's ranks:
 *  r is the lowest rank among release cards they do not know; maxRank the
 *  highest rank among the ones they do (-1 for none); offPath whether they
 *  know a card that has no path lesson (its sentences are not in the index). */
export function placeLearner(ranks: ReadonlyMap<string, number>, membership: readonly string[]): { rank: number; maxRank: number; offPath: boolean } {
  const known = new Set(membership);
  let rank = Infinity, top = -1, maxRank = -1, offPath = false;
  for (const [card, value] of ranks) {
    if (value < 0) { if (known.has(card)) offPath = true; continue; }
    if (value > top) top = value;
    if (known.has(card)) { if (value > maxRank) maxRank = value; }
    else if (value < rank) rank = value;
  }
  return { rank: rank === Infinity ? top + 1 : rank, maxRank, offPath };
}

/** New sentences: [1, grammarUnknown, unseenLemma, lemmaServed/weight, unseenSentence, freshContext, requiredCards, P, sentenceId, token, occurrenceId].
 *  Due sentences: [0, dueAt, 0, ...] of the same length. `dueAt` must stay at index 1: the due
 *  range of the stored order and `rank[1]` read it there.
 *  A low P is a useful word, so the lower P comes first; a word with no P comes last. */
type Rank = [number, number, number, number, number, number, number, number, string, number, string];
class DiscoveryWindowEnd extends Error {}
class SentenceNumberError extends Error {}
function requireNumberFree(meta: SentenceMeta): void {
  if (meta[4] !== null || meta[7] !== null) throw new SentenceNumberError('Sentence row still holds a number');
}
/** Failures to get an object at all (no network, or not found there), as against damaged content. */
const unavailable = new WeakSet<Error>();

/** A search window ends at this many sentences or blanks. */
const WINDOW = { sentences: 16, occurrences: 64 };
/** It goes on to these while its best is a new sentence with grammar the learner doesn't know. */
const WIDE_WINDOW = { sentences: 64, occurrences: 256 };

/** How long a pointer read ahead of a session stays fresh enough to adopt. */
const PREPARED_RELEASE_MS = 30_000;

/** Prefetch runs the walk's next metadata lookups in parallel, after the walk's
 *  own first postings and metadata lookups, inside the window's four-object
 *  credit. It never adds requests and never takes the credit the walk
 *  needs first. */
const PREFETCH_CONCURRENCY = 8;
const PREFETCH_SENTENCES = 64;

async function runPool<T>(items: readonly T[], limit: number, task: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0;
  const worker = async () => { while (next < items.length) { const item = items[next++]; try { await task(item); } catch { /* the walk retries sequentially */ } } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
/** The root's bootstrap index field when well-formed and of a known key;
 *  anything else is treated as absent (the postings walk serves). */
export function bootstrapField(root: SentenceRoot): BootstrapField | undefined {
  const field = root.bootstrap as BootstrapField | undefined;
  if (!field || typeof field !== 'object' || field.key !== 'path-rank-v1') return undefined;
  if (!Number.isInteger(field.lessons) || field.lessons < 1 || !Array.isArray(field.head) || field.head.length === 0) return undefined;
  if (!field.head.every(validPageEntry) || (field.rest !== undefined && !hashPattern.test(field.rest))) return undefined;
  return field;
}
function validPageEntry(entry: unknown): entry is BootstrapPageEntry {
  return Array.isArray(entry) && entry.length === 4 && typeof entry[0] === 'string' && hashPattern.test(entry[0]) &&
    entry.slice(1).every(value => Number.isInteger(value) && value >= 0);
}
function compare(a: Rank, b: Rank) { for (let i=0;i<a.length;i++) { if(a[i] < b[i]) return -1; if(a[i] > b[i]) return 1; } return 0; }

export interface SentenceEngineHooks {
  onObjectStored?(sha: string, bytes: number, reused: boolean, context: { language: string; mirror: boolean }): void;
  onMirrorRoot?(language: string, root: string): void;
  onMirrorComplete?(language: string, root: string): void;
}

export class SentenceStorageEngine {
  private foreground = 0;
  private backgroundAbort?: AbortController;
  private networkRemaining = Infinity;
  private derivedAccount?: string;
  private sessions = new Map<string, { root: string; mode: 'global'|'bootstrap'|'index'; card: number; offset: number; membership: string;
    /** Bootstrap index cursor (spec r2 §4): page position in head + rest, row offset in it. */
    page: number; pageOffset: number; pins: Set<string>; indexDone: false | 'exhausted' | 'failed'; nextDueAt: number; held: boolean; dueOnly: boolean;
    /** Review: due keys found in rows the cursor has passed. */
    located: Set<string>;
    /** This release has a sentence with a required card that has no blank. */
    sparse: boolean;
    /** The `clozeDue` of the previous Review call. */
    priorSchedule?: Map<string, number> }>();
  private weightsCache = new Map<string, Map<string, number>>();
  /** A packed weights object's card order, for the ranks positional over it. */
  private weightsOrder = new Map<string, string[]>();
  /** Per ranks hash: the table, or null when it failed to load or line up. */
  private ranksCache = new Map<string, Map<string, number> | null>();
  /** The sentence release pinned for each practice session:
   *  a session reads the no-store pointer once, not on every discovery
   *  window. A new session (a new Cloze page visit) reads it afresh. */
  private sessionReleases = new Map<string, {hash: string; root: SentenceRoot}>();
  /** A release pointer read as the page opens, alongside the page's own
   *  start-up reads, instead of after them. The next new
   *  session adopts it as its pinned release, so a session still reads the
   *  pointer exactly once, only earlier. */
  private preparedReleases = new Map<string, {at: number; release: Promise<{hash: string; root: SentenceRoot}>}>();
  private warm?: { signal: AbortSignal; result: { stored: number; bytes: number } };
  // Bind the global fetch: calling it as `this.fetcher(...)` otherwise passes
  // the engine as the receiver, and browsers throw
  // "Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation".
  private fetcher: typeof fetch;
  private weightCurveVersion: string;
  private hooks: SentenceEngineHooks;
  constructor(
    fetcher: typeof fetch = fetch.bind(globalThis),
    weightCurveVersion: string = WEIGHT_CURVE_VERSION,
    hooks: SentenceEngineHooks = {},
  ) {
    this.fetcher = fetcher;
    this.weightCurveVersion = weightCurveVersion;
    this.hooks = hooks;
  }
  pauseMirror(){this.backgroundAbort?.abort();}
  private reportStored(sha: string, bytes: number, reused: boolean, language: string, mirror: boolean): void {
    try { this.hooks.onObjectStored?.(sha, bytes, reused, { language, mirror }); } catch { /* hooks never affect the fetch */ }
  }
  private reportMirrorRoot(language: string, root: string): void {
    try { this.hooks.onMirrorRoot?.(language, root); } catch { /* hooks never affect the mirror */ }
  }
  private reportMirrorComplete(language: string, root: string): void {
    try { this.hooks.onMirrorComplete?.(language, root); } catch { /* hooks never affect the mirror */ }
  }

  /** Start reading the release pointer for a session about to begin. */
  prepare(language: string): void {
    const ahead = this.preparedReleases.get(language);
    if (ahead && Date.now() - ahead.at < PREPARED_RELEASE_MS) return;
    const release = this.release(language);
    release.catch(() => { if (this.preparedReleases.get(language)?.release === release) this.preparedReleases.delete(language); });
    this.preparedReleases.set(language, {at: Date.now(), release});
  }

  /** The release's card→quantized-P table, read through the object cache and
   *  pinned to the release's course_version. Absent on legacy releases. */
  private async weights(language: string, root: SentenceRoot): Promise<Map<string, number>> {
    const hash = root.weights;
    if (!hash) return new Map();
    const cached = this.weightsCache.get(hash);
    if (cached) return cached;
    const table = new Map<string, number>();
    let version: string | undefined, scale: number | undefined;
    let pages = 0, order: string[] | undefined;
    for await (const page of this.pages<number>(language, hash)) {
      const doc = page as WeightsPage;
      pages++;
      if (doc.packed !== undefined) order = packedWeightCards(doc);
      if (version === undefined) {
        if (typeof doc.course_version !== 'string' || !Number.isInteger(doc.scale) || (doc.scale as number) < 1) throw new Error('Invalid sentence weights');
        version = doc.course_version;
        scale = doc.scale as number;
      }
      if (doc.course_version !== version || doc.scale !== scale) throw new Error('Inconsistent sentence weights');
      for (const [card, value] of Object.entries(doc.packed !== undefined ? unpackWeights(doc) : (doc.rows ?? {}))) {
        if (!Number.isInteger(value) || value < 0 || value > (scale as number)) throw new Error('Invalid sentence weight');
        table.set(card, value);
      }
    }
    if (version === undefined || version !== root.course_version) throw new Error('Sentence weights do not match the release');
    if (pages === 1 && order) {
      this.weightsOrder.set(hash, order);
      if (this.weightsOrder.size > 4) for (const key of this.weightsOrder.keys()) { if (key !== hash) { this.weightsOrder.delete(key); break; } }
    }
    this.weightsCache.set(hash, table);
    if (this.weightsCache.size > 4) for (const key of this.weightsCache.keys()) { if (key !== hash) { this.weightsCache.delete(key); break; } }
    return table;
  }

  /** The release's card→path-rank table (bug 4), read only to place a
   *  learner the page could not: fetched alongside the weights it is pinned
   *  to and outside the window's allowance. Undefined when the release has
   *  none or it does not line up. */
  private async ranks(language: string, root: SentenceRoot): Promise<Map<string, number> | undefined> {
    const hash = root.ranks, weightsHash = root.weights;
    if (!hash || !weightsHash) return undefined;
    // One attempt per release and worker: the fetch is outside the window's
    // allowance, so a missing or malformed object must not be retried every window.
    if (this.ranksCache.has(hash)) return this.ranksCache.get(hash) ?? undefined;
    let doc: RanksDoc | undefined;
    try {
      [doc] = await Promise.all([this.object<RanksDoc>(language, hash, false, undefined, false).catch(() => undefined), this.weights(language, root)]);
    } catch {
      // The weights failed: this window fails with them, as before.
      return undefined;
    }
    let table: Map<string, number> | null = null;
    const cards = this.weightsOrder.get(weightsHash);
    if (doc && cards && doc.course_version === root.course_version) {
      try { table = unpackRanks(doc, cards, weightsHash); } catch { table = null; }
    }
    this.ranksCache.set(hash, table);
    if (this.ranksCache.size > 2) for (const key of this.ranksCache.keys()) { if (key !== hash) { this.ranksCache.delete(key); break; } }
    return table ?? undefined;
  }

  /** In-flight object fetches, so concurrent prefetch and walk share one request. */
  private inflight = new Map<string, Promise<{ bytes: Uint8Array; stored: boolean }>>();
  /** Checked objects the browser refused to save, oldest first. Without
   *  them every window would spend its requests on the same first objects. */
  private unsaved = new Map<string, Uint8Array>();
  private unsavedBytes = 0;
  /** Pages refused as number-holding v3 rows: never save or cache them again. */
  private refusedPages = new Map<string, SentenceNumberError>();
  /** Leaf page each cached cardPostings row came from, for removing a refused row's page. */
  private postingPages = new Map<string, string>();
  private keepUnsaved(hash: string, bytes: Uint8Array): void {
    this.unsaved.set(hash, bytes);
    this.unsavedBytes += bytes.byteLength;
    for (const [oldest, old] of this.unsaved) {
      if (this.unsavedBytes <= MAX_UNSAVED_BYTES) break;
      this.unsaved.delete(oldest);
      this.unsavedBytes -= old.byteLength;
    }
  }

  /** Try again to save an object kept in memory; once saved, it leaves the memory. */
  private async saveUnsaved(hash: string, bytes: Uint8Array): Promise<boolean> {
    if (this.refusedPages.has(hash)) {
      if (this.unsaved.delete(hash)) this.unsavedBytes -= bytes.byteLength;
      return false;
    }
    const saved = await saveObject(hash, bytes);
    if (this.refusedPages.has(hash)) {
      if (this.unsaved.delete(hash)) this.unsavedBytes -= bytes.byteLength;
      await this.deleteStoredObject(hash);
      return false;
    }
    if (!saved) return false;
    if (this.unsaved.delete(hash)) this.unsavedBytes -= bytes.byteLength;
    return true;
  }

  /** Delete an object and its metadata without touching the other objects. */
  private async deleteStoredObject(hash: string): Promise<void> {
    try {
      const db = await sentenceDb();
      const tx = db.transaction(['objects', 'downloads'], 'readwrite');
      await Promise.all([
        tx.objectStore('objects').delete(hash),
        tx.objectStore('downloads').delete(hash),
        tx.done,
      ]);
    } catch { /* cleanup never hides the refusal */ }
  }

  /** Forget a refused page from memory and both stores, leaving progress and other pages alone. */
  private async refusePage(hash: string | undefined, rowKey: string | undefined, error: SentenceNumberError): Promise<void> {
    const rowKeys = new Set<string>();
    if (hash) {
      this.refusedPages.set(hash, error);
      const kept = this.unsaved.get(hash);
      if (kept) {
        this.unsaved.delete(hash);
        this.unsavedBytes -= kept.byteLength;
      }
      for (const [key, page] of this.postingPages) if (page === hash) {
        this.postingPages.delete(key);
        rowKeys.add(key);
      }
    }
    if (rowKey) {
      this.postingPages.delete(rowKey);
      rowKeys.add(rowKey);
    }
    if (!hash && rowKeys.size === 0) return;
    try {
      const db = await sentenceDb();
      const stores = hash ? ['objects', 'downloads', ...(rowKeys.size ? ['cardPostings'] : [])] : ['cardPostings'];
      const tx = db.transaction(stores, 'readwrite');
      const requests: Promise<unknown>[] = [];
      if (hash) {
        requests.push(tx.objectStore('objects').delete(hash));
        requests.push(tx.objectStore('downloads').delete(hash));
      }
      for (const key of rowKeys) requests.push(tx.objectStore('cardPostings').delete(key));
      await Promise.all([...requests, tx.done]);
    } catch { /* cleanup never hides the refusal */ }
  }

  async object<T>(language: string, hash: string, localOnly = false, signal?: AbortSignal, counted = true): Promise<T> {
    if (!hashPattern.test(hash)) throw new Error('Invalid sentence object hash');
    let bytes = await readObject(hash);
    let reused = bytes !== undefined;
    let stored = reused;
    // `localOnly` means saved on the device, so it never reads these.
    if (!bytes && !localOnly) {
      bytes = this.unsaved.get(hash);
      reused = bytes !== undefined;
      // The offline download and a warm must end with their objects saved on the device.
      if (bytes && signal !== undefined && (signal === this.backgroundAbort?.signal || signal === this.warm?.signal) && await this.saveUnsaved(hash, bytes)) {
        reused = false;
        stored = true;
      }
    }
    const shared = bytes ? undefined : this.inflight.get(hash);
    if (shared) {
      const result = await shared;
      bytes = result.bytes;
      reused = true;
      stored = result.stored;
    }
    if (!bytes) {
      if (localOnly) throw new Error('Sentence object evicted');
      if (counted) {
        if (this.networkRemaining <= 0) throw new DiscoveryWindowEnd();
        this.networkRemaining--;
      }
      const fetching = (async () => {
        let body: Uint8Array;
        try {
          const response = await this.fetcher(`/content/${language}/sentences/objects/${hash}.json`, { signal });
          if (!response.ok) throw new Error(`Sentence object unavailable: ${response.status}`);
          body = new Uint8Array(await response.arrayBuffer());
        } catch (error) {
          if (error instanceof Error) unavailable.add(error);
          throw error;
        }
        if (body.byteLength > MAX_SENTENCE_OBJECT_BYTES || await sha256(body) !== hash) throw new Error('Sentence object integrity failure');
        if (this.refusedPages.has(hash)) return { bytes: body, stored: false };
        const saved = await saveObject(hash, body);
        if (this.refusedPages.has(hash)) {
          await this.deleteStoredObject(hash);
          return { bytes: body, stored: false };
        }
        if (!saved) this.keepUnsaved(hash, body);
        return { bytes: body, stored: saved };
      })();
      this.inflight.set(hash, fetching);
      try { const result = await fetching; bytes = result.bytes; reused = false; stored = result.stored; } finally { this.inflight.delete(hash); }
    }
    const body = bytes as Uint8Array;
    if (stored) {
      const warm = this.warm;
      if (signal !== undefined && warm && signal === warm.signal) {
        if (!reused) {
          warm.result.stored++;
          warm.result.bytes += body.byteLength;
        }
      } else {
        this.reportStored(hash, body.byteLength, reused, language, signal !== undefined && signal === this.backgroundAbort?.signal);
      }
    }
    return JSON.parse(decoder.decode(body)) as T;
  }

  async release(language: string, signal?: AbortSignal): Promise<{hash: string; root: SentenceRoot}> {
    if (!/^[a-z]{2}$/.test(language)) throw new Error('Invalid language');
    let hash: string;
    let response: Response;
    try {
      response = await this.fetcher(`/content/${language}/sentences/manifest.json`, { cache: 'no-store' });
    } catch (error) {
      // Only a transport failure while offline may use the coherent snapshot.
      if (typeof navigator === 'undefined' || navigator.onLine !== false) throw error;
      hash = await (await sentenceDb()).get('releases', `active:${language}`);
      if (!hash) throw error;
      const root = await this.object<SentenceRoot>(language, hash, true, signal);
      if (root.schema_version !== 3 || root.language !== language || !SENTENCE_POLICIES.has(root.policy)) throw new Error('Unsupported sentence release');
      if (root.policy !== NUMBER_FREE_POLICY) this.refusedPages.clear();
      return {hash, root};
    }
    if (!response.ok) throw new Error('Sentence manifest unavailable');
    const pointer = await response.json();
    if (![3,4].includes(pointer.schema_version) || pointer.language !== language || !hashPattern.test(pointer.root) ||
        (pointer.schema_version === 4 && (!pointer.root_document || typeof pointer.root_document !== 'object'))) throw new Error('Invalid sentence pointer');
    hash = pointer.root;
    let root: SentenceRoot;
    if (pointer.schema_version === 4) {
      const bytes = new TextEncoder().encode(canonicalJson(pointer.root_document)+'\n');
      if (bytes.byteLength > MAX_SENTENCE_OBJECT_BYTES || await sha256(bytes) !== hash) throw new Error('Sentence root integrity failure');
      root = pointer.root_document;
      await saveObject(hash, bytes);
    } else {
      // Legacy pointers load the root outside the four-object allowance.
      root = await this.object<SentenceRoot>(language, hash, false, signal, false);
    }
    if (root.schema_version !== 3 || root.language !== language || !SENTENCE_POLICIES.has(root.policy)) throw new Error('Unsupported sentence release');
    if (root.policy !== NUMBER_FREE_POLICY) this.refusedPages.clear();
    // New online sessions immediately use the current acceptance root. The old
    // offline pointer remains coherent until all new metadata has been staged.
    return { hash, root };
  }

  /** Walk-first prefetch: the walk's first two lookups, then its next
   *  metadata lookups in parallel with whatever credit is left. */
  private async prefetchWindow(language: string, root: SentenceRoot, cards: readonly string[], card: number, offset: number): Promise<void> {
    // Already local (a warm visit): the walk reads the cache; skip the probe work.
    const probeCard = cards[card];
    if (probeCard === undefined) return;
    try {
      const ids = await this.lookup<string[]>(language, root.postings, probeCard, true);
      const probeSid = ids?.[offset] ?? ids?.[0];
      if (probeSid === undefined || await this.lookup<SentenceMeta>(language, root.metadata, probeSid, true) !== undefined) return;
    } catch { /* not local yet: prefetch */ }
    if (this.networkRemaining <= 0) return;
    try {
      // The walk's first two lookups, in its own order: they get the credit first.
      const ids = (await this.lookup<string[]>(language, root.postings, probeCard)) ?? [];
      const sids = [...new Set(ids.slice(offset))].slice(0, PREFETCH_SENTENCES);
      if (sids.length === 0) return;
      await this.lookup<SentenceMeta>(language, root.metadata, sids[0]);
      // Then the walk's next metadata lookups in parallel, with whatever credit is left.
      await runPool(sids.slice(1), PREFETCH_CONCURRENCY, (sid) => this.lookup<SentenceMeta>(language, root.metadata, sid));
    } catch { /* DiscoveryWindowEnd or a failed object: the walk retries sequentially */ }
  }

  /** The i-th bootstrap page entry: head first, then the pages `rest` lists. */
  private async bootstrapEntry(language: string, field: BootstrapField, position: number, pins?: Set<string>, localOnly = false, signal?: AbortSignal): Promise<BootstrapPageEntry | undefined> {
    if (position < field.head.length) return field.head[position];
    if (!field.rest) return undefined;
    const directory = await this.object<BootstrapDirectory>(language, field.rest, localOnly, signal);
    if (directory.kind !== 'bootstrap-directory' || !Array.isArray(directory.pages) || !directory.pages.every(validPageEntry)) throw new Error('Invalid bootstrap directory');
    pins?.add(field.rest);
    return directory.pages[position - field.head.length];
  }

  private async bootstrapPage(language: string, entry: BootstrapPageEntry, localOnly = false, signal?: AbortSignal): Promise<BootstrapPage> {
    const page = await this.object<BootstrapPage>(language, entry[0], localOnly, signal);
    if (page.kind !== 'bootstrap' || !Array.isArray(page.rows)) throw new Error('Invalid bootstrap page');
    return page;
  }

  private directoryChild(dir: Directory, digest: string): string | undefined {
    if (dir.bits !== undefined && ![1,5,6,7,8].includes(dir.bits)) throw new Error('Unsupported sentence routing bits');
    const bucket=dir.bits!==undefined && dir.bits>=5 && dir.bits<=8?(parseInt(digest.slice(0,2),16)>>(8-dir.bits)).toString(16).padStart(2,'0'):
      dir.bits===1?String((parseInt(digest[Math.floor(dir.depth/4)],16)>>(3-dir.depth%4))&1):digest[dir.depth];
    return dir.children[bucket];
  }

  private rememberPostingPage(indexKey: string, page: string): void {
    this.postingPages.set(indexKey, page);
    if (this.postingPages.size > 512) for (const key of this.postingPages.keys()) { if (key !== indexKey) { this.postingPages.delete(key); break; } }
  }

  /** Find the leaf page a cached posting row came from when it was cached by another engine. */
  private async leafPageHash(hash: string | Directory, key: string): Promise<string | undefined> {
    if (typeof hash !== 'string') return undefined;
    const digest = await sha256(new TextEncoder().encode(key));
    let current = hash;
    for (let depth=0;depth<=64;depth++) {
      let doc: IndexPage<unknown> | undefined;
      try {
        const bytes = await readObject(current);
        if (!bytes) return undefined;
        doc = JSON.parse(decoder.decode(bytes)) as IndexPage<unknown>;
      } catch { return undefined; }
      if (!doc || typeof doc !== 'object' || (doc as Directory).kind !== 'directory') return current;
      let child: string | undefined;
      try { child = this.directoryChild(doc as Directory, digest); } catch { return undefined; }
      if (!child) return undefined;
      current = child;
    }
    return undefined;
  }

  async lookup<T>(language: string, hash: string | Directory, key: string, localOnly = false, signal?: AbortSignal, counted = true): Promise<T | undefined> {
    return (await this.lookupEntry<T>(language, hash, key, localOnly, signal, counted)).value;
  }

  private async lookupEntry<T>(language: string, hash: string | Directory, key: string, localOnly = false, signal?: AbortSignal, counted = true): Promise<{ value: T | undefined; indexKey: string; page: string | undefined }> {
    const indexKey=JSON.stringify([language,hash,key]);
    try {const cached=await (await sentenceDb()).get('cardPostings',indexKey);if(cached!==undefined)return {value:cached as T,indexKey,page:this.postingPages.get(indexKey)};}catch{}
    const digest = await sha256(new TextEncoder().encode(key));
    let current: string | Directory = hash;
    for (let depth=0;depth<=64;depth++) {
      const pageHash = typeof current==='string' ? current : undefined;
      const page: IndexPage<T> = typeof current==='string' ? await this.object<IndexPage<T>>(language, current, localOnly, signal, counted) : current;
      if (page.kind !== 'directory') {
        const value=(page as Rows<T>).rows[key];
        if(value!==undefined){
          if(pageHash)this.rememberPostingPage(indexKey,pageHash);
          if(!pageHash||!this.refusedPages.has(pageHash)){
            try{
              const db=await sentenceDb();
              if(!pageHash||!this.refusedPages.has(pageHash))await db.put('cardPostings',value,indexKey);
            }catch{}
          }
        }
        return {value,indexKey,page:pageHash};
      }
      const child = this.directoryChild(page as Directory,digest);
      if (!child) return {value:undefined,indexKey,page:undefined};
      current = child;
    }
    throw new Error('Invalid radix directory');
  }

  private async *pagesWithHashes<T>(language: string, hash: string | Directory, localOnly = false, signal?: AbortSignal): AsyncGenerator<{ rows: Rows<T>; page: string | undefined }> {
    const page = typeof hash==='string' ? hash : undefined;
    const doc = typeof hash==='string' ? await this.object<IndexPage<T>>(language, hash, localOnly, signal) : hash;
    if (doc.kind === 'directory') {
      for (const [, child] of Object.entries((doc as Directory).children).sort()) yield* this.pagesWithHashes<T>(language, child, localOnly, signal);
    } else yield {rows: doc as Rows<T>, page};
  }

  async *pages<T>(language: string, hash: string | Directory, localOnly = false, signal?: AbortSignal): AsyncGenerator<Rows<T>> {
    for await (const {rows} of this.pagesWithHashes<T>(language, hash, localOnly, signal)) yield rows;
  }

  async select(request: StorageRequest): Promise<StorageSelection> {
    this.foreground++;
    this.backgroundAbort?.abort();
    this.networkRemaining=4; // course pointer + embedded sentence pointer + four objects
    try {
      const releaseKey = `${request.account}:${request.language}:${request.session}`;
      let pinned = this.sessionReleases.get(releaseKey);
      if (!pinned) {
        const ahead = this.preparedReleases.get(request.language);
        this.preparedReleases.delete(request.language);
        pinned = ahead && Date.now() - ahead.at < PREPARED_RELEASE_MS
          ? await ahead.release.catch(() => this.release(request.language))
          : await this.release(request.language);
        this.sessionReleases.set(releaseKey, pinned);
        // Keep only a few recent sessions' pins.
        while (this.sessionReleases.size > 4) this.sessionReleases.delete(this.sessionReleases.keys().next().value as string);
      }
      const { hash, root } = pinned;
      const numberFree = root.policy === NUMBER_FREE_POLICY;
      // `request.courseVersion`, when the page still sends it, is accepted and
      // ignored: a difference from `root.course_version` is not an error, a
      // warning or a special state. A version difference is not an event.
      const key = `${request.account}:${request.language}:${request.session}`;
      if(this.derivedAccount!==request.account){
        try{const db=await sentenceDb();const tx=db.transaction(['candidateOrder','sessions'],'readwrite');await tx.objectStore('candidateOrder').clear();await tx.objectStore('sessions').clear();await tx.done;}catch{}
        this.derivedAccount=request.account;
      }
      // Never retain derived state across an account switch.
      for (const k of this.sessions.keys()) if (!k.startsWith(`${request.account}:`)) this.sessions.delete(k);
      let session = this.sessions.get(key);
      if (!session || session.root !== hash) {
        let complete = true;
        try { for await (const page of this.pages<SentenceMeta>(request.language, root.metadata, true)) { if (!page.rows) throw new Error('Invalid metadata'); } }
        catch { complete = false; }
        session = {root: hash, mode: complete ? 'global' : 'bootstrap', card: 0, offset: 0, membership: '', page: 0, pageOffset: 0, pins: new Set(), indexDone: false,
          nextDueAt: Infinity, held: false, dueOnly: false, located: new Set(), sparse: root.body_schema_version === 2};
        this.sessions.set(key, session);
      }
      // Mode `index` (spec r2 §4): where the postings walk would start, a root
      // with a bootstrap index serves learners whose position r < lessons. One
      // half-open rule; r >= lessons, no index, or an exhausted index walks postings.
      const index = bootstrapField(root);
      // The learner's place: from the page (its stored rank prefix), else, when
      // the page could not place them (no stored prefix, or a known card past
      // it), from the release's own ranks (bug 4). Without either, r is unknown
      // and the postings walk serves them.
      let rank = request.bootstrapRank;
      let ceiling = index && request.bootstrapRankVersion === index.course_version && Number.isInteger(request.bootstrapMaxRank)
        ? request.bootstrapMaxRank as number : undefined;
      let offPath = false;
      if (index && request.membership.length > 0 && (!Number.isInteger(rank) || ceiling === undefined)) {
        const ranks = await this.ranks(request.language, root);
        if (ranks && root.course_version === index.course_version) {
          const placed = placeLearner(ranks, request.membership);
          rank = placed.rank; ceiling = placed.maxRank; offPath = placed.offPath;
        }
      }
      // An empty membership can make nothing eligible: never page the index for it.
      // Review reads it wherever the learner stands: it is complete for its own lessons.
      const preferNew = request.preferNew === true, dueOnly = request.dueOnly === true;
      const indexUsable = index !== undefined && request.membership.length > 0 &&
        (dueOnly || (Number.isInteger(rank) && (rank as number) >= 0 && (rank as number) < index.lessons));
      const membership = new Set(request.membership), blocked = new Set(request.blockedCards), visited = new Set(request.visited);
      const cards = [...membership].sort();
      const eligibilityKey = JSON.stringify([cards, [...blocked].sort(), request.reportedHashes ?? [], [...new Set(request.learnedPoints ?? [])].sort()]);
      // Cloze lane delivery. Scheduled keys arrive with their due instants and
      // take precedence over the exposure key; a key whose instant is
      // still in the future is excluded from this selection.
      const clozeDue = new Map<string, number>();
      for (const [key, due] of request.clozeDue ?? []) {
        const dueAt = Date.parse(due);
        if (Number.isFinite(dueAt)) clozeDue.set(key, dueAt);
      }
      const parsedNow = request.clozeNow ? Date.parse(request.clozeNow) : NaN;
      const clozeNowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
      if (session.membership !== eligibilityKey || session.dueOnly !== dueOnly) {
        session.membership = eligibilityKey;
        session.dueOnly = dueOnly;
        session.nextDueAt = Infinity; session.held = false; session.located.clear();
        session.card = session.offset = session.page = session.pageOffset = 0;
        if (session.indexDone === 'exhausted') session.indexDone = false;
      }
      // Review: a key that is new, or due earlier than at the previous call, may be behind the cursor.
      let rewind = false;
      if (dueOnly && session.mode !== 'global') {
        const previous = session.priorSchedule;
        if (previous) for (const [key, dueAt] of clozeDue) if (dueAt < (previous.get(key) ?? Infinity)) { rewind = true; break; }
        session.priorSchedule = clozeDue;
      } else session.priorSchedule = undefined;
      if (session.mode !== 'global' && (rewind || clozeNowMs >= session.nextDueAt)) {
        session.card = session.offset = session.page = session.pageOffset = 0;
        if (session.indexDone === 'exhausted') session.indexDone = false;
        session.nextDueAt = Infinity; session.held = false; session.located.clear();
      }
      if (session.mode === 'bootstrap' && indexUsable && !session.indexDone && session.card === 0 && session.offset === 0) {
        session.mode = 'index';
        session.page = session.pageOffset = 0;
      }
      if (session.mode === 'index' && !indexUsable) {
        session.mode = 'bootstrap';
        session.card = session.offset = 0;
      }
      const active = session;
      /** dueOnly: due keys not yet found in this release, with their due instants. */
      const remainingDue = new Map<string, number>();
      if (dueOnly) for (const [key, dueAt] of clozeDue) if (dueAt <= clozeNowMs && !active.located.has(key)) remainingDue.set(key, dueAt);
      const locatedNow = new Set<string>();
      const reports = new Map(request.reportedHashes ?? []);
      // A learner's defective-item reports are a hard exclusion on the exact
      // occurrence they flagged: it must never come back as due or as
      // new material. A later revision re-mints occurrence_id, so a fixed
      // sentence is offered again while this revision stays suppressed.
      const defective = new Set(request.defectiveOccurrences ?? []);
      // Served counts come from every answered attempt, including FSRS-lane
      // re-reviews: a re-review is still an exposure to that lemma and sentence.
      const lemmaServed = new Map<string, number>();
      const sentenceServed = new Map<string, number>();
      const attemptRevisions = new Set<string>();
      const attemptOccurrences = new Set<string>();
      for (const a of request.attempts) {
        lemmaServed.set(a.card,(lemmaServed.get(a.card)??0)+1);
        sentenceServed.set(a.sentence,(sentenceServed.get(a.sentence)??0)+1);
        attemptRevisions.add(a.revision);
        attemptOccurrences.add(a.occurrence);
      }
      const contextOf = (meta: SentenceMeta) => { const cards = new Set(meta[1]); let fresh = 0;
        for (const c of cards) if ((lemmaServed.get(c) ?? 0) === 0) fresh++; return { cards, fresh }; };
      // P-weighted exposure deficit. A low P is a useful word, so the percentile
      // is the share of the learner's words with a higher P: count(value > own)
      // / (n - 1), over the release's quantized table. It is 1 for the most
      // useful word and 0 for the least, so the weights span 1..1+WEIGHT_SCALE;
      // equal values weigh the same. A membership card absent from the table (a
      // card added to the tree after this release was published) must not pass
      // for the most useful word: it gets percentile 0, weight 1, and comes last
      // in the P tie.
      //
      // The root names both the weights table and the index pages, so this
      // window's first index page loads alongside the weights instead of after
      // them. The index branch consumes this promise once,
      // so a failing page is charged once and does not fall back to a second fetch.
      const firstIndexPage = session.mode === 'index' && index && !(dueOnly && active.held && remainingDue.size === 0)
        ? this.bootstrapEntry(request.language, index, session.page, session.pins).then(async entry => {
            if (!entry || (ceiling !== undefined && entry[1] > ceiling)) return undefined;
            return { entry, page: await this.bootstrapPage(request.language, entry) };
          })
        : undefined;
      firstIndexPage?.catch(() => {});
      const table = await this.weights(request.language, root);
      const memberValues = [...membership].flatMap(card => { const value = table.get(card); return value === undefined ? [] : [value]; }).sort((a,b)=>a-b);
      const pctCache = new Map<string, number>();
      const pctOf = (card: string): number => {
        const cached = pctCache.get(card);
        if (cached !== undefined) return cached;
        const value = table.get(card);
        let pct = 0;
        if (value !== undefined && memberValues.length > 1) {
          let low = 0, high = memberValues.length;
          while (low < high) { const mid = (low+high)>>1; if (memberValues[mid] <= value) low = mid+1; else high = mid; }
          pct = (memberValues.length - low) / (memberValues.length - 1);
        }
        pctCache.set(card, pct);
        return pct;
      };
      const weightOf = (card: string): number => 1 + WEIGHT_SCALE * pctOf(card);
      const learnedPoints = new Set(request.learnedPoints ?? []);
      /** 1 when the sentence needs a grammar point the learner doesn't know; always 0 in a release without the list. */
      const grammarUnknown = (meta: SentenceMeta): number => root.grammar_points === 1 &&
        meta[6].some(gate => gate.startsWith('point:') && !learnedPoints.has(gate.slice(6))) ? 1 : 0;
      const rankOf = (position: string, meta: SentenceMeta, oid: string, token: number, card: string, clozeKey: string | undefined,
        ctx: { cards: Set<string>; fresh: number }): Rank => {
        const tieBreak = numberFree ? meta[0] : (meta[7] as string);
        if (clozeKey !== undefined) {
          const dueAt = clozeDue.get(clozeKey);
          if (dueAt !== undefined) return [0, dueAt, 0, 0, 0, 0, 0, 0, tieBreak, token, oid];
        }
        const seen = (numberFree
          ? sentenceServed.has(savedSentenceId(request.language, position))
          : sentenceServed.has(meta[7] as string)) ||
          attemptRevisions.has(meta[0]) ||
          meta[3].some(([occ]) => attemptOccurrences.has(occ)) ||
          (numberFree && meta[3].some(([, , , key]) => key !== undefined && clozeDue.has(key)));
        const served = lemmaServed.get(card) ?? 0;
        return [1, grammarUnknown(meta), served > 0 ? 1 : 0, served / weightOf(card),
          seen ? 1 : 0,
          ctx.fresh - (ctx.cards.has(card) && served === 0 ? 1 : 0), ctx.cards.size, table.get(card) ?? Infinity,
          tieBreak, token, oid];
      };
      const effective = (rank: Rank): Rank => preferNew ? [rank[0] === 0 ? 1 : 0, ...rank.slice(1)] as Rank : rank;
      let best: {sid: string; meta: SentenceMeta; oid: string; rank: Rank; key: Rank} | undefined;
      let nextDueNow = Infinity, heldNow = false;
      const windowLimit = () => best !== undefined && best.rank[0] === 1 && best.rank[1] === 1 ? WIDE_WINDOW : WINDOW;
      const windowFull = (sentences: number, occurrences: number): boolean => {
        const limit = windowLimit();
        return sentences >= limit.sentences || occurrences >= limit.occurrences;
      };
      /** Past the ordinary window the search only looks for something better than `best`. */
      const widened = (sentences: number, occurrences: number): boolean =>
        best !== undefined && (sentences >= WINDOW.sentences || occurrences >= WINDOW.occurrences);
      /** There, an object that cannot be got ends the search and `best` is served; damaged content still fails. */
      const endsWindow = (error: unknown, sentences: number, occurrences: number): boolean => error instanceof DiscoveryWindowEnd ||
        (error instanceof Error && unavailable.has(error) && widened(sentences, occurrences));
      /** dueOnly: no key still to be found can win over `best`; or none is left and a held sentence proves `waiting`. */
      const dueSettled = (): boolean => {
        if (!dueOnly) return false;
        if (best === undefined) return remainingDue.size === 0 && (heldNow || active.held);
        for (const dueAt of remainingDue.values()) if (dueAt <= best.rank[1]) return false;
        return true;
      };
      /** Returns how many unvisited occurrences of an eligible sentence it ranked. */
      const consider = (position: string, meta: SentenceMeta, limit = Infinity): number => {
        if (numberFree) requireNumberFree(meta);
        // A due sentence that is reported, blocked or no longer open still counts as found.
        if (dueOnly && active.mode !== 'global') {
          if (remainingDue.size > 0) for (const [, , , key] of meta[3]) if (key !== undefined && remainingDue.delete(key)) locatedNow.add(key);
          if (!active.sparse && meta[1].some(card => !meta[3].some(occurrence => occurrence[2] === card))) active.sparse = true;
        }
        let sid = numberFree ? position : (meta[7] as string);
        if(meta[8]?.some(([id,fingerprint])=>reports.get(id)?.includes(fingerprint)))return 0;
        if (!sentenceEligible(meta, membership, blocked)) return 0;
        const ctx = contextOf(meta);
        let inspected=0;
        for (const [oid, token, card, clozeKey] of meta[3]) {
          if (visited.has(oid) || defective.has(oid)) continue;
          const rank = rankOf(position, meta, oid, token, card, clozeKey, ctx);
          if (rank[0] === 0 && rank[1] > clozeNowMs) { heldNow = true; if (rank[1] < nextDueNow) nextDueNow = rank[1]; continue; }
          if (dueOnly && rank[0] === 1) { heldNow = true; continue; }
          if (inspected++ >= limit) break;
          const key = effective(rank);
          if (!best || compare(key, best.key) < 0) best = {sid, meta, oid, rank, key};
        }
        return inspected;
      };
      let exhausted = false;
      let indexExhausted = false;
      if (session.mode === 'global') {
        try {
          const db=await sentenceDb();
          const scope=await sha256(new TextEncoder().encode(JSON.stringify([request.account,request.language,hash,eligibilityKey,request.attempts,request.defectiveOccurrences??[],request.clozeDue,{version:this.weightCurveVersion,scale:WEIGHT_SCALE,rank:RANK_VERSION},request.bootstrapRank??null])));
          if(!await db.get('sessions',`order:${scope}`)||await db.getKey('sentenceMeta',IDBKeyRange.bound([hash],[hash,[]]))===undefined){
            await db.clear('candidateOrder');
            await db.clear('sessions');
            // The worker constructs the account-derived ordering a page at a
            // time; IDB keys carry the exact contract tiebreak order.
            for await (const {rows: page, page: pageHash} of this.pagesWithHashes<SentenceMeta>(request.language, root.metadata, true)) {
              if(numberFree) {
                try { for(const meta of Object.values(page.rows)) requireNumberFree(meta); }
                catch(error) {
                  if(error instanceof SentenceNumberError) await this.refusePage(pageHash, undefined, error);
                  throw error;
                }
              }
              const tx=db.transaction(['candidateOrder','sentenceMeta'],'readwrite');
              for(const [ordinal,meta] of Object.entries(page.rows)){
                await tx.objectStore('sentenceMeta').put(meta,[hash,ordinal]);
                if(!sentenceEligible(meta,membership,blocked)||meta[8]?.some(([id,fp])=>reports.get(id)?.includes(fp)))continue;
                const ctx = contextOf(meta);
                for(const [oid,token,card,clozeKey] of meta[3]){
                  if(defective.has(oid))continue;
                  await tx.objectStore('candidateOrder').put([ordinal,oid],[scope,...rankOf(ordinal,meta,oid,token,card,clozeKey,ctx)]);
                }
              }
              await tx.done;
            }
            await db.put('sessions',hash,`order:${scope}`);
          }
          const dueRange=IDBKeyRange.bound([scope, 0], [scope, 0, clozeNowMs, []]);
          const newRange=IDBKeyRange.bound([scope, 1], [scope, 1, []]);
          const ranges=dueOnly ? [dueRange] : preferNew ? [newRange, dueRange] : [dueRange, newRange];
          for(const range of ranges){
            let cursor=await db.transaction('candidateOrder').store.openCursor(range);
            while(cursor){
              const [ordinal,oid]=cursor.value as [string,string];
              if(!visited.has(oid)){
                const meta=await db.get('sentenceMeta',[hash,ordinal]) as SentenceMeta|undefined;
                if(!meta)throw new Error('Candidate metadata evicted');
                // consider applies current gates even to a persisted order; an
                // entry that is currently not-yet-due or gated must not stop the
                // scan before a later eligible candidate.
                consider(ordinal,meta);
                if(best)break;
              }
              cursor=await cursor.continue();
            }
            if(best)break;
          }
          if(!best){
            const probe=async(range:IDBKeyRange)=>{
              let cursor=await db.transaction('candidateOrder').store.openCursor(range);
              while(cursor){
                const [,oid]=cursor.value as [string,string];
                if(!visited.has(oid)){heldNow=true;return;}
                cursor=await cursor.continue();
              }
            };
            await probe(IDBKeyRange.bound([scope, 0, clozeNowMs, []], [scope, 0, []], true, false));
            if(!heldNow && dueOnly) await probe(newRange);
          }
          exhausted = true;
        } catch (error) {
          if (error instanceof SentenceNumberError) throw error;
          session.mode = 'bootstrap'; session.card = 0; session.offset=0; best = undefined; heldNow = false; nextDueNow = Infinity;
          // The next Review call compares its schedule with this one, as after any other walk.
          if (dueOnly) session.priorSchedule = clozeDue;
        }
      }
      if (session.mode === 'index' && index) {
        // Page rows are candidates, not answers: the unchanged eligibility test,
        // visited/defective skips and Rank decide. Windows resume at {page, offset}.
        const checkBootstrapPage = async (entry: BootstrapPageEntry, page: BootstrapPage): Promise<void> => {
          if (!numberFree) return;
          try { for (const row of page.rows) requireNumberFree(row[2]); }
          catch (error) {
            if (error instanceof SentenceNumberError) await this.refusePage(entry[0], undefined, error);
            throw error;
          }
        };
        const start={page:session.page,offset:session.pageOffset};
        let pendingFirstPage=firstIndexPage;
        let sentences=0, occurrences=0, ended=false, failed=false;
        // A beginner knows few ranked cards: no eligible sentence can have K
        // above the highest of them, so the scan ends there, and an index
        // without a candidate is the whole answer (UX audit F-01: a 5-word
        // learner paged all 41 pages, then walked postings for minutes).
        // Reserve one request for the chosen body, as the postings walk does.
        this.networkRemaining--;
        try {
          outer: for(;;) {
            if(dueSettled())break;
            let entry: BootstrapPageEntry;
            let page: BootstrapPage;
            if(pendingFirstPage){
              const pending=pendingFirstPage;
              pendingFirstPage=undefined;
              const loaded=await pending;
              if(!loaded){ended=true;break;}
              entry=loaded.entry;
              page=loaded.page;
              await checkBootstrapPage(entry, page);
            } else {
              const next=await this.bootstrapEntry(request.language,index,session.page,session.pins);
              if(!next||(ceiling!==undefined&&next[1]>ceiling)){ended=true;break;}
              entry=next;
              page=await this.bootstrapPage(request.language,entry);
              await checkBootstrapPage(entry, page);
            }
            session.pins.add(entry[0]);
            while(session.pageOffset<page.rows.length) {
              const pageRow=page.rows[session.pageOffset++];
              const meta=pageRow[2];
              const ranked=consider(String(pageRow[1]),meta,windowLimit().occurrences-occurrences);
              if(ranked>0){sentences++;occurrences+=ranked;}
              if(dueSettled())break outer;
              if(windowFull(sentences,occurrences))break outer;
            }
            session.page++;session.pageOffset=0;
          }
        } catch(error) {
          if(error instanceof SentenceNumberError){session.page=start.page;session.pageOffset=start.offset;throw error;}
          if(!endsWindow(error,sentences,occurrences)) {
            // Falling back to the postings walk here would hide the damage behind `best`.
            if(widened(sentences,occurrences)) {session.page=start.page;session.pageOffset=start.offset;throw error;}
            failed=true;
          }
        }
        finally {this.networkRemaining++;}
        // The index holds only sentences with K below its `lessons`. An empty
        // index is the whole answer only when the learner's highest card is
        // also below that; a card ranked at or past it can open sentences the
        // index does not hold, so hand over to the postings walk instead; so
        // does a known card with no path lesson.
        if(!failed&&!best&&dueSettled()){indexExhausted=true;}
        else if(!failed&&ended&&!best&&ceiling!==undefined&&ceiling<index.lessons&&!offPath){
          indexExhausted=true;
        } else if(failed||(ended&&!best)){
          // Same-window fallback (B10) and the end of the index both hand over
          // to the postings walk from its start; nothing is surfaced.
          session.mode='bootstrap';session.card=0;session.offset=0;session.indexDone=failed?'failed':'exhausted';
        } else if(best){session.page=start.page;session.pageOffset=start.offset;}
        if(!best){
          session.nextDueAt=Math.min(session.nextDueAt,nextDueNow);
          session.held=session.held||heldNow;
          for(const key of locatedNow)session.located.add(key);
        }
      }
      if (session.mode === 'bootstrap') {
        // A completed index covered every sentence whose cards all rank below its lessons. Walk the other cards
        // first: ranked at or past those lessons or with no path lesson, then those the ranks don't list. The
        // rest are needed only when some sentences are listed under fewer than all their cards (`sparse`).
        let walk = cards, needed = cards.length;
        if (dueOnly && index && session.indexDone === 'exhausted' && root.course_version === index.course_version) {
          const ranks = await this.ranks(request.language, root);
          if (ranks) {
            const group = (card: string) => { const r = ranks.get(card); return r === undefined ? 1 : r < 0 || r >= index.lessons ? 0 : 2; };
            const groups: string[][] = [[], [], []];
            for (const card of cards) groups[group(card)].push(card);
            walk = groups.flat();
            needed = groups[0].length + groups[1].length;
          }
        }
        const end = () => active.sparse ? walk.length : needed;
        let read = 0;
        // Stable card/posting traversal; visited IDs prevent duplicate exercises.
        // A bounded empty window is explicitly searching, never exhaustion.
        const start={card:session.card,offset:session.offset};
        let sentences = 0, occurrences = 0, queriedCards=0;
        const seen = new Set<string>();
        // Reserve one request for the chosen body; discovery is resumable.
        this.networkRemaining--;
        try {
          if (!dueSettled() && session.card < end()) await this.prefetchWindow(request.language, root, walk, session.card, session.offset);
          try {
            outer: while(!dueSettled() && session.card<end() && queriedCards++<64) {
              const ids=await this.lookup<string[]>(request.language,root.postings,walk[session.card])??[];
              while(session.offset<ids.length) {
                const sid=ids[session.offset];
                if(seen.has(sid)){session.offset++;continue;}
                const meta=await this.lookup<SentenceMeta>(request.language,root.metadata,sid);
                session.offset++;seen.add(sid);
                if (meta) {
                  if (numberFree) {
                    try { requireNumberFree(meta); }
                    catch (error) {
                      if (error instanceof SentenceNumberError) {
                        const indexKey = JSON.stringify([request.language, root.metadata, sid]);
                        const pageHash = this.postingPages.get(indexKey) ?? await this.leafPageHash(root.metadata, sid);
                        await this.refusePage(pageHash, indexKey, error);
                      }
                      throw error;
                    }
                  }
                  const ranked = consider(sid, meta, windowLimit().occurrences - occurrences);
                  if (!dueOnly) { sentences++; occurrences += meta[3].length; }
                  else if (ranked > 0) { sentences++; occurrences += ranked; }
                }
                // Rows Review can't serve cost no allowance, so a cached walk needs its own bound.
                if (dueOnly && (dueSettled() || ++read >= 1000)) break outer;
                if(windowFull(sentences,occurrences))break outer;
              }
              session.card++;session.offset=0;
            }
          } catch(error) {
            if(!endsWindow(error,sentences,occurrences)) {
              // `best` is lost with this call: the next try reads the window's rows again.
              session.card=start.card;session.offset=start.offset;
              throw error;
            }
          }
        } finally {this.networkRemaining++;}
        exhausted=session.card>=end()||dueSettled();
        if(!best){
          session.nextDueAt=Math.min(session.nextDueAt,nextDueNow);
          session.held=session.held||heldNow;
          for(const key of locatedNow)session.located.add(key);
        }
        // Revisit this window after selection to serve remaining occurrences.
        if (best) {session.card=start.card;session.offset=start.offset;}
      }
      if (indexExhausted) exhausted = true;
      const waiting = session.mode === 'global' ? heldNow : session.held || heldNow;
      if (!best) return {status: exhausted?'exhausted':'searching',mode:session.mode,root:hash,...(exhausted?{waiting}:{})};
      const chosen = best as {sid:string;meta:SentenceMeta;oid:string;rank:Rank;key:Rank};
      pinSentenceObjects([hash,chosen.meta[2],...session.pins]);
      const shard = await this.object<Rows<CompactSentence>>(request.language, chosen.meta[2]);
      const row = shard.rows[chosen.sid];
      if (!row || row[1] !== chosen.meta[0] || JSON.stringify(row[7])!==JSON.stringify(chosen.meta[1])) throw new Error('Sentence metadata/body mismatch');
      if (numberFree && row[0] !== Number(chosen.sid)) throw new Error('Sentence metadata/body mismatch');
      const expanded = expandSentence(row, request.language, hash, chosen.meta[3], root.body_schema_version, numberFree);
      const occurrence = expanded.occurrences.find(o=>o.occurrence_id===chosen.oid);
      if (!occurrence || !sentenceEligible(chosen.meta,membership,blocked)) throw new Error('Ineligible occurrence');
      return {status:'selected',mode:session.mode,root:hash,sentence:expanded.sentence,occurrence,attribution:expanded.attribution,fingerprints:chosen.meta[8],
        ...(chosen.meta[6].length ? { guidedGates: chosen.meta[6] } : {})};
    } finally { this.foreground--; this.networkRemaining=Infinity; }
  }

  private async foregroundGate(): Promise<void> {
    const until = Date.now() + 5000;
    while (this.foreground > 0 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
  }

  private async batchTransaction<T>(db: Awaited<ReturnType<typeof sentenceDb>>, stores: string | string[], work: (tx: any) => Promise<T>): Promise<T> {
    const tx = db.transaction(stores, 'readwrite');
    const done = tx.done;
    void done.catch(() => undefined);
    try {
      const result = await work(tx);
      await done;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* the transaction already finished */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  async pruneSentenceData(language: string, o: { keepRoots: string[]; dropActive: boolean }): Promise<{ freedBytes: number; objects: number }> {
    this.unsaved.clear();
    this.unsavedBytes = 0;
    const db = await sentenceDb();
    const keepRoots = new Set(o.keepRoots.filter(root => typeof root === 'string'));
    const releaseKeys = await db.getAllKeys('releases');
    const activeLanguage = await db.get('releases', `active:${language}`) as string | undefined;
    const completeLanguages = new Map<string, string | undefined>();
    for (const key of releaseKeys) {
      if (typeof key !== 'string' || !key.startsWith('complete:')) continue;
      const hash = key.slice('complete:'.length);
      if (!hashPattern.test(hash)) { completeLanguages.set(hash, undefined); continue; }
      try {
        const bytes = await readObject(hash);
        if (!bytes) { completeLanguages.set(hash, undefined); continue; }
        const root = JSON.parse(decoder.decode(bytes)) as { language?: unknown };
        completeLanguages.set(hash, typeof root.language === 'string' ? root.language : undefined);
      } catch {
        completeLanguages.set(hash, undefined);
      }
    }

    const seeds = new Set<string>();
    for (const root of keepRoots) if (hashPattern.test(root)) seeds.add(root);
    if (!o.dropActive && typeof activeLanguage === 'string' && hashPattern.test(activeLanguage)) seeds.add(activeLanguage);
    for (const key of releaseKeys) {
      if (typeof key !== 'string' || !key.startsWith('active:')) continue;
      if (key.slice('active:'.length) === language) continue;
      const value = await db.get('releases', key);
      if (typeof value === 'string' && hashPattern.test(value)) seeds.add(value);
    }
    for (const [hash, rootLanguage] of completeLanguages) {
      if (rootLanguage !== undefined && rootLanguage !== language && hashPattern.test(hash)) seeds.add(hash);
    }
    for (const { hash, root } of this.sessionReleases.values()) {
      if (root.language !== language && hashPattern.test(hash)) seeds.add(hash);
    }

    const marked = new Set<string>();
    const visited = new Set<string>();
    const stack = [...seeds];
    let reads = 0;
    while (stack.length > 0) {
      const hash = stack.pop() as string;
      if (visited.has(hash)) continue;
      visited.add(hash);
      const bytes = await readObject(hash);
      reads++;
      if (reads % PRUNE_BATCH_OBJECTS === 0) await this.foregroundGate();
      if (!bytes) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(decoder.decode(bytes)); } catch { continue; }
      marked.add(hash);
      const values: unknown[] = [parsed];
      while (values.length > 0) {
        const value = values.pop();
        if (Array.isArray(value)) {
          for (const item of value) values.push(item);
        } else if (value !== null && typeof value === 'object') {
          for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            if (hashPattern.test(key) && !visited.has(key)) stack.push(key);
            values.push(item);
          }
        } else if (typeof value === 'string' && hashPattern.test(value) && !visited.has(value)) {
          stack.push(value);
        }
      }
    }

    const postings = (await db.getAllKeys('cardPostings')).filter((key): key is string => typeof key === 'string');
    const postingDeletes: string[] = [];
    for (const key of postings) {
      let parsed: unknown;
      try { parsed = JSON.parse(key); } catch { continue; }
      if (!Array.isArray(parsed) || parsed.length < 2) continue;
      const [lang, tree] = parsed;
      if (lang !== language) continue;
      let drop = false;
      if (typeof tree === 'string') {
        drop = !marked.has(tree);
      } else if (tree !== null && typeof tree === 'object' && !Array.isArray(tree)) {
        const children = (tree as { children?: unknown }).children;
        if (children !== null && typeof children === 'object' && !Array.isArray(children)) {
          drop = Object.values(children as Record<string, unknown>).every(value => typeof value !== 'string' || !marked.has(value));
        }
      }
      if (drop) postingDeletes.push(key);
    }
    for (let i = 0; i < postingDeletes.length; i += PRUNE_BATCH_OBJECTS) {
      const batch = postingDeletes.slice(i, i + PRUNE_BATCH_OBJECTS);
      await this.batchTransaction(db, 'cardPostings', async tx => {
        const store = tx.objectStore('cardPostings');
        for (const key of batch) await store.delete(key);
      });
      if (i + PRUNE_BATCH_OBJECTS < postingDeletes.length) await this.foregroundGate();
    }

    const metaDeletes: IDBValidKey[] = [];
    for (const key of await db.getAllKeys('sentenceMeta')) {
      if (Array.isArray(key) && typeof key[0] === 'string' && !marked.has(key[0])) metaDeletes.push(key);
    }
    for (let i = 0; i < metaDeletes.length; i += PRUNE_BATCH_OBJECTS) {
      const batch = metaDeletes.slice(i, i + PRUNE_BATCH_OBJECTS);
      await this.batchTransaction(db, 'sentenceMeta', async tx => {
        const store = tx.objectStore('sentenceMeta');
        for (const key of batch) await store.delete(key);
      });
      if (i + PRUNE_BATCH_OBJECTS < metaDeletes.length) await this.foregroundGate();
    }

    for (const key of await db.getAllKeys('sessions')) {
      if (typeof key !== 'string' || !key.startsWith('order:')) continue;
      const value = await db.get('sessions', key);
      if (typeof value === 'string' && !marked.has(value)) {
        await db.clear('candidateOrder');
        break;
      }
    }

    // The key goes first so an interrupted sweep leaves objects without a key, which later passes remove, and never a key whose root can no longer be read for its language.
    for (const [hash, rootLanguage] of completeLanguages) {
      if (rootLanguage === language && !keepRoots.has(hash)) await db.delete('releases', `complete:${hash}`);
    }

    const pinned = new Set(pinnedSentenceObjects());
    const objectKeys = (await db.getAllKeys('objects')).filter((key): key is string => typeof key === 'string' && !marked.has(key) && !pinned.has(key));
    let freedBytes = 0;
    let objects = 0;
    for (let i = 0; i < objectKeys.length; i += PRUNE_BATCH_OBJECTS) {
      const chunk = objectKeys.slice(i, i + PRUNE_BATCH_OBJECTS);
      const batch = await this.batchTransaction(db, ['objects', 'downloads'], async tx => {
        const objectStore = tx.objectStore('objects');
        const downloadStore = tx.objectStore('downloads');
        let bytes = 0;
        let deleted = 0;
        // Check the live pin set after the downloads read and queue both deletes
        // with no await between them. A pin arriving later still refetches the
        // object: its delete commits, the read misses, and object() saves it again.
        for (const hash of chunk) {
          const download = await downloadStore.get(hash) as { size?: unknown } | undefined;
          if (pinnedSentenceObjects().includes(hash)) continue;
          const deletes = [objectStore.delete(hash), downloadStore.delete(hash)];
          if (download && typeof download.size === 'number') bytes += download.size;
          deleted++;
          await Promise.all(deletes);
        }
        return { bytes, deleted };
      });
      freedBytes += batch.bytes;
      objects += batch.deleted;
      if (i + PRUNE_BATCH_OBJECTS < objectKeys.length) await this.foregroundGate();
    }

    if (o.dropActive && (typeof activeLanguage !== 'string' || !keepRoots.has(activeLanguage))) {
      if (typeof activeLanguage === 'string') await db.delete('releases', `active:${language}`);
      for (const [key, value] of [...this.sessionReleases]) {
        if (value.root.language === language) this.sessionReleases.delete(key);
      }
      for (const key of [...this.sessions.keys()]) {
        if (key.split(':')[1] === language) this.sessions.delete(key);
      }
      this.preparedReleases.delete(language);
    }

    return { freedBytes, objects };
  }

  async warmCards(language: string, cardIds: string[]): Promise<{ stored: number; bytes: number }> {
    if (cardIds.length === 0) return { stored: 0, bytes: 0 };
    const result = { stored: 0, bytes: 0 };
    const controller = new AbortController();
    const previous = this.warm;
    this.warm = { signal: controller.signal, result };
    try {
      const { root } = await this.release(language, controller.signal);
      for (const card of cardIds) {
        if (this.foreground > 0) break;
        try {
          const ids = await this.lookup<string[]>(language, root.postings, card, false, controller.signal, false) ?? [];
          for (const sid of ids.slice(0, WARM_SENTENCES_PER_CARD)) {
            if (this.foreground > 0) break;
            try {
              const meta = await this.lookup<SentenceMeta>(language, root.metadata, sid, false, controller.signal, false);
              if (!meta) continue;
              await this.object(language, meta[2], false, controller.signal, false);
            } catch { /* one sentence failure never stops the walk */ }
          }
        } catch { /* one card failure never stops the walk */ }
      }
    } finally {
      this.warm = previous;
    }
    return result;
  }

  async mirror(language: string, allowed: () => boolean): Promise<void> {
    if (this.foreground || !allowed()) return;
    const controller = new AbortController(); this.backgroundAbort = controller;
    try {
      const {hash,root} = await this.release(language);
      // `release` may have read the root from memory: save it too, reported as `release` reports it.
      const kept = this.unsaved.get(hash);
      if (kept && await this.saveUnsaved(hash, kept)) this.reportStored(hash, kept.byteLength, false, language, false);
      this.reportMirrorRoot(language, hash);
      const trees = [root.postings,root.metadata,root.shards, ...(root.weights ? [root.weights] : [])];
      const index = bootstrapField(root);
      for (const tree of trees) {
        for await (const _page of this.pages(language,tree,false,controller.signal)) {
          if(this.foreground || !allowed()) {controller.abort();return;}
        }
      }
      // A complete mirror holds the bootstrap index too (spec r2 §3.5).
      if (index) for (let position=0;;position++) {
        const entry=await this.bootstrapEntry(language,index,position,undefined,false,controller.signal);
        if(!entry)break;
        await this.bootstrapPage(language,entry,false,controller.signal);
        if(this.foreground || !allowed()) {controller.abort();return;}
      }
      if (!allowed()) return;
      // Transaction completion markers never substitute for actual blob presence.
      for(const tree of trees)for await(const _page of this.pages(language,tree,true)){
        if(this.foreground||!allowed())return;
      }
      if (index) for (let position=0;;position++) {
        const entry=await this.bootstrapEntry(language,index,position,undefined,true);
        if(!entry)break;
        await this.bootstrapPage(language,entry,true);
        if(this.foreground||!allowed())return;
      }
      const db=await sentenceDb();
      await db.put('releases',hash,`active:${language}`);
      await db.put('releases',true,`complete:${hash}`);
      this.reportMirrorComplete(language, hash);
    } catch (error) { if(!controller.signal.aborted) throw error; }
    finally { if(this.backgroundAbort===controller)this.backgroundAbort=undefined; }
  }

  async mirrorRoots(language: string): Promise<{ active?: string; complete: string[] }> {
    const db = await sentenceDb();
    const active = await db.get('releases', `active:${language}`) as string | undefined;
    const complete: string[] = [];
    for (const key of await db.getAllKeys('releases')) {
      if (typeof key !== 'string' || !key.startsWith('complete:')) continue;
      const hash = key.slice('complete:'.length);
      try {
        const root = await this.object<SentenceRoot>(language, hash, true);
        if (root.language === language) complete.push(hash);
      } catch { /* an unreadable root is not a complete root */ }
    }
    complete.sort();
    return { active, complete };
  }
}
