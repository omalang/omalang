/** Pathway carousel sweep state (moved from components/PathwayClimb.tsx so
 *  routes can use it without importing the Trailhead component and its CSS). */
import type { ProgressLabelCounts } from "./progressPresentation";

export interface PathwayLessonStats {
  readonly activeCount: number;
  readonly knownCount: number;
  readonly dueCount: number;
  /** Four-way label counts over the lesson's active words; knownCount above stays the gating count. */
  readonly labelCounts: ProgressLabelCounts;
}

export type PathwaySweepDirection = "left" | "right";

export interface PathwaySweepState {
  readonly selectedId: string | null;
  readonly sweep: {
    readonly fromId: string;
    readonly direction: PathwaySweepDirection;
    readonly className: "sweepLeft" | "sweepRight";
    readonly revision: number;
  } | null;
  readonly revision: number;
}

export type PathwaySweepEvent =
  | {
      readonly type: "reset";
      readonly selectedId: string | null;
    }
  | {
      readonly type: "select";
      readonly selectedId: string;
      readonly direction: PathwaySweepDirection;
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: "settle";
      readonly revision: number;
    };

export function createPathwaySweepState(
  selectedId: string | null = null
): PathwaySweepState {
  return {
    selectedId,
    sweep: null,
    revision: 0,
  };
}

export function reducePathwaySweep(
  state: PathwaySweepState,
  event: PathwaySweepEvent
): PathwaySweepState {
  if (event.type === "settle") {
    if (!state.sweep || state.sweep.revision !== event.revision) return state;
    return {
      selectedId: state.selectedId,
      sweep: null,
      revision: state.revision,
    };
  }

  if (event.type === "reset") {
    if (state.selectedId === event.selectedId && state.sweep === null) {
      return state;
    }
    return {
      selectedId: event.selectedId,
      sweep: null,
      revision: state.revision + 1,
    };
  }

  if (state.selectedId === event.selectedId) return state;
  const revision = state.revision + 1;
  if (!state.selectedId || event.reducedMotion) {
    return {
      selectedId: event.selectedId,
      sweep: null,
      revision,
    };
  }

  return {
    selectedId: event.selectedId,
    sweep: {
      fromId: state.selectedId,
      direction: event.direction,
      className: event.direction === "left" ? "sweepLeft" : "sweepRight",
      revision,
    },
    revision,
  };
}
