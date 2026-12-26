import { checkpointKey } from "./checkpointIdentity";
import type { createCheckpointStore } from "./checkpointStore";
import { getSessionCheckpointStore } from "./events";
import { validateSessionCheckpointState, type LearnEngineState, type ReviewEngineState, type SessionCheckpointStateV1 } from "./sessionCheckpointState";
import { learnFinished, reviewSessionProgress } from "./sessionProgress";
import type { ResumeCandidate } from "./sessionResumeDiscovery";

export type SavedActivity = "lesson" | "review" | "practice";
export interface SavedProgress {
  readonly activity: SavedActivity; readonly done: number; readonly total: number;
  /** A Review that holds grammar or sentences too: `done` and `total` are its words alone. */
  readonly mixed?: true;
}

export function savedProgress(state: SessionCheckpointStateV1): SavedProgress | null {
  if (state.kind === "learn") {
    const total = state.plan.members.length;
    return total && state.engine.progressByTerm.length === total
      ? { activity: "lesson", done: learnFinished(state.engine), total } : null;
  }
  if (state.kind === "review") {
    const total = state.plan.members.length;
    const done = reviewSessionProgress(total, state.engine.queue).completed;
    return total ? { activity: state.plan.practice ? "practice" : "review", done, total } : null;
  }
  // The Home review route is daily. A mixed plan cannot promise one activity.
  const e = state.engine;
  const reviews = e.reviewPlan.members.length;
  const lessons = e.learnPlan.members.length;
  if (e.segment === "review" && e.review && !lessons && reviews) {
    const { other } = e.request;
    return {
      activity: "review", done: reviewSessionProgress(reviews, e.review.queue).completed, total: reviews,
      ...(other && other.grammar + other.sentences > 0 ? { mixed: true } : {}),
    };
  }
  if (e.segment === "learn" && e.learn && !reviews && lessons && e.learn.progressByTerm.length === lessons) {
    return { activity: "lesson", done: learnFinished(e.learn), total: lessons };
  }
  return null;
}

/** An answer on the open card, saved before its step is. A card only turned over, or a word half typed, is none. */
function openCardAnswered(exercise: LearnEngineState["exercise"]): boolean {
  if (exercise === null) return false;
  switch (exercise.kind) {
    case "learn_flip":
      return false;
    case "review_flip":
      return exercise.feedbackRating !== null;
    case "typed":
      return exercise.result !== null || exercise.typedSubmissions > 0;
    default:
      return exercise.result !== null;
  }
}

/** Whether at least one step or answer is saved in it: not a session only opened and left. */
export function savedWorkDone(state: SessionCheckpointStateV1): boolean {
  const played = (engine: LearnEngineState | ReviewEngineState | null) => engine !== null &&
    (engine.appearanceSeq > 0 || engine.retirements.length > 0 || openCardAnswered(engine.exercise));
  if (state.kind !== "daily") return played(state.engine);
  const { segment, review, learn, reviewPlan, request: { other } } = state.engine;
  // Answers to a mixed Review's grammar and sentences are in the log alone (reviewMix.ts): the save can't say that nothing was done.
  if (other && other.grammar + other.sentences > 0) return true;
  if (segment === "review") return played(review);
  // The new words come after the reviews, so those are behind it.
  return segment === "complete" || reviewPlan.members.length > 0 || played(learn);
}

interface ReadDeps {
  store?: Pick<ReturnType<typeof createCheckpointStore>, "inspectSlot">;
}

/** The state saved under this row; null when it changed, ran out or can't be read. */
async function readSavedState(row: ResumeCandidate, deps: ReadDeps): Promise<SessionCheckpointStateV1 | null> {
  try {
    if (row.status !== "active" || row.expiresAt <= Date.now()) return null;
    const inspected = await (deps.store ?? getSessionCheckpointStore()).inspectSlot(row);
    if (inspected.kind !== "record") return null;
    const { envelope } = inspected;
    if (envelope.id !== row.id || checkpointKey(envelope) !== checkpointKey(row) ||
        envelope.contentVersion !== row.contentVersion || envelope.planFingerprint !== row.planFingerprint ||
        envelope.status !== "active" || envelope.expiresAt <= Date.now()) return null;
    const decoded = validateSessionCheckpointState(envelope.state, {
      language: envelope.language, lessonId: envelope.lessonId,
      mode: row.mode === "practice" ? "review" : row.mode, contentVersion: envelope.contentVersion,
    });
    return decoded.kind === "valid" ? decoded.state : null;
  } catch {
    return null;
  }
}

export async function readSavedProgress(row: ResumeCandidate, deps: ReadDeps = {}): Promise<SavedProgress | null> {
  const state = await readSavedState(row, deps);
  return state && savedProgress(state);
}

/** Whether something was done in this save. One that can't be read counts as done: it is never passed over in silence. */
export async function hasSavedWork(row: ResumeCandidate, deps: ReadDeps = {}): Promise<boolean> {
  const state = await readSavedState(row, deps);
  return state === null || savedWorkDone(state);
}
