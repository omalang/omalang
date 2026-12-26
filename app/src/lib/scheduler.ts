import { createEmptyCard, State, type Card, type Grade } from "ts-fsrs";
import { getEventLanguage } from "./events";
import { schedulingToday } from "./clock";
import { deriveProgressLabel, deriveProgressState, type ProgressLabel, type ProgressState } from "./progressPresentation";
import { PRE_FSRS_LEARNING_STEPS, type PendingLearningStep, type PendingLearningPhase } from "./learningSteps";
import { buildScheduler, f, type ConceptState } from "./schedulerEngine";
import type { ReplayInputs } from "./schedulerReplay";
import { getMarkKnown, getReplayCache } from "./schedulerCache";

export { ALREADY_KNOWN_SEED_INTERVAL_DAYS, stepConcept, type ConceptState, type FlashcardConceptState } from "./schedulerEngine";
export {
  isClozeReviewEvent, isLegacyNotionKey, isReplayableEvent, replayScheduler, type ReplayCache, type ReplayInputs,
} from "./schedulerReplay";
export {
  applyLocalReview, getDerivationRevision, invalidate, progressEpoch, progressEpochFrom,
  REPLAYED_EPOCH_STORAGE_KEY, replayedProgressEpoch, replayedProgressResets, retiredLegacyKeys, retiredLegacyKeysSettled,
  subscribeDerivationRevision,
} from "./schedulerCache";
export { filterReported, filterReportedLite, filterTriplesByReportedHashes, sentenceReportedHashes } from "./schedulerReports";

/** Compatibility name for the per-card scheduling state (FSRS maturity), not a learner-facing label. */
export type CardState = ProgressState;

/** One bulk scheduler-derived row consumed by the course-state aggregator. */
export interface SchedulerCardSnapshot {
  progressState: CardState;
  due: boolean;
  /** Epoch milliseconds for the current FSRS due date, or null when unscheduled. */
  dueAt: number | null;
  /** FSRS review outcomes; pre-FSRS learning evidence is counted separately. */
  reviewsCompleted: number;
  /** Current FSRS interval in days, 0 when unscheduled. The KNOWLEDGE_LADDER
   *  rungs are defined in these units, so anything presenting that ladder --
   *  the reader's word colouring among them -- needs the number itself and not
   *  only the coarser progressState derived from it. */
  scheduledDays: number;
  /** Four-way learner-facing progress label from B2 deriveProgressLabel. */
  label: ProgressLabel;
  /** At least one successful FSRS review on a real event since the seed. */
  realReview: boolean;
  /** Currently holds a recall pass made in real Review state. */
  proven: boolean;
  /** Has ever earned proven since the effective seed. */
  everQualified: boolean;
  /** The nid has a pending pre-FSRS learning step. */
  learningStepActive: boolean;
  /** The nid is marked Already knew for this language (knownMarked.has(nid)). */
  markedKnown: boolean;
}

async function getStates(
  lang: string = getEventLanguage()
): Promise<Map<string, ConceptState>> {
  return (await getReplayCache(lang)).states;
}

export async function fsrsCardIds(lang: string = getEventLanguage()): Promise<Set<string>> {
  const replay = await getReplayCache(lang);
  return new Set(replay.states.keys());
}

/**
 * Cards that unlock cloze sentences: a word counts
 * as soon as it has been learned in a lesson (its graduation step), not only
 * after its first FSRS review; "Already knew" words count at once as before.
 */
export async function clozeCardIds(lang: string = getEventLanguage()): Promise<Set<string>> {
  const replay = await getReplayCache(lang);
  return new Set([...replay.states.keys(), ...replay.learningSteps.keys()]);
}

/** Effective Already-knew nids after mark_known/mark_unknown replay. They count
 *  as known in stats and also receive the configured synthetic FSRS seed. */
export async function knownMarkedSet(lang?: string): Promise<Set<string>> {
  return getMarkKnown(lang);
}

/** True if this concept has no replayed review or Already-knew seed. */
export async function isNew(nid: string): Promise<boolean> {
  const replay = await getReplayCache();
  return !replay.states.has(nid) && !replay.learningSteps.has(nid);
}

/** Current replayed state for a concept, or null if never scheduled. */
export async function getState(nid: string): Promise<ConceptState | null> {
  const states = await getStates();
  return states.get(nid) ?? null;
}

/** Current replayed state for one cloze-lane item, or null if never reviewed.
 *  Reads only the cloze lane; a flashcard nid of the same shape is never
 *  consulted, and vice versa. */
export async function getClozeState(
  clozeItemKey: string,
  lang: string = getEventLanguage()
): Promise<ConceptState | null> {
  const replay = await getReplayCache(lang);
  return replay.clozeStates.get(clozeItemKey) ?? null;
}

