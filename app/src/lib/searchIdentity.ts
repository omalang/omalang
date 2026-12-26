import {
  ContentVersionChangedError,
  loadChunkAt,
  senseLines,
  type ChunkFile,
  type ContentIndex,
  type LanguageCode,
  type LessonMember,
  type LessonMeta,
  type SearchRow,
} from "./content";
import { teachingKey } from "./teaching";
import { hydrateNids } from "./customLesson";
import { foldYo } from "./yoFold";

export type IdentityBasis = "explicit" | "fallback";
export type ResolutionStatus = "resolved" | "error" | "unavailable";

export interface ExplicitDisplayIdentity {
  basis: "explicit";
  language: LanguageCode;
  version: string;
  nid: string;
  notionId: string;
}

export interface FallbackDisplayIdentity {
  basis: "fallback";
  language: LanguageCode;
  version: string;
  nid: string;
  en: string;
  npos: string;
}

export type DisplayIdentity =
  | ExplicitDisplayIdentity
  | FallbackDisplayIdentity;

export interface RankedSearchRow {
  row: SearchRow;
  rowOrdinal: number;
  tier: number;
}

export interface SearchPlacement {
  key: string;
  row: SearchRow;
  rowOrdinal: number;
  meta?: LessonMeta;
  member?: LessonMember;
  sampleMembers?: LessonMember[];
  error?: string;
}

export interface SearchGroup {
  key: string;
  status: ResolutionStatus;
  language: LanguageCode;
  version: string;
  nid: string;
  identity?: DisplayIdentity;
  identityBasis?: IdentityBasis;
  title: string;
  english: string;
  npos: string;
  placements: SearchPlacement[];
  rank: { tier: number; rowOrdinal: number };
  learnNow: {
    available: boolean;
    reason?: string;
  };
  error?: string;
}

export interface ResolveSearchGroupsOptions {
  language: LanguageCode;
  index: ContentIndex;
  rows: readonly SearchRow[];
  query: string;
  loadChunkFn?: (subunit: string) => Promise<ChunkFile>;
  chunkConcurrency?: number;
  product?: string;
  shouldContinue?: () => boolean;
}


export const MAX_SEARCH_GROUPS = 50;
export const DEFAULT_CHUNK_CONCURRENCY = 4;
export const MAX_RECOVERY_GROUPS = 50;
export const RESOLVE_WINDOW = 8;

/**
 * Legacy version pins are absent here. Never infer identity from member fields.
 */
export const SEARCH_EXPORT_CAPABILITIES: Readonly<
  Record<string, IdentityBasis>
> = {};

/**
 * Resolve the export's identity capability. An index compiled under the
 * identity_capability contract declares it; the compiler
 * writes the field only after checking every search row joins exactly one
 * lesson member. Anything other than the two known values is unknown.
 * Only legacy exports need a version lookup.
 */
export function exportCapability(
  language: LanguageCode,
  version: string,
  declared?: unknown
): IdentityBasis | undefined {
  if (declared === "explicit" || declared === "fallback") return declared;
  if (declared !== undefined && declared !== null) return undefined;
  return SEARCH_EXPORT_CAPABILITIES[language + ":" + version];
}

/** The course carried by a saved Search group link. */
export function linkedSearchLanguage(group: string | null): string | undefined {
  if (!group) return undefined;
  try {
    const key: unknown = JSON.parse(group);
    if (!Array.isArray(key)) return undefined;
    if (key[2] === "card" && typeof key[0] === "string") return key[0];
    if (key[0] === "error" && typeof key[1] === "string") return key[1];
  } catch {
    // Older and malformed selections still open the query in the active course.
  }
}

/** Structured tuple encoding is used for every identity and location key. */
export function tupleKey(values: readonly unknown[]): string {
  return JSON.stringify(values);
}

/** Lowercase, drop the stress mark, and fold ё to е. */
export function normalizeSearchText(value: string): string {
  return foldYo(value.toLowerCase().replace(/\u0301/g, ""));
}

const NON_WORD_CHAR = /[^\p{L}\p{N}]/u;
const SURROGATE = /[\ud800-\udfff]/;

