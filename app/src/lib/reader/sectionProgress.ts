import { accountOwnedStorageKey } from "../localNamespace";
/**
 * Learner marks for a section, held locally.
 *
 * Keyed by realization id, so one decision about a headword applies to every
 * inflected form of it in the text — the property the whole resolution pipeline
 * exists to provide. Instance marks override a single occurrence, because
 * understanding one use of `voit` is not the same as knowing the verb.
 *
 * Persistence is deliberately best-effort. Private browsing, disabled storage
 * and a full quota all throw, and a learner marking a word must still see it
 * change colour even when the mark cannot be kept. In-memory state is the
 * source of truth for the session; storage is an optimisation on top.
 *
 * This is the local half of the two-store split. Section text and resolution
 * are shared, cacheable and identical for everyone; what a learner knows is
 * theirs, and is the only part that ever syncs.
 */

import type { KnownLevel } from "@/components/reader/SectionReader";

export interface SectionProgress {
  lemma: Map<number, KnownLevel>;
  instance: Map<number, KnownLevel>;
}

/**
 * Schema version for stored marks.
 *
 * 1: levels 0-4, where 4 meant known.
 * 2: levels 0-5, inserting ALMOST at 4 and moving KNOWN to 5.
 */
const CURRENT_VERSION = 2;

export function progressKey(sectionId: string, accountId: string): string {
  return accountOwnedStorageKey(`polku.reader.${sectionId}`, accountId);
}

export function emptyProgress(): SectionProgress {
  return { lemma: new Map(), instance: new Map() };
}

export function loadProgress(sectionId: string, accountId: string): SectionProgress {
  if (typeof window === "undefined") return emptyProgress();
  try {
    const raw = window.localStorage.getItem(progressKey(sectionId, accountId));
    if (!raw) return emptyProgress();
    const parsed = JSON.parse(raw) as {
      v?: number;
      lemma?: [number, KnownLevel][];
      instance?: [number, KnownLevel][];
    };
    // Version 1 topped out at 4 = known. Version 2 inserts ALMOST so the
    // ladder matches what a reader actually experiences -- a word can be
    // nearly there without being finished -- which pushes KNOWN to 5.
    //
    // Without this migration every word someone had already marked known
    // would silently demote to "almost" and start colouring itself again.
    // That is the kind of loss nobody reports as a bug; they just conclude the
    // app forgot.
    const migrate = (pairs: [number, KnownLevel][]): [number, KnownLevel][] =>
      parsed.v === CURRENT_VERSION ? pairs : pairs.map(([key, level]) => [key, level === 4 ? 5 : level]);
    return {
      lemma: new Map(migrate(parsed.lemma ?? [])),
      instance: new Map(migrate(parsed.instance ?? [])),
    };
  } catch {
    return emptyProgress();
  }
}

/** Returns false when the mark could not be persisted, so the UI can say so. */
export function saveProgress(sectionId: string, progress: SectionProgress, accountId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(
      progressKey(sectionId, accountId),
      JSON.stringify({
        v: CURRENT_VERSION,
        lemma: [...progress.lemma],
        instance: [...progress.instance],
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function countKnown(progress: SectionProgress): number {
  let total = 0;
  for (const level of progress.lemma.values()) if (level >= 5) total += 1;
  return total;
}
