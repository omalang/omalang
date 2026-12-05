import type { CourseGatingState } from "./courseGatingState";
import { buildPathwaysReturnTo, PATHWAY_ID } from "./sessionNavigation";

/** True when /pathways renders LakeTrailScreen (lakeTrailData's condition). */
export function lakelandRouteActive(nextBuild: boolean, state: CourseGatingState | null): boolean {
  if (!nextBuild || state == null) return false;
  const lakes = state.lakes;
  if (lakes == null || lakes.mode !== "lakes" || lakes.schedule == null) return false;
  return state.gating != null && state.evaluation != null;
}

/** The journey link for a pathway: its Lakeland screen, the older experience's
 *  validated query form, or the overview when the pathway is unknown or not visible. */
export function pathwayMapHref(input: {
  pathwayId: string | null | undefined;
  visible: boolean;
  lakeland: boolean;
}): string {
  const { pathwayId, visible, lakeland } = input;
  if (pathwayId && visible && PATHWAY_ID.test(pathwayId)) {
    return lakeland ? "/pathways/" + pathwayId : buildPathwaysReturnTo(pathwayId);
  }
  return "/pathways";
}
