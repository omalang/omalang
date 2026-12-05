/**
 * What the Grammar page lists of a non-guided learner's Patterns: the pack's Patterns with their
 * state (`nonGuidedPatterns`), read from the same places a lesson reads them
 * (the Guided pack, the learned cards, the grammar records of the progress
 * log). Null when the section does not apply: the Guided switch is off, the
 * language has no Guided lessons, the lesson style toggle is "separate", the
 * non-guided setting is off, or the pack or the log cannot be read. Nothing
 * is stored, and nothing is written.
 */

import { resolveConceptAnchor } from "@/app/grammar/concepts/conceptAnchors";
import { loadIndex, type LanguageCode } from "./content";
import { loadEventLog } from "./events";
import { loadGrammarCatalog, type GrammarCatalog } from "./grammarCatalog";
import { guidedBuildEnabled } from "./guidedFlag";
import { guidedPointRecordsOf } from "./guidedGrammarAccess";
import { defaultGuidedLessonChoiceDeps, type GuidedLessonChoiceDeps } from "./guidedLessonChoice";
import { GUIDED_LANGUAGES, guidedPackForCourse } from "./guidedLessons";
import type { GuidedPointRecords } from "./guidedReference";
import { lessonPatternCardIds, nonGuidedPatterns, type NonGuidedPattern } from "./nonGuidedGrammar";
import { knownSet } from "./scheduler";
import type { GrammarProgressEvent } from "./wovenLesson";

export interface PatternListDeps extends Pick<GuidedLessonChoiceDeps, "loadPack" | "contentVersion" | "separateStyle" | "nonGuided" | "learned" | "warn"> {
  records(language: LanguageCode): Promise<GuidedPointRecords>;
  /** The served grammar catalogue, null when there is none or it cannot be read. Without it every v0 reference is offered. */
  catalogue?(language: LanguageCode): Promise<GrammarCatalog | null>;
}

export const defaultPatternListDeps: PatternListDeps = {
  loadPack: defaultGuidedLessonChoiceDeps.loadPack,
  contentVersion: async (language) => (await loadIndex(language)).version,
  separateStyle: defaultGuidedLessonChoiceDeps.separateStyle,
  nonGuided: defaultGuidedLessonChoiceDeps.nonGuided,
  learned: (cardIds) => knownSet(cardIds),
  warn: (message) => console.warn(message),
  records: async (language) => guidedPointRecordsOf((await loadEventLog()).all as readonly GrammarProgressEvent[], language),
  catalogue: (language) => loadGrammarCatalog(language),
};

export async function loadNonGuidedPatterns(language: LanguageCode, deps: PatternListDeps = defaultPatternListDeps): Promise<NonGuidedPattern[] | null> {
  if (!guidedBuildEnabled() || !GUIDED_LANGUAGES.includes(language)) return null;
  try {
    if (deps.nonGuided?.(language) !== true || deps.separateStyle(language)) return null;
    const loaded = await deps.loadPack(language);
    if (!loaded) return null;
    const pack = guidedPackForCourse(loaded, language, await deps.contentVersion(language));
    if (!pack) return null;
    const cardIds = [...new Set(pack.lessons.flatMap(lessonPatternCardIds))];
    const learned = await (deps.learned ?? ((ids: string[]) => knownSet(ids)))(cardIds);
    const records = await deps.records(language);
    // A reference the served catalogue cannot open is not offered. A catalogue that cannot be read opens none, and the list still shows.
    const catalog = deps.catalogue ? await deps.catalogue(language).catch(() => null) : undefined;
    const referenceOpens = catalog === undefined ? undefined : (conceptId: string, anchor: string) => catalog !== null && resolveConceptAnchor(catalog, conceptId, anchor) !== null;
    return nonGuidedPatterns(language, pack, learned, records, referenceOpens);
  } catch (error) {
    deps.warn(`The Patterns list is not shown: ${String(error)}`);
    return null;
  }
}
