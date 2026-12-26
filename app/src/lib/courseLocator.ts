import type { ContentIndex, LessonMeta } from "./content";

/**
 * Where a card's lesson chunk lives, and which chunks sit nearest to it,
 * without the course index.
 * The index is several megabytes; sentence practice needs only the one chunk
 * that holds the blank's word, plus at most two neighbours.
 */
export interface CourseLocator {
  version: string;
  /** The chunk (sub-unit id) holding the card's first lesson in index order. */
  chunkOf(nid: string, meaning?:string, fingerprint?:string): string | undefined;
  /** Other chunks nearest to `chunk` in unit order, nearest first. A chunk
   *  outside the path (bonus, supplemental) is nearest to the first units. */
  nearChunks(chunk: string, count: number): string[];
}

/** Marks a card whose lesson names no chunk in `CourseChunkMap.cardChunk`. */
export const NO_CHUNK = 0xffff;

/**
 * The persisted form: chunk ids with the path's first (in unit order, then
 * the rest), and for each card in `indexCardIds` order the position of its
 * chunk in that list.
 */
export interface CourseChunkMap {
  chunks: string[];
  /** How many of `chunks`, from the front, are path units. */
  pathChunks: number;
  cardChunk: Uint16Array;
}

function allLessons(index: Pick<ContentIndex, "lessons" | "bonus" | "supplemental">): LessonMeta[] {
  return [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])];
}

/** Chunk ids in unit order: path units first, then chunks outside the path. */
function orderedChunks(index: Pick<ContentIndex, "lessons" | "bonus" | "supplemental">): { chunks: string[]; pathChunks: number } {
  const unitOf = new Map<string, number>();
  for (const lesson of index.lessons) {
    if (typeof lesson.subunit !== "string") continue;
    const unit = Number.isFinite(lesson.unit) ? lesson.unit : Infinity;
    unitOf.set(lesson.subunit, Math.min(unitOf.get(lesson.subunit) ?? Infinity, unit));
  }
  const path = [...unitOf.keys()].sort((a, b) =>
    (unitOf.get(a)! - unitOf.get(b)!) || (a < b ? -1 : a > b ? 1 : 0));
  const rest: string[] = [];
  for (const lesson of allLessons(index)) {
    if (typeof lesson.subunit === "string" && !unitOf.has(lesson.subunit) && !rest.includes(lesson.subunit)) {
      rest.push(lesson.subunit);
    }
  }
  return { chunks: [...path, ...rest], pathChunks: path.length };
}

/**
 * The chunk map for an index, aligned with `indexCardIds(index)`: the same
 * walk (path lessons, bonus, supplemental; first placement wins).
 */
export function courseChunkMap(index: Pick<ContentIndex, "lessons" | "bonus" | "supplemental">): CourseChunkMap {
  const { chunks, pathChunks } = orderedChunks(index);
  const position = new Map(chunks.map((chunk, i) => [chunk, i]));
  const targets = ownerLocations(index);
  const seen = new Set<string>();
  const cardChunk: number[] = [];
  for (const lesson of allLessons(index)) {
    for (const [nid] of lesson.m) {
      if (seen.has(nid)) continue;
      seen.add(nid);
      const owners=targets.get(nid);
      const chunk = owners ? (owners.length===1 ? owners[0].chunk : undefined) : lesson.subunit;
      cardChunk.push(chunk ? position.get(chunk) ?? NO_CHUNK : NO_CHUNK);
    }
  }
  return { chunks, pathChunks, cardChunk: Uint16Array.from(cardChunk) };
}

function nearest(chunks: readonly string[], pathChunks: number, chunk: string, count: number): string[] {
  const at = chunks.indexOf(chunk);
  if (at < 0 || count <= 0) return [];
  if (at >= pathChunks) return chunks.slice(0, Math.min(count, pathChunks));
  const out: string[] = [];
  // Alternate outward, the earlier unit first on a tie (as buildScopedMcPool).
  for (let distance = 1; out.length < count && (at - distance >= 0 || at + distance < pathChunks); distance++) {
    if (at - distance >= 0) out.push(chunks[at - distance]);
    if (out.length < count && at + distance < pathChunks) out.push(chunks[at + distance]);
  }
  return out;
}

