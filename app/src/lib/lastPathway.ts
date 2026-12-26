import { SUPPORTED_LANGUAGES, type ContentIndex, type LanguageCode } from "./content";
import { FOUNDATIONS_PATHWAY } from "./courseGating";
import { CURATED_FULL } from "./curatedLessons";
import { getStoredLearningMode, opensEverything } from "./learningChoices";
import { accountOwnedStorageKey } from "./localNamespace";

/**
 * The pathway of the last lesson the learner opened to learn, one note per
 * account and language. The progress log doesn't record which lesson a card
 * was learned in, so this device keeps it.
 */
const lastPathwayKey = (language: string) => `polku-last-pathway:${language}`;

/** The guest's key for each language. */
export function lastPathwayKeys(): string[] {
  return SUPPORTED_LANGUAGES.map(lastPathwayKey);
}

/** Null when there is no usable note, or it is from before `epoch`, the last progress reset. */
export function readLastPathway(language: string, epoch: string): string | null {
  try {
    const note: unknown = JSON.parse(window.localStorage.getItem(accountOwnedStorageKey(lastPathwayKey(language))) ?? "null");
    if (!note || typeof note !== "object") return null;
    const { pathwayId, ts } = note as Record<string, unknown>;
    if (typeof pathwayId !== "string" || !pathwayId || typeof ts !== "string" || Number.isNaN(Date.parse(ts))) return null;
    return epoch && ts < epoch ? null : pathwayId;
  } catch {
    return null;
  }
}

export function writeLastPathway(language: LanguageCode, pathwayId: string): void {
  try {
    window.localStorage.setItem(
      accountOwnedStorageKey(lastPathwayKey(language)),
      JSON.stringify({ pathwayId, ts: new Date().toISOString() }),
    );
  } catch {
    // Without the note Home picks as it does on a new device.
  }
}

/** A tree-3 course with the full set of curated lessons. */
export function isFullCuratedCourse(index: ContentIndex): boolean {
  const tree = index.library_tree;
  return tree?.schema_version === 3 &&
    tree.pathways.find((pathway) => pathway.id === FOUNDATIONS_PATHWAY)?.prefix.length === CURATED_FULL;
}

/** When Learn follows the pathway used last. */
export interface LastPathwayRule {
  /** Null when there is no usable note: Home picks as before. */
  readonly lastPathway: string | null;
  /** At every place in the course, not only once the curated lessons are done. */
  readonly fromStart?: true;
  /** The course has no full curated set, so nothing changes at its end. */
  readonly shortCourse?: true;
}

/**
 * What Learn follows once the curated lessons are done, and from the start in
 * Self-directed after "Open everything". Undefined where
 * neither holds. This is the only place that decides it: the gating file has
 * the same schema_version for both tree formats.
 */
export function afterCurated(
  index: ContentIndex,
  language: string,
  epoch: string,
): LastPathwayRule | undefined {
  const full = isFullCuratedCourse(index);
  const record = getStoredLearningMode(language);
  const everything = record?.mode === "self_directed" && opensEverything(record);
  if (!full && !everything) return undefined;
  return {
    lastPathway: readLastPathway(language, epoch),
    ...(everything && { fromStart: true as const }),
    ...(!full && { shortCourse: true as const }),
  };
}
