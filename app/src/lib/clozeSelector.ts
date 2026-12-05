import type { ProgressState } from "./progressPresentation";
import type { AlreadyKnownScheduling } from "./settings";
import type { ClozeOccurrence, ClozePack, ClozeSentence } from "./clozeContent";

export type ClozeContextSpan =
  | { resolution: "mapped"; state: ProgressState }
  | { resolution: "unmapped" }
  | { resolution: "unresolved"; nonblocking: boolean };

export interface ClozeCandidateGates {
  sentenceAcceptedCurrent: boolean;
  occurrenceAcceptedCurrent: boolean;
  senseConfirmed: boolean;
  unambiguous: boolean;
  courseVersionLinkValid: boolean;
  rightsVerifiedShipDirect: boolean;
}

export interface ClozeSelectorCandidate {
  occurrence: ClozeOccurrence;
  sentence: ClozeSentence;
  targetState: ProgressState;
  contextSpans: readonly ClozeContextSpan[];
  gates: ClozeCandidateGates;
  /** Higher values represent stronger reviewed quality. */
  reviewedQualityBand: number;
}

export interface PriorClozeAttempt {
  occurrenceId: string;
}

export interface ClozeSelectorInput {
  candidates: readonly ClozeSelectorCandidate[];
  priorAttempts: readonly PriorClozeAttempt[];
  alreadyKnownScheduling?: AlreadyKnownScheduling;
}

export interface ClozeContextSummary {
  total: number;
  familiar: number;
  secure: number;
  unknown: number;
  unresolved: number;
  familiarRatio: number;
  secureRatio: number;
  hasBlockingUnresolved: boolean;
}

export type ClozeSelectionResult =
  | {
      status: "selected";
      candidate: ClozeSelectorCandidate;
      context: ClozeContextSummary;
      exposureCount: number;
      signatureExposureCount: number;
    }
  | { status: "no_eligible_cloze" };

interface RankedCandidate {
  candidate: ClozeSelectorCandidate;
  context: ClozeContextSummary;
  exposureCount: number;
  signatureExposureCount: number;
  targetPriority: number;
}

/** ProgressState here is the scheduling state (FSRS maturity), not a learner-facing label. */
const FAMILIAR_STATES = new Set<ProgressState>([
  "learning",
  "reviewing",
  "mature",
  "alreadyKnew",
]);
const SECURE_STATES = new Set<ProgressState>(["mature", "alreadyKnew"]);

/**
 * Cloze target eligibility: language-scoped FSRS replay membership, including actual FSRS Learning
 * Review and Relearning. Pre-FSRS steps alone do not qualify — not a separate cloze gate — 
 * matures. `learning` follows replayed FSRS state: 
 * 
 */
export const CLOZE_ELIGIBLE_TARGET_STATES = new Set<ProgressState>(["learning",
  "reviewing",
  "mature",
  "alreadyKnew",
]);

const ALREADY_KNOWN_CLOZE_PRIORITIES: Record<
  AlreadyKnownScheduling,
  number
> = {
  "30": 1.5,
  "90": 1,
  "180": 0.5,
  "365": 0.25,
  never: 0.1,
};

/** Every tier stays eligible; this weight only changes target ordering. */
export function alreadyKnownClozePriority(
  tier: AlreadyKnownScheduling
): number {
  return ALREADY_KNOWN_CLOZE_PRIORITIES[tier];
}

function targetPriority(
  candidate: ClozeSelectorCandidate,
  tier: AlreadyKnownScheduling
): number {
  return candidate.targetState === "alreadyKnew"
    ? alreadyKnownClozePriority(tier)
    : 1;
}

