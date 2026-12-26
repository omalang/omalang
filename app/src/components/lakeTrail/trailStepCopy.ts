import { lessonNumberCopy } from "@/lib/learnerTerms";
import type { TrailSceneView } from "./LakeTrailScene";

/**
 * Whether the j-th lesson ahead can be started. A named one without an id can't, whatever its pathway; one without a
 * name (or past the named ones) goes by its pathway.
 */
export function aheadStepOpen(view: TrailSceneView, j: number): boolean {
  return view.aheadOpen === true && (view.aheadIds?.[j] != null || view.aheadTitles?.[j] == null);
}

/** Keep the original step index even when a title is missing. */
export function trailStepCopy(view: TrailSceneView) {
  const number = (i: number) => view.firstNumber == null ? null : view.firstNumber + i;
  const prefix = (i: number) => {
    const n = number(i);
    return n === null ? null : lessonNumberCopy(n);
  };
  return {
    done: (i: number) => [prefix(i), "Done"].filter(Boolean).join(" · "),
    /** Above the trail, only outside Foundations: whose lesson this is. */
    pathway: view.pathway ? [view.pathway, prefix(view.done.length)].filter(Boolean).join(" · ") : null,
    current: [prefix(view.done.length), view.current?.meta, "you are here"].filter(Boolean).join(" · "),
    ahead: (i: number, open: boolean) => {
      const n = number(i);
      if (n !== null && open) return lessonNumberCopy(n);
      return n === null ? "Ahead" : `${lessonNumberCopy(n)} · Ahead · after lesson ${n - 1}`;
    },
  };
}
