export type HomeFreshness = "loading" | "slow" | "failed" | "current" | "updating" | "stale";

/** Updating and stale keep the last valid summary visible with launches held.
 * Loading, slow and failed have no summary: placeholders, never zero. */
export function homeFreshness({ hasData, ready, failed, slow }: {
  hasData: boolean; ready: boolean; failed: boolean; slow: boolean;
}): HomeFreshness {
  if (hasData) return failed ? "stale" : ready ? "current" : "updating";
  return failed ? "failed" : slow ? "slow" : "loading";
}
