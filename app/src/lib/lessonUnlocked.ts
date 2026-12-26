import { FOUNDATIONS_PATHWAY, type GatingEvaluation } from "./courseGating";

/**
 * The Foundations lessons after its front: not open yet, whatever words the
 * learner has met elsewhere. A word met in reading or a cloze sentence makes a
 * lesson that holds it "started", which `canStart` keeps open; the Pathways
 * screen has never listed such a lesson as one to start, and the Library
 * follows it. After "Open everything" there are none. `walk` lists Foundations in order.
 */
export function laterFoundationsLessons(evaluation: GatingEvaluation, walk: readonly string[]): ReadonlySet<string> {
  if (evaluation.foundationsOpen) return new Set();
  const front = evaluation.fronts.get(FOUNDATIONS_PATHWAY) ?? null;
  const at = front === null ? -1 : walk.indexOf(front);
  return new Set(at < 0 ? [] : walk.slice(at + 1));
}

/**
 * The Library lists a lesson when its pathway is
 * visible, the launch path's own rule lets it start, and it is not a Foundations
 * lesson after the front. An ungated tree lists everything, and the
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

export function gatingLessonListed(
  access: { readonly evaluation?: GatingEvaluation | null; readonly gating?: { readonly pathways: readonly { readonly id: string; readonly walk: readonly string[] }[] } | null } | null,
  owner: boolean,
): (lessonId: string) => boolean {
  const foundationsWalk = access?.gating?.pathways.find((pathway) => pathway.id === FOUNDATIONS_PATHWAY)?.walk ?? [];
  return libraryLessonListed({ evaluation: access?.evaluation ?? null, foundationsWalk, owner });
}
