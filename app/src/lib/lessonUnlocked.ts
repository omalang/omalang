import { FOUNDATIONS_PATHWAY, type GatingEvaluation } from "./courseGating";

/**
 * The Foundations lessons after its front: not open yet, whatever words the
 * learner has met elsewhere. A word met in reading or a cloze sentence makes a
 * lesson that holds it "started", which `canStart` keeps open; the Pathways
 * screen has never listed such a lesson as one to start, and the Library
 * follows it. `walk` is Foundations in walk order.
 */
export function laterFoundationsLessons(evaluation: GatingEvaluation, walk: readonly string[]): ReadonlySet<string> {
  const front = evaluation.fronts.get(FOUNDATIONS_PATHWAY) ?? null;
  const at = front === null ? -1 : walk.indexOf(front);
  return new Set(at < 0 ? [] : walk.slice(at + 1));
}

/**
 * Whether the Library lists a lesson. A lesson is listed when its pathway is
 * visible, the launch path's own rule lets it start, and it is not a Foundations
 * lesson after the front. An ungated tree lists everything, and the owner's
 * "Show the whole course" lists every visible lesson, as before.
 */
export function libraryLessonListed(input: {
  readonly evaluation: GatingEvaluation | null;
  readonly foundationsWalk: readonly string[];
  readonly owner: boolean;
}): (lessonId: string) => boolean {
  const { evaluation, foundationsWalk, owner } = input;
  if (!evaluation) return () => true;
  if (owner) return (lessonId) => evaluation.isVisible(lessonId);
  const later = laterFoundationsLessons(evaluation, foundationsWalk);
  return (lessonId) => evaluation.isVisible(lessonId) && evaluation.canStart(lessonId) && !later.has(lessonId);
}
