import { sentenceDb, readObject, saveObject, sha256, pinSentenceObjects, pinnedSentenceObjects, MAX_SENTENCE_OBJECT_BYTES } from './sentenceStorageDb';
import { expandSentence, sentenceEligible, type BootstrapDirectory, type BootstrapField, type BootstrapPage, type BootstrapPageEntry, type CompactSentence, type Directory, type Rows, type SentenceMeta, type SentenceRoot, type StorageRequest, type StorageSelection } from './sentenceStorageTypes';

const decoder = new TextDecoder();
const hashPattern = /^[a-f0-9]{64}$/;
export const PRUNE_BATCH_OBJECTS = 500;
export const WARM_SENTENCES_PER_CARD = 3;
// Match the publisher's sorted compact UTF-8 JSON, including its final newline.
// Build strings directly: JSON.stringify(object) reorders numeric-looking keys.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '['+value.map(canonicalJson).join(',')+']';
  if (value !== null && typeof value === 'object') return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalJson((value as Record<string,unknown>)[key])).join(',')+'}';
  return JSON.stringify(value);
}
type IndexPage<T> = Rows<T> | Directory;
/** Exposure-weight curve, a tuning knob: weight(P) = 1 + WEIGHT_SCALE × pct(P).
 *  The curve is versioned into the candidateOrder scope hash (acceptance 6), so
 *  a changed curve never reuses a persisted order. */
export const WEIGHT_SCALE = 4;
export const WEIGHT_CURVE_VERSION = 'polku-cloze-exposure-weight-v1';
/** A weights page carries its release pin and scale alongside the rows so the
 *  engine can reject a table from another course version. */
interface WeightsPage { kind: string; rows?: Record<string, number>; course_version?: string; scale?: number; encoding?: string; count?: number; packed?: string }

/** `delta-b36-v1` (2026-09-26): one weights object for any card count. Cards ascending as
 *  `<delta>.<value>` base-36 pairs, comma-separated. A plain {card: value} map needed 17 objects at
 *  13k fi cards, more than a first session's four-object discovery window can fetch. */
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

/** `fixed2-b64-v1` card ranks (bug 4, 2026-09-27): each release card's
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

/** [tier, unseenLemma, lemmaServed/weight, unseenSentence, -P, sentenceId, token, occurrenceId].
 *  Tier 0 is a scheduled cloze item ranked by its due instant (earliest first);
 *  tier 1 is an unscheduled occurrence ranked by the exposure key. */
type Rank = [number, number, number, number, number, string, number, string];
class DiscoveryWindowEnd extends Error {}

/** How long a pointer read ahead of a session stays fresh enough to adopt. */
const PREPARED_RELEASE_MS = 30_000;

/**
 * TEMPORARY EXCEPTION to the 6-request cloze bootstrap budget: a beginner's first eligible sentences are
 * scattered over most metadata pages, so the bootstrap walk fetched ~300
 * objects one after another. Each window now prefetches the walk's next
 * postings and metadata lookups in parallel. It fetches the same objects the
 * walk would, only concurrently. Remove it when the build-emitted
 * beginner-ordered bootstrap index ("option B") lands.
 */
