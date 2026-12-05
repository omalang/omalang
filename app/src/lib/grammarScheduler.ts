/**
 * Grammar concept scheduler: a separate FSRS reducer keyed by
 * account + language + grammar concept id.
 *
 * Card FSRS is untouched. Cloze scheduling is not implemented here: grammar
 * consumes the declared cloze interface only. The library's manual-history
 * path is exercised directly for "Review much later" (G29), never mocked.
 */

import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card,
  type FSRSHistory,
  type Grade,
} from "ts-fsrs";
import {
  GRAMMAR_DESIRED_RETENTION,
  GRAMMAR_MAX_INTERVAL_DAYS,
  GRAMMAR_SCHEDULER_POLICY_ID,
  GRAMMAR_SCHEDULER_VERSION,
  GRAMMAR_DAY_MS,
  REVIEW_MUCH_LATER_INTERVAL_DAYS,
  type GrammarRating,
} from "./grammarContracts";
import type {
  GrammarAttemptEvent,
  GrammarConceptReviewCompletedEvent,
  GrammarLessonCompletedV2Event,
} from "./events";

export const GRAMMAR_LEARNING_STEPS: readonly string[] = [];

let grammarFsrs: ReturnType<typeof fsrs> | undefined;

export function grammarScheduler(): ReturnType<typeof fsrs> {
  return (grammarFsrs ??= fsrs(
    generatorParameters({
      request_retention: GRAMMAR_DESIRED_RETENTION,
      enable_fuzz: false,
      enable_short_term: false,
      learning_steps: [],
      relearning_steps: [],
      maximum_interval: GRAMMAR_MAX_INTERVAL_DAYS,
    })
  ));
}

const GRADE_BY_RATING: Record<GrammarRating, Grade> = {
  Again: Rating.Again,
  Hard: Rating.Hard,
  Good: Rating.Good,
  Easy: Rating.Easy,
};

export interface GrammarConceptDefinition {
  conceptId: string;
  language: string;
  requiredLessonIds: readonly string[];
  requiredFacets: readonly string[];
  prerequisiteIds?: readonly string[];
}

export interface GrammarConceptState {
  conceptId: string;
  coveredAt: number | null;
  coverageEventId: string | null;
  coverageRevision: number;
  fsrsCard: Card | null;
  conceptStateRevision: number;
  lastTransitionId: string | null;
  history: FSRSHistory[];
  completedLessonIds: string[];
  taughtFacets: string[];
}

export interface GrammarReplay {
  states: Map<string, GrammarConceptState>;
  appliedTransitions: Set<string>;
  retainedTransitions: Set<string>;
  lastTransitionByConcept: Map<string, string>;
}

export function emptyConceptState(conceptId: string): GrammarConceptState {
  return {
    conceptId,
    coveredAt: null,
    coverageEventId: null,
    coverageRevision: 0,
    fsrsCard: null,
    conceptStateRevision: 0,
    lastTransitionId: null,
    history: [],
    completedLessonIds: [],
    taughtFacets: [],
  };
}

export function conceptDueMs(state: GrammarConceptState): number | null {
  if (state.fsrsCard) return state.fsrsCard.due.getTime();
  if (state.coveredAt === null) return null;
  return state.coveredAt + GRAMMAR_DAY_MS;
}

function coverageComplete(
  state: GrammarConceptState,
  definition: GrammarConceptDefinition
): boolean {
  const lessons = new Set(state.completedLessonIds);
  return (
    lessons.size >= definition.requiredLessonIds.length &&
    definition.requiredFacets.every((facet) => state.taughtFacets.includes(facet))
  );
}

function transitionKey(event: GrammarConceptReviewCompletedEvent): string {
  return event.transition_id;
}

function manualEntry(card: Card | null, actionAt: number, dueMs: number, seedStability?: number, seedDifficulty?: number): FSRSHistory {
  return {
    rating: Rating.Manual,
    state: State.Review,
    due: new Date(dueMs),
    review: new Date(actionAt),
    stability: card?.stability ?? seedStability,
    difficulty: card?.difficulty ?? seedDifficulty,
  };
}