/**
 * How tier 1 (a word starts with the query) is decided for this query:
 * true = by occurrence, false = never possible (the query holds a character
 * the word split treats as a separator), null = the query holds a surrogate,
 * so the original split check decides.
 */
function wordStartMode(query: string): boolean | null {
  if (SURROGATE.test(query)) return null;
  return !NON_WORD_CHAR.test(query);
}

/** True when the code point before `pos` is not a letter or number. */
function separatorBefore(text: string, pos: number): boolean {
  const code = text.charCodeAt(pos - 1);
  if (code < 128) {
    return !((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122));
  }
  const pair =
    code >= 0xdc00 && code <= 0xdfff && pos >= 2 &&
    text.charCodeAt(pos - 2) >= 0xd800 && text.charCodeAt(pos - 2) <= 0xdbff;
  return NON_WORD_CHAR.test(pair ? text.slice(pos - 2, pos) : text[pos - 1]);
}

/** Best tier over already-normalized fields fieldText[start..end). */
function normalizedTier(
  fieldText: readonly string[],
  start: number,
  end: number,
  query: string,
  mode: boolean | null
): number | null {
  let best: number | null = null;
  for (let k = start; k < end; k++) {
    const field = fieldText[k];
    if (best === 1) {
      if (field.startsWith(query)) return 0;
      continue;
    }
    let pos = field.indexOf(query);
    if (pos === -1) continue;
    if (pos === 0) return 0;
    if (mode === null) {
      if (field.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(query))) best = 1;
    } else if (mode) {
      while (pos !== -1) {
        if (separatorBefore(field, pos)) {
          best = 1;
          break;
        }
        pos = field.indexOf(query, pos + 1);
      }
    }
    if (best === null) best = 2;
  }
  return best;
}

export function matchSearchTier(fields: readonly string[], query: string): number | null {
  return normalizedTier(fields.map(normalizeSearchText), 0, fields.length, query, wordStartMode(query));
}

function rowSearchFields(row: SearchRow): string[] {
  const [, english, target, synonyms, , , displayLemma] = row;
  return [
    english,
    target,
    ...(displayLemma && displayLemma !== target ? [displayLemma] : []),
    ...(synonyms ? synonyms.split("|") : []),
  ];
}

interface PreparedSearchCorpus {
  /** Row r's normalized fields: fieldText[fieldStart[r]] … fieldText[fieldStart[r + 1] - 1], in rowSearchFields order. */
  fieldText: string[];
  fieldStart: Uint32Array;
  /** Row ordinals of each nid, ascending. */
  rowOrdinalsByNid: Map<string, number[]>;
  /** The last ranked query and its matching row ordinals, ascending. */
  last?: { query: string; ordinals: number[] };
}

// Keyed by the loaded objects, never by a version string: a re-shipped course
// is always a new rows array and a new index.
const preparedCorpora = new WeakMap<readonly SearchRow[], PreparedSearchCorpus>();
const lessonMetaMaps = new WeakMap<ContentIndex, Map<string, LessonMeta>>();

function prepareSearchCorpus(rows: readonly SearchRow[]): PreparedSearchCorpus {
  const cached = preparedCorpora.get(rows);
  if (cached) return cached;
  const fieldText: string[] = [];
  const fieldStart = new Uint32Array(rows.length + 1);
  const rowOrdinalsByNid = new Map<string, number[]>();
  rows.forEach((row, rowOrdinal) => {
    fieldStart[rowOrdinal] = fieldText.length;
    for (const field of rowSearchFields(row)) {
      const normalized = normalizeSearchText(field);
      fieldText.push(normalized === field ? field : normalized);
    }
    const existing = rowOrdinalsByNid.get(row[0]);
    if (existing) existing.push(rowOrdinal);
    else rowOrdinalsByNid.set(row[0], [rowOrdinal]);
  });
  fieldStart[rows.length] = fieldText.length;
  const prepared: PreparedSearchCorpus = { fieldText, fieldStart, rowOrdinalsByNid };
  preparedCorpora.set(rows, prepared);
  return prepared;
}

