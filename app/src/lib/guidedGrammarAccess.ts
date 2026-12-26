/**
 * In a Guided build, once a learner has met or learned a grammar
 * point in a Guided language, the reference is theirs to open, so the "More"
 * of a Guided lesson lands on the concept page instead of "Opens at
 * checkpoint 1". The rule itself is O3b's `guidedGrammarGate`; this file
 * feeds it the records and keeps every other gate as it is.
 *
 * With the Guided switch off, for Sentences and the Reader, or in a language
 * without Guided lessons, the gate is the lake's own, and nothing is read.
 */

import { progressSince, resetEpochFor } from "@/lib/progressBoundary";
import { useEffect, useState } from "react";
import type { LanguageCode } from "./content";
import { subscribeDerivationRevision } from "./scheduler";
import { loadEventLog } from "./events";
import { guidedBuildEnabled } from "./guidedFlag";
import { GUIDED_LANGUAGES } from "./guidedLessons";
import { guidedGrammarGate, NO_GUIDED_POINT_RECORDS, type GuidedPointRecords } from "./guidedReference";
import type { FeatureGate } from "./lakeAccess";
import type { LakeFeature } from "./lakeSchedule";
import { completedPieces, grammarPointsMet, type GrammarProgressEvent } from "./wovenLesson";

/** Whether the Guided rules apply to this gate at all. */
export function guidedGateApplies(feature: LakeFeature, lang: string | null): boolean {
  return feature === "feature:grammar" && lang !== null && guidedBuildEnabled() && GUIDED_LANGUAGES.includes(lang);
}

/** The gate to use: open for a learner with a met or learned point, else the lake's own, unchanged. */
export function guidedFeatureGate(feature: LakeFeature, lang: string | null, gate: FeatureGate, records: GuidedPointRecords): FeatureGate {
  if (!guidedGateApplies(feature, lang)) return gate;
  return guidedGrammarGate(gate.state, { guided: true, tailored: true, records }) === "open" ? { state: "open" } : gate;
}

/** The learner's met and learned points in this language, read once from the device's events. */
export function guidedPointRecordsOf(events: Iterable<GrammarProgressEvent>, lang: string): GuidedPointRecords {
  const all = [...events];
  return { met: grammarPointsMet(all, lang), learned: completedPieces(all, lang) };
}

/** The records for the gate; it reads nothing where the Guided rules do not apply. */
export function useGuidedPointRecords(feature: LakeFeature, lang: LanguageCode | null): GuidedPointRecords {
  const [records, setRecords] = useState<GuidedPointRecords>(NO_GUIDED_POINT_RECORDS);
  useEffect(() => {
    if (!lang || !guidedGateApplies(feature, lang)) return;
    return subscribeGuidedPoints(lang, setRecords);
  }, [feature, lang]);
  return records;
}

export function subscribeGuidedPoints(lang: LanguageCode, emit: (records: GuidedPointRecords) => void) {
  let revision = 0;
  const read = () => {
    const current = ++revision;
    void loadEventLog().then(log => {
      if (current !== revision) return;
      const events = progressSince(log.all, resetEpochFor(log.progressResets, lang));
      emit(guidedPointRecordsOf(events, lang));
    }, () => undefined);
  };
  read();
  const unsubscribe = subscribeDerivationRevision(read);
  return () => {
    revision++;
    unsubscribe();
  };
}