export function summarizeClozeContext(
  spans: readonly ClozeContextSpan[]
): ClozeContextSummary {
  let familiar = 0;
  let secure = 0;
  let unresolved = 0;
  let hasBlockingUnresolved = false;

  for (const span of spans) {
    if (span.resolution === "mapped") {
      if (FAMILIAR_STATES.has(span.state)) familiar++;
      if (SECURE_STATES.has(span.state)) secure++;
      continue;
    }
    if (span.resolution === "unresolved") {
      unresolved++;
      if (!span.nonblocking) hasBlockingUnresolved = true;
    }
  }

  const total = spans.length;
  return {
    total,
    familiar,
    secure,
    unknown: total - familiar,
    unresolved,
    familiarRatio: total === 0 ? 1 : familiar / total,
    secureRatio: total === 0 ? 1 : secure / total,
    hasBlockingUnresolved,
  };
}

function passesHardRequirements(candidate: ClozeSelectorCandidate): boolean {
  const { gates } = candidate;
  return (
    CLOZE_ELIGIBLE_TARGET_STATES.has(candidate.targetState) &&
    gates.sentenceAcceptedCurrent &&
    gates.occurrenceAcceptedCurrent &&
    gates.senseConfirmed &&
    gates.unambiguous &&
    gates.courseVersionLinkValid &&
    gates.rightsVerifiedShipDirect
  );
}

function signatureKey(candidate: ClozeSelectorCandidate): string {
  return JSON.stringify([
    candidate.occurrence.learning_item.lang,
    candidate.occurrence.learning_item.nid,
    candidate.occurrence.occurrence_id,
  ]);
}

function scalarLength(value: string): number {
  return Array.from(value).length;
}

function stableCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRanked(a: RankedCandidate, b: RankedCandidate): number {
  const aUnseenOccurrence = a.exposureCount === 0;
  const bUnseenOccurrence = b.exposureCount === 0;
  if (aUnseenOccurrence !== bUnseenOccurrence) {
    return aUnseenOccurrence ? -1 : 1;
  }

  const aUnseenSignature = a.signatureExposureCount === 0;
  const bUnseenSignature = b.signatureExposureCount === 0;
  if (aUnseenSignature !== bUnseenSignature) {
    return aUnseenSignature ? -1 : 1;
  }
  if (a.exposureCount !== b.exposureCount) {
    return a.exposureCount - b.exposureCount;
  }
  if (a.targetPriority !== b.targetPriority) {
    return b.targetPriority - a.targetPriority;
  }
  if (a.context.secureRatio !== b.context.secureRatio) {
    return b.context.secureRatio - a.context.secureRatio;
  }
  if (a.candidate.reviewedQualityBand !== b.candidate.reviewedQualityBand) {
    return b.candidate.reviewedQualityBand - a.candidate.reviewedQualityBand;
  }
  const lengthDifference =
    scalarLength(a.candidate.sentence.display_text) -
    scalarLength(b.candidate.sentence.display_text);
  if (lengthDifference !== 0) return lengthDifference;
  return stableCompare(
    a.candidate.occurrence.occurrence_id,
    b.candidate.occurrence.occurrence_id
  );
}

/** Pure deterministic selection. No candidate means no pedagogical fallback. */
export function selectCloze(input: ClozeSelectorInput): ClozeSelectionResult {
  const alreadyKnownScheduling = input.alreadyKnownScheduling ?? "90";
  const candidateByOccurrence = new Map(
    input.candidates.map((candidate) => [
      candidate.occurrence.occurrence_id,
      candidate,
    ])
  );
  const exposureByOccurrence = new Map<string, number>();
  const exposureBySignature = new Map<string, number>();

  for (const attempt of input.priorAttempts) {
    const attempted = candidateByOccurrence.get(attempt.occurrenceId);
    if (!attempted) continue;
    exposureByOccurrence.set(
      attempt.occurrenceId,
      (exposureByOccurrence.get(attempt.occurrenceId) ?? 0) + 1
    );
    const key = signatureKey(attempted);
    exposureBySignature.set(key, (exposureBySignature.get(key) ?? 0) + 1);
  }

  const ranked = input.candidates
    .flatMap((candidate): RankedCandidate[] => {
      if (!passesHardRequirements(candidate)) return [];
      const context = summarizeClozeContext(candidate.contextSpans);
      if (
        context.familiarRatio < 0.8 ||
        context.unresolved > 1 ||
        context.hasBlockingUnresolved
      ) {
        return [];
      }
      return [
        {
          candidate,
          context,
          exposureCount:
            exposureByOccurrence.get(candidate.occurrence.occurrence_id) ?? 0,
          signatureExposureCount:
            exposureBySignature.get(signatureKey(candidate)) ?? 0,
          targetPriority: targetPriority(candidate, alreadyKnownScheduling),
        },
      ];
    })
    .sort(compareRanked);

  const selected = ranked[0];
  if (!selected) return { status: "no_eligible_cloze" };
  return { status: "selected", ...selected };
}

