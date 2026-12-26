/**
 * Grammar session orchestration: turns shell evidence into the new event
 * types and commits concept scheduling through the reducer's contract.
 */

import { progressSince, resetEpochFor } from "@/lib/progressBoundary";
import {
  appendGrammarAttempt,
  appendGrammarConceptReviewCompleted,
  appendGrammarLessonCompletedV2,
  appendGrammarRecordCompleted,
  appendGrammarStepsCompleted,
  loadEventLog,
  type GrammarAttemptEvent,
  type GrammarConceptReviewCompletedEvent,
  type GrammarLessonCompletedV2Event,
  type GrammarRecordCompletedEvent,
} from "./events";
import { attemptKey } from "./grammarLessonProgress";
import type { GrammarRating } from "./grammarContracts";
import type { LanguageCode } from "./content";
import {
  definitionsFromCatalog,
  loadControlledStudyCatalog,
  loadGrammarCatalog,
  type GrammarCatalog,
  type GrammarCatalogLesson,
  type GrammarConceptProgressSummary,
  type GrammarContinuationRecord,
} from "./grammarCatalog";
import { gateContext, type GrammarGateContext } from "./grammarGates";
import { deriveConceptProgress } from "./grammarCatalog";
import type {
  GrammarAttemptEvidence,
  GrammarBatchCompletion,
} from "../components/GrammarSessionShell";
import { batchReviewEventParams, replayGrammar } from "./grammarScheduler";
import type { GrammarExerciseInstance } from "./grammarExercises";
import { pickNext, pickSeed, recordOf, type PickCandidate, type PickRecord } from "./practicePicker";

export interface GrammarProgress {
  catalog: GrammarCatalog;
  progress: GrammarConceptProgressSummary[];
  lessonCompletions: GrammarLessonCompletedV2Event[];
  reviewCompletions: GrammarConceptReviewCompletedEvent[];
  /** Latest attempt time per exercise instance id. */
  lastAttemptMsByInstance?: Readonly<Record<string, number>>;
  /** Latest attempt time per concept id. */
  lastPractisedMsByConcept?: Readonly<Record<string, number>>;
  /** Continuation record completions: evidence only, never coverage. */
  recordCompletions?: GrammarRecordCompletedEvent[];
  /** Local gate evidence, derived once per load. */
  gates?: GrammarGateContext;
}

/** Gate evidence for a progress object; derived if the loader did not attach it. */
export function progressGates(progress: GrammarProgress): GrammarGateContext {
  return (
    progress.gates ??
    gateContext({
      progress: progress.progress,
      lessonCompletions: progress.lessonCompletions,
      recordCompletions: progress.recordCompletions,
    })
  );
}

/** Latest attempt times per exercise instance and per concept. */
export function attemptRecency(
  attempts: readonly Pick<GrammarAttemptEvent, "ts" | "exercise_instance_id" | "concept_ids">[]
): { byInstance: Record<string, number>; byConcept: Record<string, number> } {
  const byInstance: Record<string, number> = {};
  const byConcept: Record<string, number> = {};
  for (const attempt of attempts) {
    const ms = Date.parse(attempt.ts);
    if (!Number.isFinite(ms)) continue;
    if (!(byInstance[attempt.exercise_instance_id] >= ms)) byInstance[attempt.exercise_instance_id] = ms;
    for (const conceptId of attempt.concept_ids) {
      if (!(byConcept[conceptId] >= ms)) byConcept[conceptId] = ms;
    }
  }
  return { byInstance, byConcept };
}

export async function loadGrammarProgress(language: LanguageCode, studyController?: ServiceWorker): Promise<GrammarProgress | null> {
  const catalog = studyController
    ? await loadControlledStudyCatalog(language, studyController)
    : await loadGrammarCatalog(language);
  if (!catalog) return null;
  const snapshot = await loadEventLog();
  const epoch = resetEpochFor(snapshot.progressResets, language);
  const lessonCompletions = progressSince(snapshot.grammarLessonCompletions, epoch).filter(
    (event) => event.lang === language
  ) as GrammarLessonCompletedV2Event[];
  const reviewCompletions = progressSince(snapshot.grammarReviews, epoch).filter(
    (event) => event.lang === language
  ) as GrammarConceptReviewCompletedEvent[];
  const progress = deriveConceptProgress(catalog, [...lessonCompletions, ...reviewCompletions]);
  const recency = attemptRecency(progressSince(snapshot.grammarAttempts, epoch).filter((event) => event.lang === language));
  const recordCompletions = progressSince(snapshot.grammarRecordCompletions, epoch).filter((event) => event.lang === language);
  return {
    catalog,
    progress,
    lessonCompletions,
    reviewCompletions,
    lastAttemptMsByInstance: recency.byInstance,
    lastPractisedMsByConcept: recency.byConcept,
    recordCompletions,
    gates: gateContext({ progress, lessonCompletions, recordCompletions }),
  };
}