/** Every scheduled cloze key with its due instant (ISO), sorted by key, plus
 *  the selection instant those dues are compared against. The sentence
 *  storage engine treats a key at or before `now` as due (ranking it first,
 *  earliest due first) and excludes a later one until its due time. */
export async function clozeDueSnapshot(
  lang: string = getEventLanguage()
): Promise<{ due: [string, string][]; now: string }> {
  const replay = await getReplayCache(lang);
  const due: [string, string][] = [...replay.clozeStates.entries()]
    .map(
      ([key, state]) =>
        [key, state.card.due.toISOString()] as [string, string]
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { due, now: schedulingToday().toISOString() };
}

/** Exported debug read for the cloze lane: every
 *  scheduled occurrence key with its replayed FSRS state and due instant. */
export async function clozeLaneSnapshot(
  lang: string = getEventLanguage()
): Promise<
  {
    key: string;
    due: string;
    state: number;
    scheduledDays: number;
    reviewsCompleted: number;
  }[]
> {
  const replay = await getReplayCache(lang);
  return [...replay.clozeStates.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, state]) => ({
      key,
      due: state.card.due.toISOString(),
      state: state.card.state,
      scheduledDays: state.card.scheduled_days,
      reviewsCompleted: state.reviewCount,
    }));
}

/** All nids among `candidates` whose replayed FSRS due date is <= now.
 *  Never-scheduled nids are not due; Already-knew seeds participate normally. */
export async function dueNids(
  candidates: string[],
  now: Date = schedulingToday(),
  lang: string = getEventLanguage()
): Promise<string[]> {
  const replay = await getReplayCache(lang);
  return candidates.filter((nid) => {
    const state = replay.states.get(nid);
    const learningStep = replay.learningSteps.get(nid);
    const dueAt = state?.card.due.getTime() ?? learningStep?.dueAt;
    return dueAt !== undefined && dueAt <= now.getTime();
  });
}

/** Pending evidence-only / first-FSRS phase for each requested concept. */
export async function learningStepByNid(
  candidates: readonly string[],
  lang: string = getEventLanguage()
): Promise<Map<string, PendingLearningStep>> {
  const replay = await getReplayCache(lang);
  const result = new Map<string, PendingLearningStep>();
  for (const nid of candidates) {
    const step = replay.learningSteps.get(nid);
    if (step) result.set(nid, step);
  }
  return result;
}

/** Preview the resulting card for each possible rating, without recording anything. */
export async function nextStates(
  nid: string,
  now: Date = schedulingToday()
): Promise<Record<Grade, Card>> {
  const states = await getStates();
  const existing = states.get(nid);
  const current: Card = existing ? existing.card : createEmptyCard(now);
  const record = f.repeat(current, now);
  return {
    1: record[1].card,
    2: record[2].card,
    3: record[3].card,
    4: record[4].card,
  } as Record<Grade, Card>;
}

/** Compute the next card state for a single rating, without recording anything. */
export async function nextState(
  nid: string,
  rating: Grade,
  now: Date = schedulingToday()
): Promise<Card> {
  const states = await getStates();
  const existing = states.get(nid);
  const current: Card = existing ? existing.card : createEmptyCard(now);
  return f.next(current, now, rating).card;
}

/**
 * Humanize the gap between `now` and a future `due` date for display under
 * a grade button. Use these intervals:
 * <1h -> minutes, <1d -> hours, <30d -> days, else -> months (30-day months,
 * matching FSRS's own day-granularity scheduling — good enough for a caption,
 * not meant to be calendar-exact).
 */
export function humanizeInterval(now: Date, due: Date): string {
  const ms = Math.max(0, due.getTime() - now.getTime());
  const minutes = ms / 60000;
  const hours = minutes / 60;
  const days = hours / 24;
  if (hours < 1) return `${Math.max(1, Math.round(minutes))}m`;
  if (days < 1) return `${Math.round(hours)}h`;
  if (days < 30) return `${Math.round(days)}d`;
  return `${Math.round(days / 30)} mo`;
}

/**
 * Preview the two pre-FSRS step positions from their canonical scheduler
 * ladders. This is separate from previewIntervals: step evidence is not
 * recorded into the live FSRS card, so live-card previews would be false.
 */
export function previewLearningStepIntervals(
  phase: PendingLearningPhase,
  now: Date = schedulingToday()
): Record<Grade, string> {
  const stepScheduler =
    phase === "immediate_review" ? buildScheduler(PRE_FSRS_LEARNING_STEPS) : f;
  const outcomes = stepScheduler.repeat(createEmptyCard(now), now);
  return {
    1: humanizeInterval(now, outcomes[1].card.due),
    2: humanizeInterval(now, outcomes[2].card.due),
    3: humanizeInterval(now, outcomes[3].card.due),
    4: humanizeInterval(now, outcomes[4].card.due),
  } as Record<Grade, string>;
}