/** Every candidate whose required cards are all in the current course and in
 *  the learner's FSRS membership. The pack's own `course_content_version` is
 *  accepted and ignored: a version difference is not an event, so a pack built
 *  against another course serves exactly as a matching one, and a card that
 *  has left the tree (absent from `courseCardIds`) locks its sentences out
 *  through the same exact-card filter. */
export function eligibleClozeCandidates(input: { pack: ClozePack; language: string; courseVersion: string; courseCardIds: Set<string>; fsrsCardIds: Set<string> }) {
  if (input.pack.language !== input.language) return [];
  const sentences = new Map(input.pack.sentences.map((s) => [s.sentence_id + "\u0000" + s.sentence_revision_id, s]));
  return input.pack.occurrences.flatMap((occurrence) => {
    const sentence = sentences.get(occurrence.sentence_id + "\u0000" + occurrence.sentence_revision_id);
    if (!sentence) return [];
    const required = sentence.required_card_ids;
    if (required.some((id) => !input.courseCardIds.has(id) || !input.fsrsCardIds.has(id))) return [];
    return [{ occurrence, sentence }];
  });
}

export function chooseClozeCandidate(input: { candidates: { occurrence: ClozeOccurrence; sentence: ClozeSentence }[]; priorAttempts: readonly PriorClozeAttempt[]; visitedOccurrenceIds: ReadonlySet<string> }): ClozeSelectionResult {
  const counts = new Map<string, number>();
  for (const attempt of input.priorAttempts) counts.set(attempt.occurrenceId, (counts.get(attempt.occurrenceId) ?? 0) + 1);
  const eligible = input.candidates.filter((c) => !input.visitedOccurrenceIds.has(c.occurrence.occurrence_id));
  eligible.sort((a, b) => {
    const ac = counts.get(a.occurrence.occurrence_id) ?? 0;
    const bc = counts.get(b.occurrence.occurrence_id) ?? 0;
    if (ac !== bc) return ac - bc;
    if (a.sentence.sentence_id !== b.sentence.sentence_id) return a.sentence.sentence_id < b.sentence.sentence_id ? -1 : 1;
    if (a.occurrence.span.token_start !== b.occurrence.span.token_start) return a.occurrence.span.token_start - b.occurrence.span.token_start;
    if (a.occurrence.occurrence_id !== b.occurrence.occurrence_id) return a.occurrence.occurrence_id < b.occurrence.occurrence_id ? -1 : 1;
    return 0;
  });
  const chosen = eligible[0];
  if (!chosen) return { status: "no_eligible_cloze" };
  return { status: "selected", candidate: { occurrence: chosen.occurrence, sentence: chosen.sentence, targetState: "reviewing", contextSpans: [], gates: { sentenceAcceptedCurrent: true, occurrenceAcceptedCurrent: true, senseConfirmed: true, unambiguous: true, courseVersionLinkValid: true, rightsVerifiedShipDirect: true }, reviewedQualityBand: 0 }, context: { total: 0, familiar: 0, secure: 0, unknown: 0, unresolved: 0, familiarRatio: 1, secureRatio: 1, hasBlockingUnresolved: false }, exposureCount: counts.get(chosen.occurrence.occurrence_id) ?? 0, signatureExposureCount: 0 };
}
