import type { ReviewSessionCheckpointStateV1 } from "./sessionCheckpointState";

export function exitMissTargets(
  state: ReviewSessionCheckpointStateV1
): Array<{ index: number; nid: string }> {
  if (state.plan.practice) return [];

  const targets: Array<{ index: number; nid: string }> = [];

  for (const index of state.engine.queue) {
    const nid = state.plan.members[index].nid;
    const outcome = state.engine.outcomes[index];

    if (
      !state.plan.immediateReviewNids.includes(nid) &&
      outcome.misses >= 1 &&
      !outcome.failureRecorded &&
      outcome.reviewRecorded === false
    ) {
      targets.push({ index, nid });
    }
  }

  return targets;
}