export function rankSearchRows(
  rows: readonly SearchRow[],
  rawQuery: string
): RankedSearchRow[] {
  const query = normalizeSearchText(rawQuery.trim());
  if (!query) return [];
  const prepared = prepareSearchCorpus(rows);
  const { fieldText, fieldStart } = prepared;
  const mode = wordStartMode(query);
  // Every match contains the query, so when this query contains the last one
  // its matches are a subset of the last matches (typing forward).
  const candidates = prepared.last && query.includes(prepared.last.query) ? prepared.last.ordinals : null;
  const ordinals: number[] = [];
  const buckets: RankedSearchRow[][] = [[], [], []];
  const visit = (rowOrdinal: number) => {
    const tier = normalizedTier(fieldText, fieldStart[rowOrdinal], fieldStart[rowOrdinal + 1], query, mode);
    if (tier === null) return;
    ordinals.push(rowOrdinal);
    buckets[tier].push({ row: rows[rowOrdinal], rowOrdinal, tier });
  };
  if (candidates) for (const rowOrdinal of candidates) visit(rowOrdinal);
  else for (let rowOrdinal = 0; rowOrdinal < rows.length; rowOrdinal++) visit(rowOrdinal);
  prepared.last = { query, ordinals };
  return [...buckets[0], ...buckets[1], ...buckets[2]];
}

function allLessonMetas(index: ContentIndex): LessonMeta[] {
  return [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ];
}

function lessonMetaMap(index: ContentIndex): Map<string, LessonMeta> {
  const cached = lessonMetaMaps.get(index);
  if (cached) return cached;
  const map = new Map(allLessonMetas(index).map((meta) => [meta.id, meta]));
  lessonMetaMaps.set(index, map);
  return map;
}

function displayTargetFromRow(row: SearchRow): string {
  return row[6] || row[2];
}

function rowNpos(row: SearchRow): string {
  return row[5];
}

function identityFor(
  basis: IdentityBasis,
  language: LanguageCode,
  version: string,
  row: SearchRow,
  member: LessonMember
): DisplayIdentity {
  if (basis === "explicit") {
    if (
      typeof member.notion_id !== "string" ||
      member.notion_id.length === 0 ||
      typeof member.realization_id !== "string" ||
      member.realization_id !== row[0]
    ) {
      throw new Error("Malformed explicit identity");
    }
    return {
      basis,
      language,
      version,
      nid: row[0],
      notionId: member.notion_id,
    };
  }
  return {
    basis,
    language,
    version,
    nid: row[0],
    en: row[1],
    npos: rowNpos(row),
  };
}

function memberNpos(member: LessonMember): string {
  if (typeof member.npos === "string") return member.npos;
  if (member.npos === undefined || member.npos === null) return "";
  throw new Error("Malformed member POS");
}

function assertJoinedMember(
  row: SearchRow,
  member: LessonMember,
  basis: IdentityBasis
): void {
  if (!member || typeof member !== "object") {
    throw new Error("Malformed lesson member");
  }
  if (member.nid !== row[0] || typeof member.en !== "string" || member.en !== row[1]) {
    throw new Error("Exact English join mismatch");
  }
  if (memberNpos(member) !== rowNpos(row)) {
    throw new Error("Exact POS join mismatch");
  }
  if (basis === "explicit") {
    if (
      typeof member.realization_id !== "string" ||
      member.realization_id !== row[0] ||
      typeof member.notion_id !== "string" ||
      member.notion_id.length === 0
    ) {
      throw new Error("Malformed explicit identity");
    }
  }
}

function placementFor(
  language: LanguageCode,
  version: string,
  entry: RankedSearchRow,
  metaById: Map<string, LessonMeta>
): SearchPlacement {
  const meta = metaById.get(entry.row[4]);
  return {
    key: tupleKey([
      "location",
      language,
      version,
      entry.row[4],
      meta?.subunit ?? null,
      entry.row[0],
      entry.rowOrdinal,
    ]),
    row: entry.row,
    rowOrdinal: entry.rowOrdinal,
    meta,
  };
}

