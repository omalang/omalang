/**
 * Cloze entry resolution for the static sentence lane.
 *
 * Selection and attribution are resolved in one place so the route does not
 * depend on the Tatoeba-only adapter in the UX-owned card component. The
 * in-house lane always resolves; a missing or mismatched attribution is an
 * explicit error, never a silent success.
 */

import type { ClozeOccurrence, ClozeSentence } from "./clozeContent";
import type { LanguageCode } from "./content";
import { loadStoredSentence, type SentenceSelectingHook } from "./sentenceStorage";
import type { StorageSelection } from "./sentenceStorageTypes";
import {
  resolveClozeAttribution,
  type RenderableClozeAttribution,
} from "./clozeStaticAttribution";

export interface ActiveClozeEntry {
  status: "active";
  language: LanguageCode;
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  attribution: RenderableClozeAttribution;
  root: string;
  /** The course version this session read (undefined offline). */
  courseVersion?: string;
}

export type ClozeEntryResult =
  | ActiveClozeEntry
  | { status: "searching" }
  | { status: "exhausted"; waiting?: boolean }
  | { status: "error"; message: string };

export const CLOZE_ENTRY_ERROR = "Sentence practice couldn't load.";

export interface ClozeEntryDependencies {
  select?: (language: string, session: string, visited: string[], onSelecting?: SentenceSelectingHook, flags?: { preferNew?: boolean; dueOnly?: boolean }) => Promise<StorageSelection>;
  resolveAttribution?: typeof resolveClozeAttribution;
  /** Page work to start while the worker selects (see SentenceSelectingHook). */
  onSelecting?: SentenceSelectingHook;
  /** What the practice mode asks of this selection (sentencePractice.ts). */
  flags?: { preferNew?: boolean; dueOnly?: boolean };
}

export async function resolveClozeEntry(
  language: LanguageCode,
  session: string,
  visited: string[],
  dependencies: ClozeEntryDependencies = {}
): Promise<ClozeEntryResult> {
  const select = dependencies.select ?? loadStoredSentence;
  const resolveAttribution = dependencies.resolveAttribution ?? resolveClozeAttribution;
  try {
    const stored = await select(language, session, visited, dependencies.onSelecting, dependencies.flags);
    if (stored.status === "searching") return { status: "searching" };
    if (stored.status === "exhausted") return { status: "exhausted", ...(stored.waiting ? { waiting: true } : {}) };
    if (!stored.sentence || !stored.occurrence || !stored.attribution) {
      throw new Error("Incomplete sentence selection");
    }
    const attribution = resolveAttribution(stored.attribution, stored.sentence);
    if (!attribution) {
      throw new Error("Version-matched sentence attribution is missing");
    }
    return {
      status: "active",
      language,
      sentence: stored.sentence,
      occurrence: stored.occurrence,
      attribution,
      root: stored.root,
      courseVersion: stored.courseVersion,
    };
  } catch {
    return { status: "error", message: CLOZE_ENTRY_ERROR };
  }
}