export function lessonById(catalog: GrammarCatalog, lessonId: string): GrammarCatalogLesson | undefined {
  return catalog.lessons.find((lesson) => lesson.lessonId === lessonId);
}

/**
 * For each concept, show untried items first in catalogue
 * (authored) order, then the least recently attempted, so repeated practice
 * rotates through the pool instead of serving the same first six by id.
 * An attempt on an item's non-typed variant counts for the item.
 */
export function conceptExerciseInstances(
  catalog: GrammarCatalog,
  conceptId: string,
  limit = 6,
  lastAttemptMsByInstance: Readonly<Record<string, number>> = {},
  /** Drop exercises whose step/record gates are not met (before the limit). */
  eligible: (instance: GrammarExerciseInstance) => boolean = () => true
): GrammarExerciseInstance[] {
  const lastAttempt = (instance: GrammarExerciseInstance): number =>
    Math.max(
      lastAttemptMsByInstance[instance.exerciseInstanceId] ?? -Infinity,
      instance.variants?.nonTypedId
        ? lastAttemptMsByInstance[instance.variants.nonTypedId] ?? -Infinity
        : -Infinity
    );
  return Object.values(catalog.exerciseInstances)
    .filter((instance) => instance.tested.some((tested) => tested.conceptId === conceptId))
    // Non-typed alternates are served only through their typed item's variant.
    .filter((instance) => !instance.variants || instance.variants.typedId === instance.exerciseInstanceId)
    .filter(eligible)
    .map((instance, catalogOrder) => ({ instance, catalogOrder, last: lastAttempt(instance) }))
    .sort((a, b) => a.last - b.last || a.catalogOrder - b.catalogOrder)
    .slice(0, limit)
    .map(({ instance }) => instance);
}

/** Weight of a never-tried exercise; a tried one weighs 1. */
const UNTRIED_WEIGHT = 2;

interface BatchCandidate extends PickCandidate {
  instance: GrammarExerciseInstance;
}

function triedBefore(
  instance: GrammarExerciseInstance,
  lastAttemptMsByInstance: Readonly<Record<string, number>>
): boolean {
  const ids = [instance.exerciseInstanceId, instance.variants?.nonTypedId];
  return ids.some((id) => !!id && lastAttemptMsByInstance[id] !== undefined);
}

/**
 * One concept practice or review batch. The gates and the typed-variant
 * rule stay in conceptExerciseInstances; the shared picker only orders and
 * picks: one bucket per facet with equal shares, no word cooldown (the concept
 * is the point of the drill), never the same exercise twice in a batch.
 * Past attempts weight never-tried items up; they are not picker history, so
 * the cooldown cannot override facet cover. Facet rule: each draw sees
 * only the facets with the fewest picks so far among those with items left.
 */
export function conceptPracticeBatch(
  catalog: GrammarCatalog,
  conceptId: string,
  seed: string,
  lastAttemptMsByInstance: Readonly<Record<string, number>> = {},
  eligible: (instance: GrammarExerciseInstance) => boolean = () => true,
  size = 6
): GrammarExerciseInstance[] {
  let remaining: BatchCandidate[] = conceptExerciseInstances(
    catalog, conceptId, Number.POSITIVE_INFINITY, lastAttemptMsByInstance, eligible
  ).map((instance) => ({
    instance,
    id: instance.exerciseInstanceId,
    wordKey: conceptId,
    formKey: instance.exerciseInstanceId,
    sentenceKey: instance.sentenceId ?? instance.exerciseInstanceId,
    bucketKey: instance.tested.find((tested) => tested.conceptId === conceptId)!.facetId,
    weight: triedBefore(instance, lastAttemptMsByInstance) ? 1 : UNTRIED_WEIGHT,
  }));
  const sessionId = `batch:${conceptId}`;
  const history: PickRecord[] = [];
  const batch: GrammarExerciseInstance[] = [];
  const picksByFacet = new Map<string, number>();
  const picksOf = (candidate: BatchCandidate) => picksByFacet.get(candidate.bucketKey) ?? 0;
  while (batch.length < size && remaining.length > 0) {
    // Facet rule (constraint 8): only the least-picked facets that still have items.
    const fewest = Math.min(...remaining.map(picksOf));
    const allowed = remaining.filter((candidate) => picksOf(candidate) === fewest);
    const result = pickNext({
      candidates: allowed,
      history,
      sessionId,
      now: 0, // no item is due inside a concept batch
      seed: pickSeed(seed, 0, batch.length),
      wordCooldown: false,
    });
    if (!result) break;
    const picked = result.item;
    batch.push(picked.instance);
    history.unshift(recordOf(picked, sessionId));
    picksByFacet.set(picked.bucketKey, picksOf(picked) + 1);
    remaining = remaining.filter((candidate) => candidate.id !== picked.id);
  }
  return batch;
}

