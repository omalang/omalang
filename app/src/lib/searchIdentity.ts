import {
  loadChunk,
  senseLines,
  type ChunkFile,
  type ContentIndex,
  type LanguageCode,
  type LessonMember,
  type LessonMeta,
  type SearchRow,
} from "./content";
import { hydrateNids } from "./customLesson";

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

interface ResolutionResult {
  group: SearchGroup;
  loadChunk?: (subunit: string) => Promise<ChunkFile>;
}

export const MAX_SEARCH_GROUPS = 50;
export const DEFAULT_CHUNK_CONCURRENCY = 4;

/**
 * Capability is explicit and version-bound. Versions are intentionally
 * pinned to the currently shipped exports; an unknown version is never
 * inferred from member fields.
 */
export const SEARCH_EXPORT_CAPABILITIES: Readonly<
  Record<string, IdentityBasis>
> = {
  // Keep the previous pins until the re-ship is live, so this table and the
  // content can deploy in either order.
  "fi:4a034c1b": "explicit",
  "sv:c1b0e803": "explicit",
  "fi:71aab05e": "explicit",
  "sv:d53c04f7": "explicit",
  "fi:0f876d7f": "explicit",
  "sv:310f8748": "explicit",
  "fi:c2b1dfb2": "explicit",
  "sv:4c3e9d87": "explicit",
  "ru:b444f110": "fallback",
  "de:ec7b0cf1": "fallback",
};

/**
 * Read the search identity capability declared by the index. Accept explicit or fallback
 * identity and reject any unrecognized value.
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

/** Structured tuple encoding is used for every identity and location key. */
export function tupleKey(values: readonly unknown[]): string {
  return JSON.stringify(values);
}

export function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/\u0301/g, "");
}