export function replayGrammar(
  events: readonly (GrammarLessonCompletedV2Event | GrammarConceptReviewCompletedEvent)[],
  concepts: readonly GrammarConceptDefinition[]
): GrammarReplay {
  const scheduler = grammarScheduler();
  const states = new Map<string, GrammarConceptState>();
  const definitions = new Map(concepts.map((definition) => [definition.conceptId, definition]));
  const appliedTransitions = new Set<string>();
  const retainedTransitions = new Set<string>();
  const lastTransitionByConcept = new Map<string, string>();
  const ordered = [...events].sort((a, b) => (a.ts === b.ts ? a.id.localeCompare(b.id) : a.ts.localeCompare(b.ts)));

  const stateFor = (conceptId: string): GrammarConceptState => {
    let state = states.get(conceptId);
    if (!state) {
      state = emptyConceptState(conceptId);
      states.set(conceptId, state);
    }
    return state;
  };

  for (const event of ordered) {
    if (event.type === "grammar_lesson_completed_v2") {
      const state = stateFor(event.primary_concept_id);
      if (!state.completedLessonIds.includes(event.lesson_id)) {
        state.completedLessonIds.push(event.lesson_id);
      }
      for (const facet of event.covered_facets) {
        if (!state.taughtFacets.includes(facet)) state.taughtFacets.push(facet);
      }
      const definition = definitions.get(event.primary_concept_id);
      if (!state.coveredAt && definition && coverageComplete(state, definition)) {
        state.coveredAt = Date.parse(event.completed_at);
        state.coverageEventId = event.id;
        state.coverageRevision += 1;
        state.conceptStateRevision += 1;
        // Coverage never invents a review: fsrsCard stays null until a rating.
      }
      continue;
    }

    if (event.type !== "grammar_concept_review_completed") continue;
    const state = stateFor(event.concept_id);
    const key = transitionKey(event);
    if (appliedTransitions.has(key) || retainedTransitions.has(key)) {
      retainedTransitions.add(key);
      continue;
    }
    // Stale-base events keep their evidence but never double-advance scheduling.
    if (event.base_concept_state_revision !== state.conceptStateRevision) {
      retainedTransitions.add(key);
      continue;
    }
    const definition = definitions.get(event.concept_id);
    if (!definition) {
      retainedTransitions.add(key);
      continue;
    }
    try {
      if (event.source === "batch") {
        if (state.coveredAt === null || !event.applied_rating || !event.completed_at) {
          retainedTransitions.add(key);
          continue;
        }
        const base: Card = state.fsrsCard ?? createEmptyCard(new Date(state.coveredAt + GRAMMAR_DAY_MS));
        const reviewedAt = new Date(event.completed_at);
        const result = scheduler.next(base, reviewedAt, GRADE_BY_RATING[event.applied_rating]);
        state.fsrsCard = result.card;
        state.history.push({
          rating: GRADE_BY_RATING[event.applied_rating],
          review: reviewedAt,
        });
      } else {
        if (event.action !== "review_much_later" || event.action_at === undefined || event.target_due === undefined) {
          retainedTransitions.add(key);
          continue;
        }
        const actionAt = Date.parse(event.action_at);
        const dueMs = Date.parse(event.target_due);
        const seedCard = state.fsrsCard ?? null;
        let stability = event.initial_stability;
        let difficulty = event.initial_difficulty;
        if (stability === undefined || difficulty === undefined) {
          const seed = scheduler.repeat(createEmptyCard(new Date(actionAt)), new Date(actionAt))[Rating.Easy].card;
          stability = seed.stability;
          difficulty = seed.difficulty;
        }
        const manual = manualEntry(seedCard, actionAt, dueMs, stability, difficulty);
        const history: FSRSHistory[] = [...state.history, manual];
        const rescheduled = scheduler.reschedule(
          seedCard ?? createEmptyCard(new Date(actionAt)),
          history,
          {
            skipManual: false,
            now: new Date(actionAt),
            first_card: createEmptyCard(new Date(state.history[0]?.review instanceof Date ? (state.history[0].review as Date).getTime() : actionAt)),
          }
        );
        const final = rescheduled.collections.at(-1)?.card;
        if (!final) {
          retainedTransitions.add(key);
          continue;
        }
        state.fsrsCard = final;
        state.history.push(manual);
      }
      appliedTransitions.add(key);
      state.lastTransitionId = key;
      state.conceptStateRevision += 1;
      lastTransitionByConcept.set(state.conceptId, key);
    } catch {
      retainedTransitions.add(key);
    }
  }
  return { states, appliedTransitions, retainedTransitions, lastTransitionByConcept };
}