export async function recordAttemptEvidence(
  language: LanguageCode,
  sessionId: string,
  evidence: GrammarAttemptEvidence
): Promise<GrammarAttemptEvent> {
  return appendGrammarAttempt({
    sessionId,
    presentationId: `${sessionId}:${attemptKey(evidence)}`,
    exerciseInstanceId: evidence.exerciseInstanceId,
    sentenceId: evidence.sentenceId,
    sentenceRevisionId: evidence.sentenceRevisionId,
    conceptIds: evidence.conceptIds,
    facetIds: evidence.facetIds,
    answerMode: evidence.production ? "constrained_transformation" : "typed",
    outcome: evidence.outcome,
    firstAttempt: evidence.firstAttempt,
    assisted: evidence.assisted,
    explanationOpened: evidence.explanationOpened,
    retryCount: evidence.retryCount,
    responseMs: evidence.responseMs,
    lang: language,
  });
}

export async function completeLesson(
  progress: GrammarProgress,
  lesson: GrammarCatalogLesson,
  sessionId: string,
  language: LanguageCode,
  coveredFacets: string[],
  marks: { testedOut?: boolean } = {}
): Promise<GrammarLessonCompletedV2Event> {
  const state = replayGrammar(
    [...progress.lessonCompletions, ...progress.reviewCompletions],
    definitionsFromCatalog(progress.catalog)
  ).states.get(lesson.conceptId);
  await appendGrammarStepsCompleted(lesson.steps.map((step) => ({
    sessionId,
    lessonId: lesson.lessonId,
    lessonRevision: progress.catalog.release,
    conceptId: lesson.conceptId,
    stepId: step.stepId,
    stepIndex: lesson.steps.indexOf(step),
    facetIds: [step.facetId],
    exampleSentenceIds: step.exerciseInstanceIds
      .map((id) => progress.catalog.exerciseInstances[id]?.sentenceId)
      .filter((value): value is string => typeof value === "string"),
    lang: language,
  })));
  return appendGrammarLessonCompletedV2({
    sessionId,
    lessonId: lesson.lessonId,
    lessonRevision: progress.catalog.release,
    primaryConceptId: lesson.conceptId,
    coveredFacets: [...new Set(coveredFacets)],
    coverageTransitionId: `gcv_${lesson.lessonId}_${sessionId}`,
    baseConceptStateRevision: state?.conceptStateRevision ?? 0,
    lang: language,
    testedOut: marks.testedOut === true,
  });
}

/**
 * Finish a continuation record. Writes only the record completion
 * event with the assessed facets tested by every attempt, regardless of
 * outcome: no step or lesson completion, so the record cannot teach a facet
 * or count toward coverage. Empty evidence is never expanded to all assessed
 * facets; the event writer retains its validation of empty completions.
 */
export async function completeRecord(
  record: GrammarContinuationRecord,
  sessionId: string,
  language: LanguageCode,
  evidence: readonly GrammarAttemptEvidence[]
): Promise<GrammarRecordCompletedEvent> {
  const facets = [...new Set(evidence.flatMap((entry) => entry.facetIds))]
    .filter((facet) => record.assessedFacets.includes(facet));
  return appendGrammarRecordCompleted({
    sessionId,
    recordId: record.recordId,
    curriculumId: record.curriculumId,
    exercisedFacets: facets,
    exerciseInstanceIds: evidence.map((entry) => entry.exerciseInstanceId),
    lang: language,
  });
}

/** A completion the scheduler can rate, with both ratings available. */
type SchedulableCompletion = GrammarBatchCompletion & { derived: GrammarRating; applied: GrammarRating };
function isSchedulable(completion: GrammarBatchCompletion): completion is SchedulableCompletion {
  return completion.schedulable && completion.derived !== null && completion.applied !== null;
}