type Owner = {chunk:string;lesson:string;meaning:string;fingerprint:string};
function ownerLocations(index:Pick<ContentIndex,"lessons">) {
  const targets=new Map<string,Owner[]>();
  const lessons=new Map(index.lessons.map(row=>[row.id,row]));
  for (const row of index.lessons) row.teaching?.forEach((t,i)=>{
    const nid=row.m[i][0];
    const owner=t.review_of ? lessons.get(t.review_of[0])! : row;
    const list=targets.get(nid) ?? [];
    if (!list.some(o=>o.meaning===t.meaning)) list.push({chunk:owner.subunit,lesson:owner.id,meaning:t.meaning,fingerprint:t.fingerprint});
    targets.set(nid,list);
  });
  return targets;
}
function exactOwner(owners:Owner[],meaning?:string,fingerprint?:string) {
  if (meaning===undefined && fingerprint===undefined && owners.length===1) return owners[0].chunk;
  return owners.find(o=>o.meaning===meaning && o.fingerprint===fingerprint)?.chunk;
}

export function locatorFromIndex(index: ContentIndex): CourseLocator {
  const { chunks, pathChunks } = orderedChunks(index);
  const targets=ownerLocations(index);
  // First placement wins, as in courseChunkMap, even when it names no chunk.
  let chunkByNid: Map<string, string | undefined> | undefined;
  return {
    version: index.version,
    chunkOf(nid,meaning,fingerprint) {
      const owners=targets.get(nid);
      if(owners) return exactOwner(owners,meaning,fingerprint);
      if (!chunkByNid) {
        chunkByNid = new Map();
        for (const lesson of allLessons(index)) {
          for (const [card] of lesson.m) {
            if (!chunkByNid.has(card)) chunkByNid.set(card, typeof lesson.subunit === "string" ? lesson.subunit : undefined);
          }
        }
      }
      return chunkByNid.get(nid);
    },
    nearChunks: (chunk, count) => nearest(chunks, pathChunks, chunk, count),
  };
}

export function locatorFromMap(version: string, cardIds: readonly string[], map: CourseChunkMap): CourseLocator | undefined {
  if (map.cardChunk.length !== cardIds.length || map.pathChunks > map.chunks.length) return undefined;
  if (map.cardChunk.some((chunk) => chunk !== NO_CHUNK && chunk >= map.chunks.length)) return undefined;
  let positionByNid: Map<string, number> | undefined;
  return {
    version,
    chunkOf(nid) {
      if (!positionByNid) positionByNid = new Map(cardIds.map((card, i) => [card, i]));
      const i = positionByNid.get(nid);
      const chunk = i === undefined ? NO_CHUNK : map.cardChunk[i];
      return chunk === NO_CHUNK ? undefined : map.chunks[chunk];
    },
    nearChunks: (chunk, count) => nearest(map.chunks, map.pathChunks, chunk, count),
  };
}

/** The manifest's `locator.<version>.json` maps every card to its chunk so a device
 *  that has never loaded this course version finds the blank's chunk without
 *  the multi-megabyte index. */
export interface CourseLocatorDoc {
  schema?: number;
  senses?:unknown;
  kind?: string;
  version?: string;
  encoding?: string;
  alphabet?: string;
  chunks?: unknown;
  path_chunks?: number;
  count?: number;
  cards?: string;
  chunk?: string;
}

export const COURSE_LOCATOR_ENCODING = "cards-delta-b36+chunk-fixed2-b64-v1";
/** The fixed2 value for a card whose first lesson names no chunk. */
const PUBLISHED_NO_CHUNK = 4095;

/**
 * The locator a published doc describes: `cards` lists the course's card ids
 * ascending, as base-36 deltas; `chunk` gives each card two base-64 digits,
 * its position in `chunks` (ordered as `courseChunkMap` orders them). Undefined
 * when anything does not line up, so the caller falls back to the index.
 */