function groupTitle(placement: SearchPlacement): string {
  return placement.member?.target || displayTargetFromRow(placement.row);
}

function errorGroup(
  language: LanguageCode,
  version: string,
  match: RankedSearchRow,
  placements: SearchPlacement[],
  error: string
): SearchGroup {
  return {
    key: tupleKey(["error", language, version, match.row[0], match.rowOrdinal]),
    status: "error",
    language,
    version,
    nid: match.row[0],
    title: displayTargetFromRow(match.row),
    english: match.row[1],
    npos: rowNpos(match.row),
    placements,
    rank: { tier: match.tier, rowOrdinal: match.rowOrdinal },
    learnNow: { available: false, reason: "Learn now is unavailable for this word" },
    error,
  };
}

/** The card's English side, as the learner studies it: every sense of the
 *  word ("small, little; young; lowercase"). */
function cardFace(member: LessonMember | undefined, row: SearchRow): string {
  return member ? senseLines(member).join("; ") : row[1];
}

/**
 * Resolve only the nids that match the query, then gather every placement of
 * each matching card. Group its lessons across all meanings and show them
 * with the card's full English side. Chunk requests are deduplicated by
 * subunit and bounded; no corpus chunks are loaded before a query requires
 * them.
 */
export async function resolveSearchGroups(
  options: ResolveSearchGroupsOptions
): Promise<SearchGroup[]> {
  const {
    language,
    index,
    rows,
    query,
    product = "polku",
    chunkConcurrency = DEFAULT_CHUNK_CONCURRENCY,
  } = options;
  if (index.language !== language) {
    throw new Error("Content index language mismatch");
  }
  const version = index.version;
  // Raw IDs still join wire rows. Signed owners decide scheduling identity.
  const basis: IdentityBasis =
    exportCapability(language, version, index.identity_capability) ?? "fallback";
  const rankedMatches = rankSearchRows(rows, query);
  if (rankedMatches.length === 0) return [];

  const metaById = lessonMetaMap(index);
  let { rowOrdinalsByNid } = prepareSearchCorpus(rows);
  const keys = new Map<number, string>();
  if (index.profile_sha256) {
    const placements = new Map<string, number[]>();
    rows.forEach((row, i) => {
      const lesson = metaById.get(row[4]);
      const triple = lesson?.m.find(t => t[0] === row[0]);
      if (!triple) throw Error("Search membership mismatch");
      const key = teachingKey(index, triple);
      keys.set(i, key);
      const ordinals = placements.get(key) ?? [];
      ordinals.push(i);
      placements.set(key, ordinals);
    });
    rowOrdinalsByNid = placements;
  }
  const keyOf = (match: RankedSearchRow) => keys.get(match.rowOrdinal) ?? match.row[0];
  // Each card once, at its best match: rankedMatches is in rank order, so a
  // card's first match is its best (tier, rowOrdinal).
  const seenNids = new Set<string>();
  const bestMatches: RankedSearchRow[] = [];
  for (const match of rankedMatches) {
    if (seenNids.has(keyOf(match))) continue;
    seenNids.add(keyOf(match));
    bestMatches.push(match);
  }

  const chunkCache = new Map<string, Promise<ChunkFile>>();
  const failedSubunits = new Set<string>();
  let versionChange: ContentVersionChangedError | undefined;
  const isCurrent = () => !options.shouldContinue || options.shouldContinue();
  const canLoad = () => isCurrent() && versionChange === undefined;
  const cancellationError = new Error("Search resolution cancelled");
  // Pin each load to the page's index version.
  const load = options.loadChunkFn ?? ((subunit: string) => loadChunkAt(language, version, subunit));
  const limit = createLoadLimiter(chunkConcurrency, canLoad, cancellationError);
  const getChunk = (subunit: string): Promise<ChunkFile> => {
    const cached = chunkCache.get(subunit);
    if (cached) return cached;
    if (!canLoad()) return Promise.reject(cancellationError);
    const promise = limit(() =>
      load(subunit).catch((error: unknown) => {
        // Noted inside the task, so the limiter sees it before it starts the next load.
        if (error instanceof ContentVersionChangedError) versionChange ??= error;
        throw error;
      })
    ).then((chunk) => {
      if (chunk.version !== version) throw new Error("Content chunk version mismatch");
      return chunk;
    });
    // Bookkeeping only; callers still see the rejection.
    promise.catch((error: unknown) => {
      if (error !== cancellationError) failedSubunits.add(subunit);
    });
    chunkCache.set(subunit, promise);
    return promise;
  };

  /** One card: every placement of the nid, or one recovery group; null when cancelled. */
  const resolveNid = async (match: RankedSearchRow): Promise<SearchGroup | null> => {
    const nid = keyOf(match);
    const placements = (rowOrdinalsByNid.get(nid) ?? []).map((rowOrdinal) =>
      placementFor(language, version, { row: rows[rowOrdinal], rowOrdinal, tier: 0 }, metaById)
    );
    const subunits = [
      ...new Set(
        placements
          .map((placement) => placement.meta?.subunit)
          .filter((subunit): subunit is string => Boolean(subunit))
      ),
    ];
    const chunks = new Map<string, ChunkFile>();
    const chunkErrors = new Map<string, string>();
    await Promise.all(
      subunits.map(async (subunit) => {
        if (!isCurrent()) return;
        try {
          chunks.set(subunit, await getChunk(subunit));
        } catch (error) {
          if (error === cancellationError) return;
          chunkErrors.set(subunit, error instanceof Error ? error.message : String(error));
        }
      })
    );
    if (!isCurrent()) return null;

    const resolved: SearchPlacement[] = placements.map((placement) => {
      if (!placement.meta) {
        return { ...placement, error: "Lesson placement is missing from the index" };
      }
      const chunk = chunks.get(placement.meta.subunit);
      if (!chunk) {
        return {
          ...placement,
          error:
            chunkErrors.get(placement.meta.subunit) ??
            "Lesson chunk is unavailable",
        };
      }
      const members =
        chunk.lessons && typeof chunk.lessons === "object"
          ? chunk.lessons[placement.meta.id]
          : undefined;
      if (!Array.isArray(members)) {
        return { ...placement, error: "Lesson join is missing" };
      }
      const candidates = members.filter(
        (member) =>
          Boolean(member) &&
          typeof member === "object" &&
          member.nid === placement.row[0]
      );
      if (candidates.length !== 1) {
        return {
          ...placement,
          error:
            candidates.length === 0
              ? "Lesson join is missing"
              : "Lesson join is ambiguous",
        };
      }
      try {
        assertJoinedMember(placement.row, candidates[0], basis);
        const sampleMembers = [
          candidates[0],
          ...members
            .filter(
              (member) =>
                Boolean(member) &&
                typeof member === "object" &&
                member.nid !== candidates[0].nid
            )
            .slice(0, 2),
        ];
        return { ...placement, member: candidates[0], sampleMembers };
      } catch (error) {
        return {
          ...placement,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    const failures = resolved.filter((placement) => placement.error);
    if (failures.length > 0) {
      // One recovery result per card too, ranked
      // by the card's best match.
      return errorGroup(language, version, match, resolved, failures[0].error ?? "Lesson resolution failed");
    }

    // Preserve the original placement order within each scheduling identity.
    const cardPlacements = [...resolved].sort((a, b) => a.rowOrdinal - b.rowOrdinal);
    const first = cardPlacements[0];
    const identity = identityFor(basis, language, version, first.row, first.member!);
    return {
      key: tupleKey([language, version, "card", nid]),
      status: "resolved" as const,
      language,
      version,
      nid,
      identity,
      identityBasis: basis,
      title: groupTitle(first),
      english: cardFace(first.member, first.row),
      npos: rowNpos(first.row),
      placements: cardPlacements,
      rank: { tier: match.tier, rowOrdinal: match.rowOrdinal },
      learnNow: { available: false, reason: "Learn now is unavailable for this word" },
    };
  };

  // Certain to become a recovery group: a placement without a lesson, or one whose chunk already failed.
  const knownError = (nid: string): boolean =>
    (rowOrdinalsByNid.get(nid) ?? []).some((rowOrdinal) => {
      const meta = metaById.get(rows[rowOrdinal][4]);
      return !meta || failedSubunits.has(meta.subunit);
    });
  const pending = new Map<number, Promise<SearchGroup | null>>();
  const kept: SearchGroup[] = [];
  let started = 0;
  let resolvedCount = 0;
  let recoveryCount = 0;
  for (let i = 0; i < bestMatches.length; i++) {
    if (!isCurrent()) break;
    if (versionChange) throw versionChange;
    const recoveryFull = recoveryCount >= MAX_RECOVERY_GROUPS;
    if (recoveryFull && knownError(keyOf(bestMatches[i]))) {
      pending.delete(i);
      continue;
    }
    if (started < i) started = i;
    // Never start more cards than the resolved groups still missing.
    const windowEnd = Math.min(
      bestMatches.length,
      i + Math.min(RESOLVE_WINDOW, MAX_SEARCH_GROUPS - resolvedCount)
    );
    for (; started < windowEnd; started++) {
      if (!canLoad()) break;
      if (recoveryFull && knownError(keyOf(bestMatches[started]))) continue;
      const promise = resolveNid(bestMatches[started]);
      promise.catch(() => undefined); // an abandoned window entry must not surface as unhandled
      pending.set(started, promise);
    }
    const group = await (pending.get(i) ?? resolveNid(bestMatches[i]));
    pending.delete(i);
    if (!group) continue;
    if (group.status === "resolved") {
      kept.push(group);
      resolvedCount += 1;
    } else if (recoveryCount < MAX_RECOVERY_GROUPS) {
      kept.push(group);
      recoveryCount += 1;
    }
    if (resolvedCount >= MAX_SEARCH_GROUPS) break;
  }
  if (versionChange) throw versionChange;

  if (isCurrent()) {
    await Promise.all(
      kept.map(async (group) => {
        if (group.status !== "resolved") return;
        // Learn now adds the card (the nid); it is available when the queue's own
        // hydration path can load that card.
        let hydrated = false;
        try {
          hydrated = (await hydrateNids(index, [group.nid], getChunk)).length === 1;
        } catch {
          hydrated = false;
        }
        group.learnNow = hydrated
          ? { available: true }
          : { available: false, reason: "Learn now could not load this word" };
      })
    );
  }
  // A skipped card's loads may still be in flight; let them report.
  await Promise.allSettled(chunkCache.values());
  if (versionChange) throw versionChange;
  return kept.sort((a, b) => a.rank.tier - b.rank.tier || a.rank.rowOrdinal - b.rank.rowOrdinal);
}

function createLoadLimiter(
  limit: number,
  canLoad: () => boolean,
  cancelled: Error
): <T>(task: () => Promise<T>) => Promise<T> {
  const max = Math.max(1, limit);
  let active = 0;
  const queue: Array<() => void> = [];
  const pump = () => {
    while (active < max && queue.length > 0) queue.shift()!();
  };
  return <T>(task: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        if (!canLoad()) {
          reject(cancelled);
          return;
        }
        active += 1;
        let running: Promise<T>;
        try {
          running = task(); // started synchronously: a cancellation it causes is seen at once
        } catch (error) {
          running = Promise.reject(error);
        }
        running.then(resolve, reject).finally(() => {
          active -= 1;
          pump();
        });
      });
      pump();
    });
}

export type SearchFailureAction =
  | { kind: "reload-corpus"; toVersion: string }
  | { kind: "show-load-error" }
  | { kind: "show-resolution-error" };

/** A re-shipped course reloads the page's rows and index once per new version. */
export function searchFailureAction(reason: unknown, retriedVersion: string | null): SearchFailureAction {
  if (!(reason instanceof ContentVersionChangedError)) return { kind: "show-resolution-error" };
  return reason.toVersion !== retriedVersion
    ? { kind: "reload-corpus", toVersion: reason.toVersion }
    : { kind: "show-load-error" };
}