export function matchSearchTier(fields: readonly string[], query: string): number | null {
  let best: number | null = null;
  for (const field of fields) {
    const normalized = normalizeSearchText(field);
    if (normalized.startsWith(query)) return 0;
    if (!normalized.includes(query)) continue;
    const wordStart = normalized
      .split(/[^\p{L}\p{N}]+/u)
      .some((word) => word.startsWith(query));
    const tier = wordStart ? 1 : 2;
    if (best === null || tier < best) best = tier;
  }
  return best;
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

export function rankSearchRows(
  rows: readonly SearchRow[],
  rawQuery: string
): RankedSearchRow[] {
  const query = normalizeSearchText(rawQuery.trim());
  if (!query) return [];
  const buckets: RankedSearchRow[][] = [[], [], []];
  rows.forEach((row, rowOrdinal) => {
    const tier = matchSearchTier(rowSearchFields(row), query);
    if (tier !== null) buckets[tier].push({ row, rowOrdinal, tier });
  });
  return [...buckets[0], ...buckets[1], ...buckets[2]];
}

function allLessonMetas(index: ContentIndex): LessonMeta[] {
  return [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ];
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

async function mapBounded<T, R>(
  values: readonly T[],
  concurrency: number,
  task: (value: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(values.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= values.length) return;
      results[index] = await task(values[index]);
    }
  };
  const workers = Math.min(Math.max(1, concurrency), Math.max(1, values.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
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
 * each matching card. A card's lessons across all its meanings form one group, shown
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
  // Grouping is by card, so it needs no meaning identity. The capability
  // still decides how strictly each joined member is checked.
  const basis: IdentityBasis =
    exportCapability(language, version, index.identity_capability) ?? "fallback";
  const rankedMatches = rankSearchRows(rows, query);
  if (rankedMatches.length === 0) return [];

  const metaById = new Map(allLessonMetas(index).map((meta) => [meta.id, meta]));
  const rowsByNid = new Map<string, RankedSearchRow[]>();
  rows.forEach((row, rowOrdinal) => {
    const entry = { row, rowOrdinal, tier: 0 };
    const existing = rowsByNid.get(row[0]);
    if (existing) existing.push(entry);
    else rowsByNid.set(row[0], [entry]);
  });
  const matchingByNid = new Map<string, RankedSearchRow[]>();
  for (const match of rankedMatches) {
    const existing = matchingByNid.get(match.row[0]);
    if (existing) existing.push(match);
    else matchingByNid.set(match.row[0], [match]);
  }

  const chunkCache = new Map<string, Promise<ChunkFile>>();
  const isCurrent = () => !options.shouldContinue || options.shouldContinue();
  const cancellationError = new Error("Search resolution cancelled");
  const load = options.loadChunkFn ?? ((subunit: string) => loadChunk(language, subunit));
  const getChunk = (subunit: string): Promise<ChunkFile> => {
    const cached = chunkCache.get(subunit);
    if (cached) return cached;
    if (!isCurrent()) return Promise.reject(cancellationError);
    const promise = load(subunit).then((chunk) => {
      if (chunk.version !== version) throw new Error("Content chunk version mismatch");
      return chunk;
    });
    chunkCache.set(subunit, promise);
    return promise;
  };

  const nidResults: ResolutionResult[][] = [];
  for (const [nid, matches] of matchingByNid.entries()) {
    if (options.shouldContinue && !options.shouldContinue()) break;
    const items: ResolutionResult[] = await (async (): Promise<ResolutionResult[]> => {
      const entries = rowsByNid.get(nid) ?? [];

      const placements = entries.map((entry) =>
        placementFor(language, version, entry, metaById)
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
      await mapBounded(subunits, chunkConcurrency, async (subunit) => {
        if (!isCurrent()) return;
        try {
          chunks.set(subunit, await getChunk(subunit));
        } catch (error) {
          if (error === cancellationError) return;
          chunkErrors.set(subunit, error instanceof Error ? error.message : String(error));
        }
      });
      if (!isCurrent()) return [];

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
        // by the card's best match; matches arrive in rank order.
        return [
          {
            group: errorGroup(
              language,
              version,
              matches[0],
              resolved,
              failures[0].error ?? "Lesson resolution failed"
            ),
          },
        ];
      }

      // One group per card: every placement of the nid, whatever its meaning.
      const cardPlacements = [...resolved].sort((a, b) => a.rowOrdinal - b.rowOrdinal);
      const first = cardPlacements[0];
      const identity = identityFor(basis, language, version, first.row, first.member!);
      const rank = matches.reduce(
        (best, match) =>
          match.tier < best.tier ||
          (match.tier === best.tier && match.rowOrdinal < best.rowOrdinal)
            ? { tier: match.tier, rowOrdinal: match.rowOrdinal }
            : best,
        { tier: 2, rowOrdinal: Number.MAX_SAFE_INTEGER }
      );
      return [
        {
          group: {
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
            rank,
            learnNow: { available: false, reason: "Learn now is unavailable for this word" },
          },
          loadChunk: getChunk,
        },
      ];
    })();
    nidResults.push(items);
    const resolvedSoFar = nidResults
      .flat()
      .filter((item) => item.group.status === "resolved")
      .sort(
        (a, b) =>
          a.group.rank.tier - b.group.rank.tier ||
          a.group.rank.rowOrdinal - b.group.rank.rowOrdinal
      );
    if (resolvedSoFar.length >= MAX_SEARCH_GROUPS) {
      const cutoff = resolvedSoFar[MAX_SEARCH_GROUPS - 1].group.rank;
      const nextBest = [...matchingByNid.entries()]
        .find(([candidateNid]) => !nidResults.some((result) => result.some((item) => item.group.nid === candidateNid)))?.[1][0];
      if (
        nextBest &&
        (nextBest.tier > cutoff.tier ||
          (nextBest.tier === cutoff.tier &&
            nextBest.rowOrdinal > cutoff.rowOrdinal))
      ) {
        break;
      }
    }
  }

  const resolvedItems = nidResults.flat();
  const groups = resolvedItems.map((item) => item.group);
  for (const candidate of resolvedItems) {
    if (!isCurrent()) break;
    if (candidate.group.status !== "resolved" || !candidate.loadChunk) continue;
    // Learn now adds the card (the nid); it is available when the queue's own
    // hydration path can load that card.
    let hydrated = false;
    try {
      hydrated =
        (await hydrateNids(index, [candidate.group.nid], candidate.loadChunk)).length === 1;
    } catch {
      hydrated = false;
    }
    candidate.group.learnNow = hydrated
      ? { available: true }
      : { available: false, reason: "Learn now could not load this word" };
  }
  const rankedGroups = groups.sort(
    (a, b) =>
      a.rank.tier - b.rank.tier || a.rank.rowOrdinal - b.rank.rowOrdinal
  );
  const resolvedGroups = rankedGroups
    .filter((group) => group.status === "resolved")
    .slice(0, MAX_SEARCH_GROUPS);
  const recoveryGroups = rankedGroups.filter(
    (group) => group.status !== "resolved"
  );
  return [...resolvedGroups, ...recoveryGroups].sort(
    (a, b) =>
      a.rank.tier - b.rank.tier || a.rank.rowOrdinal - b.rank.rowOrdinal
  );
}
