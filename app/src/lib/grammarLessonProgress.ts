/**
 * Grammar lesson position and completion, saved as the learner goes.
 *
 * Where each part lives:
 * - Answers: `grammar_attempt` events in the account's event log (IndexedDB),
 *   which also syncs. Each carries the lesson session id. A shown answer is
 *   stored too, with outcome "revealed", so every item done has an attempt.
 * - Completion: `grammar_step_completed` and `grammar_lesson_completed_v2`
 *   events, written when the final item is answered. Both are idempotent per
 *   session (the lesson completion by `coverage_transition_id`, the steps by
 *   session and step id, each checked and inserted in one transaction), so a
 *   retry, a restored session or a second tab never records a lesson twice.
 * - Position: a small checkpoint in localStorage under an account-owned key,
 *   per language and lesson: the session id and how many items are done. It
 *   is written only after that position's answers are in the event log, so it
 *   never claims an answer that isn't stored; if it falls behind them (its own
 *   write failed), the stored answers win on restore. It stays on this device.
 *
 * Reloading a lesson reads the checkpoint, takes that session's answers from
 * the event log and resumes after the last item done. After the final item it
 * shows the end screen; leaving the end screen clears the checkpoint.
 */

import { progressSince } from "@/lib/progressBoundary";
import type { GrammarAttemptEvent, GrammarLessonCompletedV2Event } from "./events";
import type { GrammarAttemptEvidence } from "../components/GrammarSessionShell";

export const GRAMMAR_LESSON_CHECKPOINT_PREFIX = "polku-grammar-lesson-v1";

export interface GrammarLessonCheckpoint {
  v: 1;
  lang: string;
  lessonId: string;
  /** Catalogue release: a revised lesson starts over. */
  release: string;
  sessionId: string;
  itemCount: number;
  /** Items answered (or shown), in lesson order. */
  answered: number;
}

export type CheckpointStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function lessonCheckpointBaseKey(lang: string, lessonId: string): string {
  return `${GRAMMAR_LESSON_CHECKPOINT_PREFIX}:${lang}:${lessonId}`;
}

export function readLessonCheckpoint(storage: CheckpointStorage | null, key: string): GrammarLessonCheckpoint | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<GrammarLessonCheckpoint>;
    if (
      value?.v !== 1 ||
      typeof value.lang !== "string" ||
      typeof value.lessonId !== "string" ||
      typeof value.release !== "string" ||
      typeof value.sessionId !== "string" ||
      value.sessionId.length === 0 ||
      !Number.isInteger(value.itemCount) ||
      !Number.isInteger(value.answered)
    ) {
      return null;
    }
    return value as GrammarLessonCheckpoint;
  } catch {
    return null;
  }
}

/** Throws when storage refuses the write; the caller shows the unsaved state. */
export function writeLessonCheckpoint(storage: CheckpointStorage | null, key: string, checkpoint: GrammarLessonCheckpoint): void {
  if (!storage) throw new Error("Local storage is unavailable");
  storage.setItem(key, JSON.stringify(checkpoint));
}

export function clearLessonCheckpoint(storage: CheckpointStorage | null, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // A checkpoint that can't be removed only reopens the saved end screen.
  }
}

/** The lesson's coverage transition id: one per session, the completion's idempotency key. */
export function lessonCoverageTransitionId(lessonId: string, sessionId: string): string {
  return `gcv_${lessonId}_${sessionId}`;
}

/** The shell's evidence for an attempt already in the event log. */
export function evidenceFromAttempt(event: GrammarAttemptEvent): GrammarAttemptEvidence {
  return {
    exerciseInstanceId: event.exercise_instance_id,
    sentenceId: event.sentence_id,
    sentenceRevisionId: event.sentence_revision_id,
    conceptIds: [...event.concept_ids],
    facetIds: [...event.facet_ids],
    firstAttempt: event.first_attempt,
    assisted: event.assisted,
    explanationOpened: event.explanation_opened,
    hintUsed: Boolean(event.hint_level),
    revealed: event.outcome === "revealed",
    retryCount: event.retry_count,
    responseMs: event.response_ms,
    production: event.answer_mode === "constrained_transformation",
    outcome: event.outcome,
  };
}

/** One attempt's identity within a session. */
export function attemptKey(evidence: Pick<GrammarAttemptEvidence, "exerciseInstanceId" | "retryCount">): string {
  return `${evidence.exerciseInstanceId}#${evidence.retryCount}`;
}

