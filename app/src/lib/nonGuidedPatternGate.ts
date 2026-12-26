/**
 * The Patterns list and the course gate.
 *
 * A Pattern's play link is a session launch under its host lesson's id, and the
 * session route's gate (`SessionCourseGate`) sends a launch that the course
 * does not admit Home. The list shows such a Pattern as waiting instead, with
 * no play link, by asking the gate's own question with the gate's own function:
 *
 *   sessionAllowedByGating({ lessonId, params, evaluation, index })
 *
 * with the lesson id the gate decides a launch on (`guidedGateLessonId`; for a
 * course-qualified id, which every Pattern's host lesson is, that is the id
 * itself), the launch's own query, and the evaluation the gate reads
 * (`useCourseGating` under `courseSessionGating`). Where the evaluation cannot
 * be read the gate refuses a learn launch, and so does the list. Nothing here
 * opens anything the gate refuses, and the gate is not changed.
 */
import type { GatingEvaluation } from "./courseGating";
import { sessionAllowedByGating } from "./courseGatingSession";
import { gatingPathwayLabels, type CourseGatingState } from "./courseGatingState";
import { lessonLockReason, lockCopy } from "./lockReasons";
import type { NonGuidedPattern } from "./nonGuidedGrammar";

/** A Pattern of the list, with the line that says why it does not open when the course does not admit its host lesson. */
export interface GatedPattern extends NonGuidedPattern {
  closedLine?: string;
}

/** What the session gate reads: the course's evaluation, or the failure to read it. */
export interface PatternGate {
  state: CourseGatingState | null;
  failed: boolean;
}

/** The gate's stand-in when the evaluation cannot be read (SessionCourseGate): learning does not start. */
const NOTHING_STARTABLE = { canStart: () => false } as unknown as GatingEvaluation;

/** The Patterns as the gate admits them; null until the gate has been read. */
export function gatePatternPlays(entries: readonly NonGuidedPattern[], gate: PatternGate): GatedPattern[] | null {
  const { state, failed } = gate;
  if (state === null && !failed) return null;
  const labels = gatingPathwayLabels(state?.gating ?? null);
  return entries.map((entry): GatedPattern => {
    if (entry.playHref === null) return entry;
    const allowed = sessionAllowedByGating({
      lessonId: entry.lessonId,
      params: new URLSearchParams(entry.playHref.slice(entry.playHref.indexOf("?") + 1)),
      evaluation: state ? state.evaluation : NOTHING_STARTABLE,
      index: state?.index ?? { lessons: [] },
    });
    if (allowed) return entry;
    const reason = lessonLockReason({ state, failed, lessonId: entry.lessonId }) ?? { kind: "not-scheduled" as const };
    return { ...entry, playHref: null, closedLine: lockCopy(reason, labels).line };
  });
}