export interface BatchCompletionInput {
  conceptId: string;
  language: string;
  batchId: string;
  sessionId: string;
  derivedRating: GrammarRating;
  learnerRating: GrammarRating | null;
  attempts: readonly GrammarAttemptEvent[];
  facetsCovered: readonly string[];
  productionMet: boolean;
  baseConceptStateRevision: number;
  completedAt: string;
  correctFirstAttemptCount: number;
  assistedCount: number;
  itemCount: number;
}

export function batchReviewEventParams(input: BatchCompletionInput): {
  params: Omit<GrammarConceptReviewCompletedEvent, "id" | "device" | "ts" | "type" | "synced">;
  derived: GrammarRating;
  applied: GrammarRating;
  source: "derived" | "learner";
  override: boolean;
} {
  const applied = input.learnerRating ?? input.derivedRating;
  const source: "derived" | "learner" = input.learnerRating ? "learner" : "derived";
  const override = applied !== input.derivedRating;
  return {
    derived: input.derivedRating,
    applied,
    source,
    override,
    params: {
      lang: input.language,
      concept_id: input.conceptId,
      source: "batch",
      transition_id: `gtr_batch_${input.batchId}`,
      base_concept_state_revision: input.baseConceptStateRevision,
      scheduler_version: GRAMMAR_SCHEDULER_VERSION,
      policy_id: GRAMMAR_SCHEDULER_POLICY_ID,
      session_id: input.sessionId,
      batch_id: input.batchId,
      attempt_ids: input.attempts.map((attempt) => attempt.id),
      derived_rating: input.derivedRating,
      learner_rating: input.learnerRating,
      applied_rating: applied,
      rating_source: source,
      override,
      item_count: input.itemCount,
      correct_first_attempt_count: input.correctFirstAttemptCount,
      assisted_count: input.assistedCount,
      facets_covered: [...input.facetsCovered],
      production_met: input.productionMet,
      completed_at: input.completedAt,
    },
  };
}

export interface ReviewMuchLaterInput {
  conceptId: string;
  language: string;
  sessionId: string;
  actionAt: string;
  baseConceptStateRevision: number;
  currentCard: Card | null;
  history: readonly FSRSHistory[];
}

export interface ReviewMuchLaterPlan {
  params: Omit<GrammarConceptReviewCompletedEvent, "id" | "device" | "ts" | "type" | "synced">;
  card: Card;
  targetDue: string;
  intervalDays: number;
  initializationSource: "existing_card" | "easy_preview";
  initialStability: number;
  initialDifficulty: number;
}