export interface RestoredLesson {
  sessionId: string;
  /** Items done; the next exercise is `items[answered]`, or the end screen. */
  answered: number;
  evidence: GrammarAttemptEvidence[];
  /** The lesson completion for this session is already stored. */
  completed: boolean;
}

/**
 * The saved position for this lesson, or null to start fresh. A checkpoint for
 * another lesson, language, release or item count is ignored, as is one whose
 * answers are not in the event log.
 */
export function restoreLesson(input: {
  epoch: string;
  checkpoint: GrammarLessonCheckpoint | null;
  lang: string;
  lessonId: string;
  release: string;
  itemCount: number;
  attempts: readonly GrammarAttemptEvent[];
  lessonCompletions: readonly GrammarLessonCompletedV2Event[];
}): RestoredLesson | null {
  const { checkpoint } = input;
  if (
    !checkpoint ||
    checkpoint.lang !== input.lang ||
    checkpoint.lessonId !== input.lessonId ||
    checkpoint.release !== input.release ||
    checkpoint.itemCount !== input.itemCount ||
    checkpoint.answered < 1 ||
    checkpoint.answered > input.itemCount
  ) {
    return null;
  }
  const attempts = progressSince(input.attempts, input.epoch)
    .filter((event) => event.session_id === checkpoint.sessionId && event.lang === input.lang)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (attempts.length === 0) return null;
  const transitionId = lessonCoverageTransitionId(input.lessonId, checkpoint.sessionId);
  // Every item done has a stored attempt (a shown answer too), one item per
  // exercise instance. If an answer was stored but the checkpoint write after
  // it failed, the attempts are ahead: trust them, so the stored answer is
  // not asked again and a finished lesson reopens on its end screen.
  const itemsWithAnswers = new Set(attempts.map((event) => event.exercise_instance_id)).size;
  return {
    sessionId: checkpoint.sessionId,
    answered: Math.min(input.itemCount, Math.max(checkpoint.answered, itemsWithAnswers)),
    evidence: attempts.map(evidenceFromAttempt),
    completed: progressSince(input.lessonCompletions, input.epoch).some((event) => event.coverage_transition_id === transitionId),
  };
}

export interface LessonProgressState {
  /** Items answered (or shown) so far. */
  answered: number;
  /** Every attempt of this session, in order. */
  evidence: readonly GrammarAttemptEvidence[];
  /** The lesson was passed by test-out (closing round only); the completion is marked. */
  testedOut?: true;
}

export interface LessonProgressSaver {
  /**
   * Store everything up to `state`: attempts not yet written (in order), the
   * position, and, once every item is done, the lesson completion. Calls run
   * one at a time. A failure rejects; calling again retries only what is
   * missing, so nothing is written twice.
   */
  save(state: LessonProgressState): Promise<void>;
  readonly completed: boolean;
}

export function createLessonProgressSaver(deps: {
  itemCount: number;
  appendAttempt: (evidence: GrammarAttemptEvidence) => Promise<unknown>;
  writeCheckpoint: (answered: number) => void | Promise<void>;
  completeLesson: (evidence: readonly GrammarAttemptEvidence[], marks: { testedOut: boolean }) => Promise<unknown>;
  /** Attempts already in the event log (a restored session). */
  written?: readonly GrammarAttemptEvidence[];
  /** The completion is already stored (a restored session). */
  completed?: boolean;
}): LessonProgressSaver {
  const written = new Set((deps.written ?? []).map(attemptKey));
  let completed = deps.completed ?? false;
  let queue: Promise<void> = Promise.resolve();

  async function run(state: LessonProgressState): Promise<void> {
    for (const evidence of state.evidence) {
      const key = attemptKey(evidence);
      if (written.has(key)) continue;
      await deps.appendAttempt(evidence);
      written.add(key);
    }
    // The position first: if the completion write fails, a reload still lands
    // on the end screen, which retries the completion.
    await deps.writeCheckpoint(state.answered);
    if (state.answered >= deps.itemCount && !completed) {
      await deps.completeLesson(state.evidence, { testedOut: state.testedOut === true });
      completed = true;
    }
  }

  return {
    save(state) {
      const next = queue.then(() => run(state));
      // The next call waits for this one, whether it failed or not.
      queue = next.catch(() => undefined);
      return next;
    },
    get completed() {
      return completed;
    },
  };
}
