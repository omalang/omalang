import { openDB, type IDBPDatabase } from 'idb';
import { locatorFromMap, type CourseChunkMap, type CourseLocator } from './courseLocator';

interface CourseMembership {
  version: string;
  cardIds: string[];
  /** First-taught cards per path lesson (clozeBootstrapRank). Absent on
   *  entries written before the cloze bootstrap index. */
  rankPrefix?: string[][];
  /** Each card's lesson chunk, aligned with `cardIds` (courseLocator). Lets
   *  sentence practice load one chunk for its answer choices instead of the
   *  course index. Absent on entries written before 2026-09-27. */
  chunkMap?: CourseChunkMap;
}

// Disposable public content metadata, keyed by language, never learner data.
function openMembershipDb(): Promise<IDBPDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false;
    openDB('polku-course-membership-v1', 1, {
      upgrade(db) { db.createObjectStore('courses'); },
      blocked() { blocked = true; reject(new Error('Course membership storage blocked')); },
    }).then(db => {
      if (blocked) db.close();
      else resolve(db);
    }, reject);
  });
}

/** Overwrite the previous version for this language; failures are optional-cache misses.
 *  `chunkMap` must be aligned with `cardIds` iteration order. */
export async function persistCourseCardIds(language: string, version: string, cardIds: ReadonlySet<string>, rankPrefix?: string[][], chunkMap?: CourseChunkMap): Promise<void> {
  let db: IDBPDatabase | undefined;
  try {
    db = await openMembershipDb();
    await db.put('courses', { version, cardIds: [...cardIds], ...(rankPrefix ? { rankPrefix } : {}), ...(chunkMap ? { chunkMap } : {}) } satisfies CourseMembership, language);
  } catch { /* Private mode, quota, or blocked IDB: preserve existing behavior. */ }
  finally { db?.close(); }
}

/** Only a manifest-confirmed version can restrict cold-start membership. */
export async function persistedCourseCardIds(language: string, version: string | undefined): Promise<Set<string> | undefined> {
  if (version === undefined) return undefined;
  let db: IDBPDatabase | undefined;
  try {
    db = await openMembershipDb();
    const value: CourseMembership | undefined = await db.get('courses', language);
    if (value?.version === version && Array.isArray(value.cardIds) && value.cardIds.every(id => typeof id === 'string')) {
      return new Set(value.cardIds);
    }
  } catch { /* An unavailable local cache must not prevent practice. */ }
  finally { db?.close(); }
  return undefined;
}

/** The persisted path rank prefix for exactly this course version, if any. */
export async function persistedRankPrefix(language: string, version: string | undefined): Promise<string[][] | undefined> {
  if (version === undefined) return undefined;
  let db: IDBPDatabase | undefined;
  try {
    db = await openMembershipDb();
    const value: CourseMembership | undefined = await db.get('courses', language);
    if (value?.version === version && Array.isArray(value.rankPrefix) &&
        value.rankPrefix.every(cards => Array.isArray(cards) && cards.every(id => typeof id === 'string'))) {
      return value.rankPrefix;
    }
  } catch { /* An unavailable local cache only costs the index fast path. */ }
  finally { db?.close(); }
  return undefined;
}

/** Where each card's lesson chunk lives, for exactly this course version. */
export async function persistedCourseLocator(language: string, version: string | undefined): Promise<CourseLocator | undefined> {
  let db: IDBPDatabase | undefined;
  try {
    db = await openMembershipDb();
    const value: CourseMembership | undefined = await db.get('courses', language);
    const map = value?.chunkMap;
    if (!value || (version !== undefined && value.version !== version) || !map || !Array.isArray(value.cardIds) ||
        !(map.cardChunk instanceof Uint16Array) || !Array.isArray(map.chunks) || !Number.isInteger(map.pathChunks)) return undefined;
    return locatorFromMap(value.version, value.cardIds, map);
  } catch { /* An unavailable local cache only costs the course index fallback. */ }
  finally { db?.close(); }
  return undefined;
}
