/**
 * What opens when, once a learner has chosen a mode.
 *
 * One opening at each of checkpoints 2, 3 and 4,
 * and every remaining pathway at lesson 20; anything can be opened early with
 * "Open it now". The checkpoints are the course's own lakes, reached by the
 * same lesson count (n) as today, so the lake moment, the trail and the gates
 * all name the same lake. Only which lake opens what changes.
 *
 * Everything here is pure and applied when access is read. Nothing is
 * recorded: the lake evaluation still records each lake reached with the
 * Course schedule, exactly as before, and the course's lakes file is not
 * edited. With no mode record, every function returns its input unchanged.
 */
import { FOUNDATIONS_PATHWAY } from "./courseGating";
import type { LakeStateResult } from "./lakeEvaluation";
import { LAKE_FEATURES, type Lake, type LakeFeature, type LakeSchedule, type LakeUnlock } from "./lakeSchedule";
import { nextLake, type LakeReward } from "./lakeState";
import type { LearningModeRecord } from "./learningChoices";

/** One opening per checkpoint (lake index), in this order. */
export const MODE_CHECKPOINT_OPENINGS: readonly { readonly checkpoint: number; readonly unlock: LakeFeature }[] = [
  { checkpoint: 2, unlock: "feature:sentences" },
  { checkpoint: 3, unlock: "feature:grammar" },
  { checkpoint: 4, unlock: "feature:reader" },
];
/** Every topic pathway opens at the first lake reached at or after this many lessons. */
export const MODE_REST_AT_LESSON = 20;

function topicUnlocks(schedule: LakeSchedule): LakeUnlock[] {
  const topics = new Set(schedule.pathways.filter((pathway) => pathway.id !== FOUNDATIONS_PATHWAY).map((pathway) => `pathway:${pathway.id}`));
  return schedule.ladder.filter((unlock) => topics.has(unlock));
}

/**
 * The course schedule with mode-specific openings: the same lakes (index, `at`,
 * the final lake), each opening only what the rule gives it. A checkpoint the
 * course is too short to have gives its opening to the last lake.
 */
export function modeLakeSchedule(schedule: LakeSchedule): LakeSchedule {
  if (schedule.schema_version === 3) return schedule;
  const last = schedule.lakes[schedule.lakes.length - 1];
  const opens = new Map<number, LakeUnlock[]>();
  const give = (lake: Lake | undefined, unlocks: readonly LakeUnlock[]) => {
    const index = (lake ?? last).index;
    opens.set(index, [...(opens.get(index) ?? []), ...unlocks]);
  };
  for (const step of MODE_CHECKPOINT_OPENINGS) give(schedule.lakes.find((lake) => lake.index === step.checkpoint), [step.unlock]);
  const topics = topicUnlocks(schedule);
  give(schedule.lakes.find((lake) => lake.at >= MODE_REST_AT_LESSON), topics);
  const lakes = schedule.lakes.map((lake): Lake => {
    const unlocks = opens.get(lake.index) ?? [];
    return { ...lake, kind: lake.kind === "final" ? "final" : unlocks.length > 0 ? "ladder" : "reward", unlocks };
  });
  return { ...schedule, ladder: lakes.flatMap((lake) => lake.unlocks), lakes };
}

/** What the mode opens on its own at n completed lessons. */
export function automaticModeUnlocks(schedule: LakeSchedule, n: number): Set<LakeUnlock> {
  const access = new Set<LakeUnlock>();
  for (const lake of schedule.lakes) if (lake.at <= n) for (const unlock of lake.unlocks) access.add(unlock);
  return access;
}

/** A recorded lake as the mode presents it: the same event, naming the mode's openings. */
function modeReward(reward: LakeReward, schedule: LakeSchedule): LakeReward {
  const unlocks = schedule.lakes.find((lake) => lake.index === reward.event.lake_index)?.unlocks ?? [];
  return { ...reward, event: { ...reward.event, unlocks: [...unlocks] } };
}

/**
 * What a mode keeps open whatever the lesson count: the record's opens, and
 * Grammar while Patterns are played there instead of in lessons (both outside
 * sources: separated grammar must stay reachable from the first lesson).
 */
export function modeOpens(record: LearningModeRecord): LakeUnlock[] {
  return record.patternsInLessons ? [...record.opened] : [...record.opened, "feature:grammar"];
}

function withGrammar(state: LakeStateResult): LakeStateResult {
  const access = new Set<LakeUnlock>([...state.access, "feature:grammar"]);
  return { ...state, access, next: state.schedule && nextLake(state.schedule, state.n, access) };
}

/**
 * The lake state as a learner with a mode sees it. Access is what the mode
 * opened at n plus the record's opens; a course grant the mode has not reached
 * yet is not access. A fail-closed or inactive state keeps what it has, plus
 * the record's opens where lakes apply at all. In a tree-3 course Grammar is
 * open from the start for a learner who keeps it separate, with or without a mode.
 */
export function modeLakeState(state: LakeStateResult, record: LearningModeRecord | null, keepsGrammarSeparate = false): LakeStateResult {
  const result = keepsGrammarSeparate && state.mode === "lakes" && state.tree3 === true ? withGrammar(state) : state;
  if (!record || result.mode === "inactive") return result;
  if (result.mode !== "lakes" || !result.schedule) {
    return { ...result, access: new Set([...result.access, ...modeOpens(record)]) };
  }
  if (result.schedule.schema_version === 3) {
    const access = new Set([...result.access,...record.opened]);
    return {...result, access, next: nextLake(result.schedule,result.n,access)};
  }
  const schedule = modeLakeSchedule(result.schedule);
  const access = automaticModeUnlocks(schedule, result.n);
  for (const unlock of modeOpens(record)) access.add(unlock);
  const rewards = new Map([...result.rewards].map(([index, reward]) => [index, modeReward(reward, schedule)] as const));
  const unseen = result.unseen.map((reward) => modeReward(reward, schedule));
  return { ...result, schedule, access, rewards, unseen, next: nextLake(schedule, result.n, access) };
}

/**
 * Features known open without counting lessons (lakeAccess.knownOpenFeatures).
 * With a mode, a course grant does not count; the record's opens and what this
 * device last found open (remembered from a mode-aware evaluation) do.
 */
export function modeKnownFeatures(
  grants: ReadonlySet<LakeUnlock>,
  remembered: ReadonlySet<LakeFeature> | null,
  record: LearningModeRecord | null
): Set<LakeFeature> {
  const held = (feature: LakeFeature) => (record ? modeOpens(record).includes(feature) : grants.has(feature));
  return new Set(LAKE_FEATURES.filter((feature) => held(feature) || remembered?.has(feature) === true));
}

/** Everything open when the learner chooses, kept in the record so the choice closes nothing. */
export function captureModeOpen(access: ReadonlySet<LakeUnlock>): LakeUnlock[] {
  return [...access].sort();
}