function decodePublished(doc: CourseLocatorDoc, version: string, index?:ContentIndex): { cardIds: string[]; map: CourseChunkMap } | undefined {
  if ((doc?.schema !== 1 && doc?.schema!==2) || doc.kind !== "course-locator" || doc.version !== version || doc.encoding !== COURSE_LOCATOR_ENCODING) return undefined;
  const { alphabet, chunks, cards, chunk } = doc;
  const pathChunks = doc.path_chunks as number, count = doc.count as number;
  if (typeof alphabet !== "string" || alphabet.length !== 64 || new Set(alphabet).size !== 64) return undefined;
  if (!Array.isArray(chunks) || chunks.length === 0 || chunks.length >= PUBLISHED_NO_CHUNK ||
      !chunks.every((id) => typeof id === "string" && id.length > 0) || new Set(chunks).size !== chunks.length) return undefined;
  if (!Number.isInteger(pathChunks) || pathChunks < 0 || pathChunks > chunks.length) return undefined;
  if (!Number.isInteger(count) || count < 0 || typeof cards !== "string" || typeof chunk !== "string" || chunk.length !== count * 2) return undefined;
  const cardIds: string[] = [];
  let card = 0;
  for (const delta of count === 0 ? [] : cards.split(",")) {
    if (!/^[0-9a-z]+$/.test(delta)) return undefined;
    const step = parseInt(delta, 36);
    // Strictly ascending: every delta after the first is positive.
    if (cardIds.length > 0 && step <= 0) return undefined;
    card += step;
    if (!Number.isSafeInteger(card)) return undefined;
    cardIds.push(String(card));
  }
  if (cardIds.length !== count) return undefined;
  const digit = new Map(Array.from(alphabet, (ch, i) => [ch, i]));
  const cardChunk = new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    const high = digit.get(chunk[2 * i]), low = digit.get(chunk[2 * i + 1]);
    if (high === undefined || low === undefined) return undefined;
    const value = high * 64 + low;
    if (value === PUBLISHED_NO_CHUNK) cardChunk[i] = NO_CHUNK;
    else if (value < chunks.length) cardChunk[i] = value;
    else return undefined;
  }
  if (doc.schema===2) {
    if (!index || index.version!==version || !index.library_tree || !Array.isArray(doc.senses)) return;
    const expected=courseChunkMap(index);
    if(expected.pathChunks!==pathChunks || JSON.stringify(chunks)!==JSON.stringify(expected.chunks))return;
    const known=new Map<string,number>();
    for(const row of allLessons(index)) for(const [nid] of row.m) if(!known.has(nid)) known.set(nid,expected.cardChunk[known.size]);
    if(known.size!==count || cardIds.some((nid,i)=>known.get(nid)!==cardChunk[i])) return;
    const targets=ownerLocations(index);
    const order=new Map(chunks.map((name,i)=>[name,i]));
    const senseRows=cardIds.flatMap(nid=>{
      const owners=targets.get(nid)??[];
      return owners.length<2 ? [] : owners.sort((a,b)=>a.meaning<b.meaning?-1:1)
        .map(o=>[nid,o.meaning,o.fingerprint,o.lesson,order.get(o.chunk)]);
    });
    if (JSON.stringify(doc.senses)!==JSON.stringify(senseRows)) return;
  } else if (index?.profile_sha256 || Object.hasOwn(doc,"senses")) return;
  return { cardIds, map: { chunks, pathChunks, cardChunk } };
}

export function locatorFromPublished(doc: CourseLocatorDoc, version: string,index?:ContentIndex): CourseLocator | undefined {
  const decoded = decodePublished(doc, version,index);
  if (decoded && doc.schema===2 && index) return locatorFromIndex(index);
  return decoded && locatorFromMap(version, decoded.cardIds, decoded.map);
}

/** Course membership includes cards whose lessons have no chunk. */
export function cardIdsFromPublished(doc: CourseLocatorDoc, version: string): ReadonlySet<string> | undefined {
  const decoded = decodePublished(doc, version);
  return decoded && new Set(decoded.cardIds);
}