/** Preview the humanized interval each grade would schedule for this card
 *  right now, without recording anything. */
export async function previewIntervals(
  nid: string,
  now: Date = schedulingToday()
): Promise<Record<Grade, string>> {
  const states = await nextStates(nid, now);
  return {
    1: humanizeInterval(now, states[1].due),
    2: humanizeInterval(now, states[2].due),
    3: humanizeInterval(now, states[3].due),
    4: humanizeInterval(now, states[4].due),
  } as Record<Grade, string>;
}

/** Whether a concept has ever been reviewed (used for completion and lesson filtering). */
export async function hasAnyReview(nid: string): Promise<boolean> {
  return !(await isNew(nid));
}

/** Bulk membership check — more efficient than calling hasAnyReview per nid.
 *  Includes both FSRS-reviewed concepts and mark_known concepts:
 *  both count as "known" for stats/lesson-filtering purposes, even though
 *  only the former has FSRS card state. */
export async function knownSet(candidates: string[], lang: string = getEventLanguage()): Promise<Set<string>> {
  const replay = await getReplayCache(lang);
  const knownMarked = await getMarkKnown(lang);
  const known = new Set<string>();
  for (const nid of candidates) {
    if (
      replay.states.has(nid) ||
      replay.learningSteps.has(nid) ||
      knownMarked.has(nid)
    ) {
      known.add(nid);
    }
  }
  return known;
}


/**
 * Per-nid four-way progress label. The Library and Home both call
 * the same pure derivation, so per-note labels sum to the aggregate.
 */
export async function stateByNid(
  candidates: string[]
): Promise<Map<string, ProgressLabel>> {
  const replay = await getReplayCache();
  const knownMarked = await getMarkKnown();
  const result = new Map<string, ProgressLabel>();
  for (const nid of candidates) {
    const concept = replay.states.get(nid);
    const learningStepActive = replay.learningSteps.has(nid);
    const markedKnown = knownMarked.has(nid);
    result.set(nid, deriveProgressLabel({
      fsrsState: concept?.card.state ?? null,
      activeLearning: learningStepActive,
      proven: concept?.proven ?? false,
      everQualified: concept?.everQualified ?? false,
      markedKnown,
      reviewCount: concept?.reviewCount ?? 0,
    }));
  }
  return result;
}

/**
 * Bulk scheduler snapshot for course aggregation. This is deliberately one
 * scheduler read: courseState owns lesson membership/counting, while this
 * module owns effective Already knew state, FSRS presentation, and due time.
 */
export async function schedulerStateByNid(
  candidates: readonly string[],
  now: Date = schedulingToday(),
  lang: string = getEventLanguage(),
  onReplay?: (inputs: ReplayInputs) => void
): Promise<Map<string, SchedulerCardSnapshot>> {
  const [replay, knownMarked] = await Promise.all([
    getReplayCache(lang),
    getMarkKnown(lang),
  ]);
  onReplay?.(replay.inputs);
  const nowMs = now.getTime();
  const result = new Map<string, SchedulerCardSnapshot>();

  for (const nid of candidates) {
    if (result.has(nid)) continue;
    const concept = replay.states.get(nid);
    const learningStep = replay.learningSteps.get(nid);
    const learningStepActive = replay.learningSteps.has(nid);
    const markedKnown = knownMarked.has(nid);
    const dueAt = concept?.card.due.getTime() ?? learningStep?.dueAt ?? null;
    result.set(nid, {
      progressState: deriveProgressState({
        markedKnown,
        fsrsState: learningStep ? State.Learning : concept?.card.state ?? null,
        scheduledDays: concept?.card.scheduled_days ?? 0,
        reviewCount: concept?.reviewCount ?? 0,
      }),
      label: deriveProgressLabel({
        fsrsState: concept?.card.state ?? null,
        activeLearning: learningStepActive,
        proven: concept?.proven ?? false,
        everQualified: concept?.everQualified ?? false,
        markedKnown,
        reviewCount: concept?.reviewCount ?? 0,
      }),
      realReview: concept?.realReview ?? false,
      proven: concept?.proven ?? false,
      everQualified: concept?.everQualified ?? false,
      learningStepActive,
      markedKnown,
      due: dueAt !== null && dueAt <= nowMs,
      dueAt,
      reviewsCompleted: Math.max(0, (concept?.reviewCount ?? 0) - 1),
      scheduledDays: concept?.card.scheduled_days ?? 0,
    });
  }

  return result;
}
