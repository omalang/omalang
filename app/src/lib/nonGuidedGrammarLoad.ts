/**
 * The Grammar page in non-guided mode lists the pack's Patterns with their
 * state (`nonGuidedPatterns`), read from the same places a lesson reads them
 * (the Guided pack, the learned cards, the grammar records of the progress
 * log). Null when the section does not apply: the Guided switch is off, the
 * language has no Guided lessons, the lesson style toggle is "separate", the
 * non-guided setting is off, or the pack or the log cannot be read. In a
 * tree-3 course either setting gives the list (`grammarOpen`), and no Pattern
 * waits for words. Nothing is stored, and nothing is written.
 */

import { progressSince, resetEpochFor } from "@/lib/progressBoundary";
import { resolveConceptAnchor } from "@/app/grammar/concepts/conceptAnchors";
import { loadIndex, type LanguageCode } from "./content";
import { svAccess, SV_TARGET } from "./sv955Gate";
import { privateGuided } from "./alphaBinding";
import { privateFiBlock } from "./guidedCheckedCard";
import { loadEventLog, type AnyEvent } from "./events";
import { loadGrammarCatalog, type GrammarCatalog } from "./grammarCatalog";
import { checkedCardCompleted, FI18_CHECK } from "./guidedCheckedCard";
import { guidedBuildEnabled } from "./guidedFlag";
import { guidedPointRecordsOf } from "./guidedGrammarAccess";
import { defaultGuidedLessonChoiceDeps, type GuidedLessonChoiceDeps } from "./guidedLessonChoice";
import { GUIDED_LANGUAGES, guidedPackForCourse } from "./guidedLessons";
import type { GuidedPointRecords } from "./guidedReference";
import { lessonPatternCardIds, nonGuidedPatterns, type NonGuidedPattern } from "./nonGuidedGrammar";
import { knownSet } from "./scheduler";

export interface PatternListDeps extends Pick<GuidedLessonChoiceDeps, "loadPack" | "contentVersion" | "separateStyle" | "nonGuided" | "grammarOpen" | "learned" | "warn"> {
  assessmentEvents?(): Promise<readonly AnyEvent[]>;
  records(language: LanguageCode): Promise<GuidedPointRecords & { fi18Checked?: boolean }>;
  /** The served grammar catalogue, null when there is none or it cannot be read. Without it every v0 reference is offered. */
  catalogue?(language: LanguageCode): Promise<GrammarCatalog | null>;
}

export const defaultPatternListDeps: PatternListDeps = {
  loadPack: defaultGuidedLessonChoiceDeps.loadPack,
  contentVersion: async (language) => (await loadIndex(language)).version,
  separateStyle: defaultGuidedLessonChoiceDeps.separateStyle,
  nonGuided: defaultGuidedLessonChoiceDeps.nonGuided,
  grammarOpen: defaultGuidedLessonChoiceDeps.grammarOpen,
  learned: (cardIds) => knownSet(cardIds),
  warn: (message) => console.warn(message),
  assessmentEvents: async () => {
    const log = await loadEventLog();
    return progressSince(log.all, resetEpochFor(log.progressResets, "sv"));
  },
  records: async (language) => {
    const log = await loadEventLog();
    const all = progressSince(log.all, resetEpochFor(log.progressResets, language));
    return { ...guidedPointRecordsOf(all, language), fi18Checked: checkedCardCompleted(all, language, FI18_CHECK) };
  },
  catalogue: (language) => loadGrammarCatalog(language),
};

export async function loadNonGuidedPatterns(language: LanguageCode, deps: PatternListDeps = defaultPatternListDeps): Promise<NonGuidedPattern[] | null> {
  if (!guidedBuildEnabled() || !GUIDED_LANGUAGES.includes(language)) return null;
  try {
    const grammarOpen = (await deps.grammarOpen?.(language)) === true;
    if (!grammarOpen && (deps.nonGuided?.(language) !== true || deps.separateStyle(language))) return null;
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
    const access = language === "sv" && pack.lessons.some(l => l.items?.some(i => i.itemId === SV_TARGET))
      ? await svAccess(pack, catalog, await deps.assessmentEvents?.()) : undefined;
    const checked = language === "fi" && privateGuided() ? !await privateFiBlock(pack) : records.fi18Checked;
    return nonGuidedPatterns(language, pack, learned, records, referenceOpens, checked, access, !grammarOpen);
  } catch {
    deps.warn("The Patterns list could not be loaded.");
    return null;
  }
}
