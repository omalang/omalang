/**
 * When the grammar reference opens in a Guided build, and what it lists
 *
 *
 * With the flag on, in a tailored language:
 * - The Grammar tab opens once the learner has a `grammar_point_met` or a
 *  learned record, whatever the style toggle says. A build that gates the tab
 *  at lake 1 lets the gate give way for that learner.
 * - Its list follows the access mode. Under Guided access: the points met or
 *  learned, and the points whose host lesson is open. Under Unrestricted
 *  access: every point. Each listed point has "Practise this point", which
 *  opens its grammar lesson in F1's flow.
 *
 * With the flag off, or in a language that is not tailored, these functions
 * change nothing: the gate is the lake's own and the list is today's.
 *
 * Pure: the records, the access mode and the lake's gate are given by the
 * caller. The records are O1b's (`grammarPointsMet`, `grammarPointsLearned`);
 * the style toggle is not an input, because the reference does not depend on it.
 */

export interface GuidedPointRecords {
  /** Points with a `grammar_point_met` record in this language. */
  met: ReadonlySet<string>;
  /** Points with a learned record: `grammar_point_learned`, or the grammar lesson's completion. */
  learned: ReadonlySet<string>;
}

export const NO_GUIDED_POINT_RECORDS: GuidedPointRecords = { met: new Set(), learned: new Set() };

export interface GuidedReferenceContext {
  /** The build was made with NEXT_PUBLIC_POLKU_GUIDED=1 (`guidedBuildEnabled()`). */
  guided: boolean;
  /** The language has Guided lessons (for the slice: a preview file, Finnish). */
  tailored: boolean;
  records: GuidedPointRecords;
}

/** Whether the Guided rules apply at all. */
export function guidedReferenceActive(context: Pick<GuidedReferenceContext, "guided" | "tailored">): boolean {
  return context.guided && context.tailored;
}

/** The learner has met or learned at least one grammar point: the reference is theirs to open. */
export function guidedReferenceOpen(context: GuidedReferenceContext): boolean {
  return guidedReferenceActive(context) && (context.records.met.size > 0 || context.records.learned.size > 0);
}

export type LakeGateState = "open" | "pending" | "unknown" | "closed";

/**
 * The Grammar tab's gate. The lake's own state stands, except that a gate
 * which is not open gives way to a learner who has met or learned a point.
 * The records are on the device, so this needs no answer from the lake.
 */
export function guidedGrammarGate(lake: LakeGateState, context: GuidedReferenceContext): LakeGateState {
  if (lake === "open") return "open";
  return guidedReferenceOpen(context) ? "open" : lake;
}

export type GuidedAccess = "guided" | "unrestricted";

export interface GuidedReferencePoint {
  /** The grammar lesson's id (fc001). */
  pointId: string;
  /** The Foundations lesson that hosts the point is open to the learner. */
  hostLessonOpen: boolean;
}

export interface GuidedReferenceEntry {
  pointId: string;
  state: "learned" | "met" | "open";
  /** "Practise this point": the point's grammar lesson, in F1's flow. */
  practiseHref: string;
}

/** The address of a point's grammar lesson. */
export function practisePointHref(pointId: string): string {
  return `/grammar/lessons/${encodeURIComponent(pointId)}`;
}

/**
 * The points the Grammar tab lists, in the course's order, or null when the
 * Guided rules do not apply and the tab lists what it lists today.
 */
export function guidedReferenceList(
  points: readonly GuidedReferencePoint[],
  access: GuidedAccess,
  context: GuidedReferenceContext
): GuidedReferenceEntry[] | null {
  if (!guidedReferenceActive(context)) return null;
  const { met, learned } = context.records;
  return points
    .filter((point) => access === "unrestricted" || met.has(point.pointId) || learned.has(point.pointId) || point.hostLessonOpen)
    .map((point) => ({
      pointId: point.pointId,
      state: learned.has(point.pointId) ? ("learned" as const) : met.has(point.pointId) ? ("met" as const) : ("open" as const),
      practiseHref: practisePointHref(point.pointId),
    }));
}