const PREFETCH_CONCURRENCY = 8;
const PREFETCH_CARDS = 16;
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
    page: number; pageOffset: number; pins: Set<string>; indexDone: boolean }>();
  private weightsCache = new Map<string, Map<string, number>>();
  /** A packed weights object's card order, for the ranks positional over it. */
  private weightsOrder = new Map<string, string[]>();
  /** Per ranks hash: the table, or null when it failed to load or line up. */
  private ranksCache = new Map<string, Map<string, number> | null>();
  /** The sentence release pinned for each practice session (D1, 2026-09-26):
   *  a session reads the no-store pointer once, not on every discovery
   *  window. A new session (a new Cloze page visit) reads it afresh. */
  private sessionReleases = new Map<string, {hash: string; root: SentenceRoot}>();
  /** A release pointer read as the page opens, alongside the page's own
   *  start-up reads, instead of after them (bug 5, 2026-09-27). The next new
   *  session adopts it as its pinned release, so a session still reads the
   *  pointer exactly once (D1), only earlier. */
  private preparedReleases = new Map<string, {at: number; release: Promise<{hash: string; root: SentenceRoot}>}>();
  private warm?: { signal: AbortSignal; result: { stored: number; bytes: number } };
  // Bind the global fetch: calling it as `this.fetcher(...)` otherwise passes
  // the engine as the receiver, and browsers throw
  // "Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation".
  constructor(private fetcher: typeof fetch = fetch.bind(globalThis), private weightCurveVersion: string = WEIGHT_CURVE_VERSION, private hooks: SentenceEngineHooks = {}) {}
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
  /** Set while a prefetch runs: its fetches do not spend the window allowance. */
  private prefetching = false;

  async object<T>(language: string, hash: string, localOnly = false, signal?: AbortSignal, counted = true): Promise<T> {
    if (!hashPattern.test(hash)) throw new Error('Invalid sentence object hash');
    let bytes = await readObject(hash);
    let reused = bytes !== undefined;
    let stored = reused;
    const shared = bytes ? undefined : this.inflight.get(hash);
    if (shared) {
      const result = await shared;
      bytes = result.bytes;
      reused = true;
      stored = result.stored;
    }
    if (!bytes) {
      if (localOnly) throw new Error('Sentence object evicted');
      if (!this.prefetching && counted) {
        if(this.networkRemaining <= 0)throw new DiscoveryWindowEnd();
        this.networkRemaining--;
      }
      const fetching = (async () => {
        const response = await this.fetcher(`/content/${language}/sentences/objects/${hash}.json`, { signal });
        if (!response.ok) throw new Error(`Sentence object unavailable: ${response.status}`);
        const body = new Uint8Array(await response.arrayBuffer());
        if (body.byteLength > MAX_SENTENCE_OBJECT_BYTES || await sha256(body) !== hash) throw new Error('Sentence object integrity failure');
        const saved = await saveObject(hash, body);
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
      if (root.schema_version !== 3 || root.language !== language || root.policy !== 'card-only/bootstrap-64-16-v1') throw new Error('Unsupported sentence release');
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
      // Legacy pointers still load using the original four-object allowance.
      if (Number.isFinite(this.networkRemaining)) this.networkRemaining++;
      root = await this.object<SentenceRoot>(language, hash, false, signal);
    }
    if (root.schema_version !== 3 || root.language !== language || root.policy !== 'card-only/bootstrap-64-16-v1') throw new Error('Unsupported sentence release');
    // New online sessions immediately use the current acceptance root. The old
    // offline pointer remains coherent until all new metadata has been staged.
    return { hash, root };
  }

  /** Option A prefetch (see PREFETCH_CONCURRENCY): the next cards' postings,
   *  then the metadata of the sentences the walk will read next, in parallel. */
  private async prefetchWindow(language: string, root: SentenceRoot, cards: readonly string[], card: number, offset: number): Promise<void> {
    // Already local (a warm visit): the walk reads the cache; skip the probe work.
    const probeCard = cards[card];
    if (probeCard === undefined) return;
    try {
      const ids = await this.lookup<string[]>(language, root.postings, probeCard, true);
      const probeSid = ids?.[offset] ?? ids?.[0];
      if (probeSid === undefined || await this.lookup<SentenceMeta>(language, root.metadata, probeSid, true) !== undefined) return;
    } catch { /* not local yet: prefetch */ }
    this.prefetching = true;
    try {
      const upcoming = cards.slice(card, card + PREFETCH_CARDS);
      const postings = new Map<string, string[]>();
      await runPool(upcoming, PREFETCH_CONCURRENCY, async (id) => {
        postings.set(id, (await this.lookup<string[]>(language, root.postings, id)) ?? []);
      });
      const sids: string[] = [];
      const seen = new Set<string>();
      upcoming.forEach((id, position) => {
        for (const sid of (postings.get(id) ?? []).slice(position === 0 ? offset : 0)) {
          if (sids.length >= PREFETCH_SENTENCES) return;
          if (!seen.has(sid)) { seen.add(sid); sids.push(sid); }
        }
      });
      await runPool(sids, PREFETCH_CONCURRENCY, (sid) => this.lookup<SentenceMeta>(language, root.metadata, sid));
    } finally { this.prefetching = false; }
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

  async lookup<T>(language: string, hash: string | Directory, key: string, localOnly = false, signal?: AbortSignal, counted = true): Promise<T | undefined> {
    const indexKey=JSON.stringify([language,hash,key]);
    try {const cached=await (await sentenceDb()).get('cardPostings',indexKey);if(cached!==undefined)return cached as T;}catch{}
    const digest = await sha256(new TextEncoder().encode(key));
    for (let depth=0;depth<=64;depth++) {
      const page: IndexPage<T> = typeof hash==='string' ? await this.object<IndexPage<T>>(language, hash, localOnly, signal, counted) : hash;
      if (page.kind !== 'directory') {
        const value=(page as Rows<T>).rows[key];
        if(value!==undefined)try{await (await sentenceDb()).put('cardPostings',value,indexKey);}catch{}
        return value;
      }
      const dir = page as Directory;
      if (dir.bits !== undefined && ![1,5,6,7,8].includes(dir.bits)) throw new Error('Unsupported sentence routing bits');
      const bucket=dir.bits!==undefined && dir.bits>=5 && dir.bits<=8?(parseInt(digest.slice(0,2),16)>>(8-dir.bits)).toString(16).padStart(2,'0'):
        dir.bits===1?String((parseInt(digest[Math.floor(dir.depth/4)],16)>>(3-dir.depth%4))&1):digest[dir.depth];
      const child = dir.children[bucket];
      if (!child) return undefined;
      hash = child;
    }
    throw new Error('Invalid radix directory');
  }

  async *pages<T>(language: string, hash: string | Directory, localOnly = false, signal?: AbortSignal): AsyncGenerator<Rows<T>> {
    const doc = typeof hash==='string' ? await this.object<IndexPage<T>>(language, hash, localOnly, signal) : hash;
    if (doc.kind === 'directory') {
      for (const [, child] of Object.entries((doc as Directory).children).sort()) yield* this.pages<T>(language, child, localOnly, signal);
    } else yield doc as Rows<T>;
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
        session = {root: hash, mode: complete ? 'global' : 'bootstrap', card: 0, offset: 0, membership: '', page: 0, pageOffset: 0, pins: new Set(), indexDone: false};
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
      const indexUsable = index !== undefined && Number.isInteger(rank) && (rank as number) >= 0 && (rank as number) < index.lessons && request.membership.length > 0;
      if (session.mode === 'bootstrap' && indexUsable && !session.indexDone && session.card === 0 && session.offset === 0) session.mode = 'index';
      if (session.mode === 'index' && !indexUsable) { session.mode = 'bootstrap'; session.card = 0; session.offset = 0; session.membership = ''; }
      const membership = new Set(request.membership), blocked = new Set(request.blockedCards), visited = new Set(request.visited);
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
      for (const a of request.attempts) {
        lemmaServed.set(a.card,(lemmaServed.get(a.card)??0)+1);
        sentenceServed.set(a.sentence,(sentenceServed.get(a.sentence)??0)+1);
      }
      // P-weighted exposure deficit. The percentile is membership-relative and
      // computed over the release's quantized table; the curve's extremes are
      // rescaled to 0 and 1 so the weights span 1..1+WEIGHT_SCALE. A membership
      // card absent from the table (a card added to the tree after this release
      // was published) gets percentile 0, the neutral weight 1, and raw P 0.
      //
      // The root names both the weights table and the index pages, so this
      // window's first index page loads alongside the weights instead of after
      // them (bug 5, 2026-09-27). The walk reads it through the same object
      // cache, stored or in flight, so no extra allowance is spent.
      const indexMembershipKey = session.mode === 'index' ? JSON.stringify([[...membership].sort(),request.blockedCards,request.reportedHashes]) : '';
      if (session.mode === 'index' && index) {
        const position = session.membership === indexMembershipKey ? session.page : 0;
        void this.bootstrapEntry(request.language, index, position)
          .then(entry => entry && !(ceiling !== undefined && entry[1] > ceiling) ? this.object(request.language, entry[0]) : undefined)
          .catch(() => {});
      }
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
          while (low < high) { const mid = (low+high)>>1; if (memberValues[mid] < value) low = mid+1; else high = mid; }
          pct = low / (memberValues.length - 1);
        }
        pctCache.set(card, pct);
        return pct;
      };
      const weightOf = (card: string): number => 1 + WEIGHT_SCALE * pctOf(card);
      // Cloze lane delivery. Scheduled keys arrive with their due instants and
      // take precedence over the exposure key; a key whose instant is
      // still in the future is excluded from this selection.
      const clozeDue = new Map<string, number>();
      for (const [key, due] of request.clozeDue ?? []) {
        const dueAt = Date.parse(due);
        if (Number.isFinite(dueAt)) clozeDue.set(key, dueAt);
      }
      const clozeNowMs = request.clozeNow ? Date.parse(request.clozeNow) : Date.now();
      const rankOf = (meta: SentenceMeta, oid: string, token: number, card: string, clozeKey?: string): Rank => {
        if (clozeKey !== undefined) {
          const dueAt = clozeDue.get(clozeKey);
          if (dueAt !== undefined) return [0, dueAt, 0, 0, 0, meta[7], token, oid];
        }
        const served = lemmaServed.get(card) ?? 0;
        return [1, served > 0 ? 1 : 0, served / weightOf(card),
          (sentenceServed.get(meta[7]) ?? 0) > 0 ? 1 : 0, -(table.get(card) ?? 0), meta[7], token, oid];
      };
      let best: {sid: string; meta: SentenceMeta; oid: string; rank: Rank} | undefined;
      /** Returns how many unvisited occurrences of an eligible sentence it ranked. */
      const consider = (sid: string, meta: SentenceMeta, limit = Infinity): number => {
        sid = meta[7];
        if(meta[8]?.some(([id,fingerprint])=>reports.get(id)?.includes(fingerprint)))return 0;
        if (!sentenceEligible(meta, membership, blocked)) return 0;
        let inspected=0;
        for (const [oid, token, card, clozeKey] of meta[3]) {
          if (visited.has(oid) || defective.has(oid)) continue;
          if(inspected++>=limit)break;
          const rank = rankOf(meta, oid, token, card, clozeKey);
          if (rank[0] === 0 && rank[1] > clozeNowMs) continue;
          if (!best || compare(rank,best.rank)<0) best = {sid,meta,oid,rank};
        }
        return inspected;
      };
      let exhausted = false;
      let indexExhausted = false;
      if (session.mode === 'global') {
        try {
          const db=await sentenceDb();
          const scope=await sha256(new TextEncoder().encode(JSON.stringify([request.account,request.language,hash,request.membership,request.attempts,request.blockedCards,request.reportedHashes,request.defectiveOccurrences??[],request.clozeDue,{version:this.weightCurveVersion,scale:WEIGHT_SCALE},request.bootstrapRank??null])));
          if(!await db.get('sessions',`order:${scope}`)||await db.getKey('sentenceMeta',IDBKeyRange.bound([hash],[hash,[]]))===undefined){
            await db.clear('candidateOrder');
            await db.clear('sessions');
            // The worker constructs the account-derived ordering a page at a
            // time; IDB keys carry the exact contract tiebreak order.
            for await (const page of this.pages<SentenceMeta>(request.language, root.metadata, true)) {
              const tx=db.transaction(['candidateOrder','sentenceMeta'],'readwrite');
              for(const [ordinal,meta] of Object.entries(page.rows)){
                await tx.objectStore('sentenceMeta').put(meta,[hash,ordinal]);
                if(!sentenceEligible(meta,membership,blocked)||meta[8]?.some(([id,fp])=>reports.get(id)?.includes(fp)))continue;
                for(const [oid,token,card,clozeKey] of meta[3]){
                  if(defective.has(oid))continue;
                  await tx.objectStore('candidateOrder').put([ordinal,oid],[scope,...rankOf(meta,oid,token,card,clozeKey)]);
                }
              }
              await tx.done;
            }
            await db.put('sessions',hash,`order:${scope}`);
          }
          let cursor=await db.transaction('candidateOrder').store.openCursor(IDBKeyRange.bound([scope],[scope,[]]));
          while(cursor){
            const [ordinal,oid]=cursor.value as [string,string];
            if(!visited.has(oid)){
              const meta=await db.get('sentenceMeta',[hash,ordinal]) as SentenceMeta|undefined;
              if(!meta)throw new Error('Candidate metadata evicted');
              // consider applies current gates even to a persisted order; an
              // entry that is currently not-yet-due or gated must not stop the
              // scan before a later eligible candidate.
              consider(meta[7],meta);
              if(best)break;
            }
            cursor=await cursor.continue();
          }
          exhausted = true;
        } catch { session.mode = 'bootstrap'; session.card = 0; session.offset=0; best = undefined; }
      }
      if (session.mode === 'index' && index) {
        // Page rows are candidates, not answers: the unchanged eligibility test,
        // visited/defective skips and Rank decide. Windows resume at {page, offset}.
        if(session.membership!==indexMembershipKey){session.page=0;session.pageOffset=0;session.membership=indexMembershipKey;}
        const start={page:session.page,offset:session.pageOffset};
        let sentences=0, occurrences=0, ended=false, failed=false;
        // A beginner knows few ranked cards: no eligible sentence can have K
        // above the highest of them, so the scan ends there, and an index
        // without a candidate is the whole answer (UX audit F-01: a 5-word
        // learner paged all 41 pages, then walked postings for minutes).
        // Reserve one request for the chosen body, as the postings walk does.
        this.networkRemaining--;
        try {
          outer: for(;;) {
            const entry=await this.bootstrapEntry(request.language,index,session.page,session.pins);
            if(!entry||(ceiling!==undefined&&entry[1]>ceiling)){ended=true;break;}
            const page=await this.bootstrapPage(request.language,entry);
            session.pins.add(entry[0]);
            while(session.pageOffset<page.rows.length) {
              const meta=page.rows[session.pageOffset++][2];
              const ranked=consider(meta[7],meta,64-occurrences);
              if(ranked>0){sentences++;occurrences+=ranked;}
              if(sentences>=16||occurrences>=64)break outer;
            }
            session.page++;session.pageOffset=0;
          }
        } catch(error) {if(!(error instanceof DiscoveryWindowEnd))failed=true;}
        finally {this.networkRemaining++;}
        // The index holds only sentences with K below its `lessons`. An empty
        // index is the whole answer only when the learner's highest card is
        // also below that; a card ranked at or past it can open sentences the
        // index does not hold, so hand over to the postings walk instead; so
        // does a known card with no path lesson.
        if(!failed&&ended&&!best&&ceiling!==undefined&&ceiling<index.lessons&&!offPath){
          indexExhausted=true;
        } else if(failed||(ended&&!best)){
          // Same-window fallback (B10) and the end of the index both hand over
          // to the postings walk from its start; nothing is surfaced.
          session.mode='bootstrap';session.card=0;session.offset=0;session.membership='';session.indexDone=true;
        } else if(best){session.page=start.page;session.pageOffset=start.offset;}
      }
      if (session.mode === 'bootstrap') {
        // Stable card/posting traversal; visited IDs prevent duplicate exercises.
        // A bounded empty window is explicitly searching, never exhaustion.
        const cards = [...membership].sort();
        const membershipKey=JSON.stringify([cards,request.blockedCards,request.reportedHashes]);
        if(session.membership!==membershipKey){session.card=0;session.offset=0;session.membership=membershipKey;}
        const start={card:session.card,offset:session.offset};
        await this.prefetchWindow(request.language, root, cards, session.card, session.offset);
        let sentences = 0, occurrences = 0, queriedCards=0;
        const seen = new Set<string>();
        // Reserve one request for the chosen body; discovery is resumable.
        this.networkRemaining--;
        try {
          outer: while(session.card<cards.length && queriedCards++<64) {
            const ids=await this.lookup<string[]>(request.language,root.postings,cards[session.card])??[];
            while(session.offset<ids.length) {
              const sid=ids[session.offset];
              if(seen.has(sid)){session.offset++;continue;}
              const meta=await this.lookup<SentenceMeta>(request.language,root.metadata,sid);
              session.offset++;seen.add(sid);
              if(meta){consider(sid,meta,64-occurrences);sentences++;occurrences+=meta[3].length;}
              if(sentences>=16||occurrences>=64)break outer;
            }
            session.card++;session.offset=0;
          }
        } catch(error) {if(!(error instanceof DiscoveryWindowEnd))throw error;}
        finally {this.networkRemaining++;}
        exhausted=session.card>=cards.length;
        // Revisit this window after selection to serve remaining occurrences.
        if (best) {session.card=start.card;session.offset=start.offset;}
      }
      if (indexExhausted) exhausted = true;
      if (!best) return {status: exhausted?'exhausted':'searching',mode:session.mode,root:hash};
      const chosen = best as {sid:string;meta:SentenceMeta;oid:string;rank:Rank};
      pinSentenceObjects([hash,chosen.meta[2],...session.pins]);
      const shard = await this.object<Rows<CompactSentence>>(request.language, chosen.meta[2]);
      const row = shard.rows[chosen.sid];
      if (!row || row[1] !== chosen.meta[0] || JSON.stringify(row[7])!==JSON.stringify(chosen.meta[1])) throw new Error('Sentence metadata/body mismatch');
      const expanded = expandSentence(row, request.language, hash, chosen.meta[3]);
      const occurrence = expanded.occurrences.find(o=>o.occurrence_id===chosen.oid);
      if (!occurrence || !sentenceEligible(chosen.meta,membership,blocked)) throw new Error('Ineligible occurrence');
      return {status:'selected',mode:session.mode,root:hash,sentence:expanded.sentence,occurrence,attribution:expanded.attribution,fingerprints:chosen.meta[8]};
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