async function commitSchedulableReview(
  progress: GrammarProgress,
  completion: SchedulableCompletion,
  sessionId: string,
  language: LanguageCode,
  attempts: readonly GrammarAttemptEvent[],
  writeReview: typeof appendGrammarConceptReviewCompleted = appendGrammarConceptReviewCompleted
): Promise<GrammarConceptReviewCompletedEvent> {
  const state = replayGrammar(
    [...progress.lessonCompletions, ...progress.reviewCompletions],
    definitionsFromCatalog(progress.catalog)
  ).states.get(completion.conceptId);
  const plan = batchReviewEventParams({
    conceptId: completion.conceptId,
    language,
    batchId: completion.batchId,
    sessionId,
    derivedRating: completion.derived,
    learnerRating: completion.learner,
    attempts,
    facetsCovered: completion.facetsCovered,
    productionMet: completion.productionMet,
    baseConceptStateRevision: state?.conceptStateRevision ?? 0,
    completedAt: new Date().toISOString(),
    correctFirstAttemptCount: completion.evidence.filter((item) => item.firstAttempt && item.outcome === "correct").length,
    assistedCount: completion.evidence.filter((item) => item.assisted).length,
    itemCount: completion.evidence.length,
  });
  return writeReview(plan.params);
}

export async function completeSchedulableBatch(
  progress: GrammarProgress,
  completion: GrammarBatchCompletion,
  sessionId: string,
  language: LanguageCode
): Promise<GrammarConceptReviewCompletedEvent | null> {
  if (!isSchedulable(completion)) return null;
  const attempts = await Promise.all(
    completion.evidence.map((evidence) => recordAttemptEvidence(language, sessionId, evidence))
  );
  return commitSchedulableReview(progress, completion, sessionId, language, attempts);
}

export interface GrammarReviewWriters {
  attempt?: (language: LanguageCode, sessionId: string, evidence: GrammarAttemptEvidence) => Promise<GrammarAttemptEvent>;
  review?: typeof appendGrammarConceptReviewCompleted;
}

/** One general-review run: one shell mount, its session, its batch identity and its writers. */
export interface GeneralReviewRun {
  readonly sessionId: string;
  readonly batchId: string;
  /** The shell's onRecord. */
  record(evidence: GrammarAttemptEvidence): Promise<void>;
  /** The shell's onComplete, before the page navigates. */
  finish(completion: GrammarBatchCompletion): Promise<GrammarConceptReviewCompletedEvent | null>;
}

/** Stores each attempt (instance + retry count) once for one session; a failed write is retried by the next call. */
export function createSessionAttemptWriter(
  language: LanguageCode,
  sessionId: string,
  write: NonNullable<GrammarReviewWriters["attempt"]> = recordAttemptEvidence
): (evidence: GrammarAttemptEvidence) => Promise<GrammarAttemptEvent> {
  const stored = new Map<string, Promise<GrammarAttemptEvent>>();
  return (evidence) => {
    const key = attemptKey(evidence);
    const known = stored.get(key);
    if (known) return known;
    // Promise.resolve().then: a writer that throws synchronously still yields a rejected promise.
    const pending = Promise.resolve().then(() => write(language, sessionId, evidence));
    stored.set(key, pending);
    pending.catch(() => { if (stored.get(key) === pending) stored.delete(key); });
    return pending;
  };
}

/** One attempt run for a shell mount: a fresh session and its once-per-attempt writer. */
export function createAttemptRun(
  language: LanguageCode,
  options: { sessionId?: string; write?: GrammarReviewWriters["attempt"] } = {}
): { sessionId: string; write: (evidence: GrammarAttemptEvidence) => Promise<GrammarAttemptEvent> } {
  const sessionId = options.sessionId ?? crypto.randomUUID();
  return { sessionId, write: createSessionAttemptWriter(language, sessionId, options.write) };
}

export function createGeneralReviewRun(input: {
  progress: GrammarProgress;
  language: LanguageCode;
  conceptId: string;
  due: boolean;
  sessionId?: string;
  writers?: GrammarReviewWriters;
}): GeneralReviewRun {
  const { progress, language, due } = input;
  const { sessionId, write } = createAttemptRun(language, { sessionId: input.sessionId, write: input.writers?.attempt });
  let review: Promise<GrammarConceptReviewCompletedEvent> | null = null;
  return {
    sessionId,
    batchId: `review:${sessionId}`,
    async record(evidence) { await write(evidence); },
    async finish(c) {
      const attempts = await Promise.all(c.evidence.map(write));   // stores only what is missing
      if (!due || !isSchedulable(c)) return null;
      if (!review) {
        const pending = commitSchedulableReview(progress, c, sessionId, language, attempts, input.writers?.review);
        review = pending;
        pending.catch(() => { if (review === pending) review = null; });
      }
      return review;
    },
  };
}
