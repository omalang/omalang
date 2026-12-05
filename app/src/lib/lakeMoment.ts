/**
 * Lake checkpoints: which lakes the lake moment shows (LAKE-CHECKPOINTS §4,
 * §5.4). Pure: it reads a lake evaluation, never the event log.
 *
 * - A moment shows the recorded lakes no device has seen yet, in order.
 *   Lakes recorded in one batch (a combined reach: a first run, a tree
 *   change, another device) are one screen, listing every unlock.
 * - A lake whose stored reward was written by another device shows the
 *   compact "You reached lake k on another device" variant.
 * - The words since the last lake are on a batch's last lake (§5.2).
 */
import type { LakeStateResult } from "./lakeEvaluation";
import type { Lake, LakeUnlock } from "./lakeSchedule";
import type { LakeReward } from "./lakeState";

/** The lake moment's route. */
export const LAKE_MOMENT_PATH = "/lake";

export interface LakeMomentView {
  /** The lakes on this screen, in index order (several for a combined reach). */
  readonly lakes: readonly LakeReward[];
  /** The last lake of the screen: its index and threshold head the screen. */
  readonly lake: Lake | null;
  readonly lakeIndex: number;
  /** Every unlock the screen's lakes opened, in lake order. */
  readonly unlocks: readonly LakeUnlock[];
  /** Cards first shown at these lakes, in learning order. */
  readonly words: readonly string[];
  /** The learner's learned total when the last lake was reached. */
  readonly wordsTotal: number;
  /** True when every lake on the screen was reached on another device. */
  readonly otherDevice: boolean;
  /** The first lake of the epoch has no earlier lake to count from. */
  readonly firstLake: boolean;
}

/**
 * The next moment to show, or null. Only the earliest batch of unseen lakes
 * is taken; a later batch gets its own screen after this one is seen.
 */
export function nextLakeMoment(state: Pick<LakeStateResult, "mode" | "schedule" | "unseen" | "rewards">, deviceId: string): LakeMomentView | null {
  if (state.mode !== "lakes" || state.unseen.length === 0) return null;
  const first = state.unseen[0];
  const batch = first.event.batch_id;
  const lakes = batch ? state.unseen.filter((reward) => reward.event.batch_id === batch) : [first];
  return viewOf(lakes, state, deviceId);
}

/** A stored lake, revisited from the trail: its stored reward, never a recomputation. */
export function revisitLakeMoment(state: Pick<LakeStateResult, "mode" | "schedule" | "rewards">, lakeIndex: number, deviceId: string): LakeMomentView | null {
  if (state.mode !== "lakes") return null;
  const reward = state.rewards.get(lakeIndex);
  return reward ? viewOf([reward], state, deviceId) : null;
}

function viewOf(
  lakes: readonly LakeReward[],
  state: Pick<LakeStateResult, "schedule" | "rewards">,
  deviceId: string
): LakeMomentView {
  const sorted = [...lakes].sort((a, b) => a.event.lake_index - b.event.lake_index);
  const last = sorted[sorted.length - 1];
  const unlocks: LakeUnlock[] = [];
  const words: string[] = [];
  for (const reward of sorted) {
    for (const unlock of reward.event.unlocks) unlocks.push(unlock as LakeUnlock);
    for (const word of reward.words) words.push(word);
  }
  const lakeIndex = last.event.lake_index;
  const firstIndex = sorted[0].event.lake_index;
  const earlier = [...state.rewards.keys()].some((index) => index < firstIndex);
  return {
    lakes: sorted,
    lake: state.schedule?.lakes.find((lake) => lake.index === lakeIndex) ?? null,
    lakeIndex,
    unlocks,
    words,
    wordsTotal: last.event.words_total,
    otherDevice: sorted.every((reward) => reward.event.device !== deviceId),
    firstLake: !earlier,
  };
}