export function planReviewMuchLater(input: ReviewMuchLaterInput): ReviewMuchLaterPlan {
  const scheduler = grammarScheduler();
  const actionMs = Date.parse(input.actionAt);
  const targetMs = actionMs + REVIEW_MUCH_LATER_INTERVAL_DAYS * GRAMMAR_DAY_MS;
  const targetDue = new Date(targetMs).toISOString();
  const preview = scheduler.repeat(createEmptyCard(new Date(actionMs)), new Date(actionMs))[Rating.Easy].card;
  const stability = input.currentCard?.stability ?? preview.stability;
  const difficulty = input.currentCard?.difficulty ?? preview.difficulty;
  const initializationSource = input.currentCard ? "existing_card" : "easy_preview";
  const manual = manualEntry(input.currentCard, actionMs, targetMs, stability, difficulty);
  const firstReview = input.history.find((entry) => entry.review instanceof Date)?.review as Date | undefined;
  const rescheduled = scheduler.reschedule(
    input.currentCard ?? createEmptyCard(new Date(actionMs)),
    [...input.history, manual],
    {
      skipManual: false,
      now: new Date(actionMs),
      first_card: createEmptyCard(firstReview ?? new Date(actionMs)),
    }
  );
  const card = rescheduled.collections.at(-1)?.card;
  if (!card) throw new Error("Manual review produced no scheduling transition");
  if (card.due.getTime() !== targetMs) {
    throw new Error("Manual review did not preserve the exact target due date");
  }
  return {
    params: {
      lang: input.language,
      concept_id: input.conceptId,
      source: "learner_action",
      transition_id: `gtr_manual_${input.conceptId}_${actionMs}`,
      base_concept_state_revision: input.baseConceptStateRevision,
      scheduler_version: GRAMMAR_SCHEDULER_VERSION,
      policy_id: GRAMMAR_SCHEDULER_POLICY_ID,
      action: "review_much_later",
      rating: "Manual",
      action_at: input.actionAt,
      interval_days: REVIEW_MUCH_LATER_INTERVAL_DAYS,
      target_due: targetDue,
      action_session_id: input.sessionId,
      initial_stability: stability,
      initial_difficulty: difficulty,
      initialization_source: initializationSource,
    },
    card,
    targetDue,
    intervalDays: REVIEW_MUCH_LATER_INTERVAL_DAYS,
    initializationSource,
    initialStability: stability,
    initialDifficulty: difficulty,
  };
}

export interface GeneralReviewCandidate {
  conceptId: string;
  covered: boolean;
  unlocked: boolean;
  dueMs: number | null;
  lastPractisedMs: number | null;
}

export interface GeneralReviewSelection {
  conceptId: string;
  due: boolean;
}

/**
 * General review: due concepts first, then least recently practised covered
 * concepts. A not-yet-due batch is practice and does not advance the schedule.
 */
export function selectGeneralReviewConcepts(
  candidates: readonly GeneralReviewCandidate[],
  count = 2,
  dueOnly = false
): GeneralReviewSelection[] {
  const eligible = candidates.filter((candidate) => candidate.covered && candidate.unlocked);
  const bounded = Math.min(4, Math.max(1, Math.trunc(count)));
  const due = eligible
    .filter((candidate) => candidate.dueMs !== null && candidate.dueMs <= Date.now())
    .sort((a, b) => (a.dueMs ?? 0) - (b.dueMs ?? 0));
  const chosen: GeneralReviewSelection[] = due
    .slice(0, bounded)
    .map((candidate) => ({ conceptId: candidate.conceptId, due: true }));
  if (dueOnly || chosen.length >= bounded) return chosen;
  const rest = eligible
    .filter((candidate) => !chosen.some((item) => item.conceptId === candidate.conceptId))
    // Ties keep the caller's (curriculum) order: never alphabetical.
    .sort((a, b) => (a.lastPractisedMs ?? 0) - (b.lastPractisedMs ?? 0));
  for (const candidate of rest) {
    if (chosen.length >= bounded) break;
    chosen.push({ conceptId: candidate.conceptId, due: false });
  }
  return chosen;
}

/** Read-only concept due snapshot keyed by account + language. */
export async function grammarDueSnapshot(
  account: string,
  language: string,
  concepts: readonly GrammarConceptDefinition[],
  events: readonly (GrammarLessonCompletedV2Event | GrammarConceptReviewCompletedEvent)[]
): Promise<{ account: string; language: string; due: Record<string, string>; states: GrammarReplay }> {
  const replay = replayGrammar(events, concepts);
  const due: Record<string, string> = {};
  for (const [conceptId, state] of replay.states) {
    const dueMs = conceptDueMs(state);
    if (dueMs !== null) due[conceptId] = new Date(dueMs).toISOString();
  }
  return { account, language, due, states: replay };
}
