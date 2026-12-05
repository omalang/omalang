/**
 * One lake evaluation for a language (LAKE-CHECKPOINTS §5): load the schedule,
 * count completed lessons, record any lake just reached, and report access,
 * rewards, the lakes still to show and the next lake.
 */
import type { LanguageCode } from "./content";
import { loadCourseStateSummary } from "./courseState";
import { appendCheckpointsReached, loadEventLog, type EventLogSnapshot } from "./events";
import type { Lake, LakeSchedule, LakeUnlock } from "./lakeSchedule";
import { loadLakeSchedule } from "./lakeScheduleLoader";
import { getActiveAccountId } from "./localNamespace";
import {
  completedLessonCount,
  earnedGrants,
  firstLakeAt,
  lakeLessonCount,
  learnedBeforeLakes,
  learnedDigest,
  learnedSince,
  nextLake,
  pendingLakes,
  rewardedWords,
  seenLakeKeys,
  storedRewards,
  unrewardedWords,
  type LakeReward,
} from "./lakeState";
import { progressEpoch, replayedProgressEpoch } from "./scheduler";

export interface LakeStateResult {
  /**
   * "inactive": lakes don't apply (flag off, or no lakes on this tree).
   * "failClosed": the lakes file can't be used, so Access is G alone.
   */
  readonly mode: "inactive" | "failClosed" | "lakes";
  readonly schedule: LakeSchedule | null;
  /**
   * Distinct lessons completed since the last progress reset, never below
   * the n this epoch's lakes were recorded at (lakeLessonCount).
   */
  readonly n: number;
  /** What the learner may use: grants, plus lakes due but not yet recorded. */
  readonly access: ReadonlySet<LakeUnlock>;
  /** This schedule's recorded lakes, by lake index. */
  readonly rewards: ReadonlyMap<number, LakeReward>;
  /** Recorded lakes no device has shown yet, in order: the lake moment. */
  readonly unseen: readonly LakeReward[];
  readonly next: { lake: Lake; lessonsRemaining: number } | null;
  /** Cards learned before this epoch's first lake (see learnedBeforeLakes). */
  readonly legacyCards: ReadonlySet<string>;
  /**
   * The reset epoch this was evaluated in (§5.3). What it grants holds only
   * there: anything kept from it (the features a device remembers open, the
   * lessons begun before lakes) is void once a reset starts another epoch.
   */
  readonly epoch: string;
}

const EMPTY = (mode: "inactive" | "failClosed", epoch: string): LakeStateResult => ({
  mode, schedule: null, n: 0, access: new Set(), rewards: new Map(), unseen: [], next: null, legacyCards: new Set(), epoch,
});

const inflight = new Map<string, Promise<LakeStateResult>>();

/**
 * Evaluate lakes for one language. Concurrent callers share a run, because a
 * run may record lakes and two overlapping runs would both see them as
 * unrecorded. With `record: false`, nothing is written: a lake just reached
 * still grants access, and is recorded by the next recording run.
 *
 * Runs belong to their owner: the account and progress epoch active when they
 * start. A run whose owner changes before it ends (a sign-in or account
 * switch, a reset replayed elsewhere) writes nothing, and its callers get a
 * fresh run for the owner now active, so one account's or epoch's lakes never
 * reach another's log.
 */
export function evaluateLakeState(lang: LanguageCode, options: { record?: boolean } = {}): Promise<LakeStateResult> {
  const record = options.record !== false;
  const account = getActiveAccountId();
  const key = `${account}:${replayedProgressEpoch() ?? "?"}:${lang}:${record ? "record" : "read"}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const run: Promise<LakeStateResult> = evaluateOnce(lang, record, account)
    .then((result) => (sameOwner(account, result.epoch) ? result : evaluateLakeState(lang, options)))
    .finally(() => {
      if (inflight.get(key) === run) inflight.delete(key);
    });
  inflight.set(key, run);
  return run;
}

/** The run's owner is still the active one: its account, and no reset replayed since (the epoch mirror agrees). */
function sameOwner(account: string, epoch: string): boolean {
  return getActiveAccountId() === account && (replayedProgressEpoch() ?? epoch) === epoch;
}

async function evaluateOnce(lang: LanguageCode, record: boolean, account: string): Promise<LakeStateResult> {
  const { index, load } = await loadLakeSchedule(lang);
  if (load.mode === "inactive") return EMPTY("inactive", await progressEpoch());
  if (load.mode === "failClosed") {
    // Nothing new opens, and what was earned at lakes stays open.
    const [epoch, snapshot] = await Promise.all([progressEpoch(), loadEventLog()]);
    return { ...EMPTY("failClosed", epoch), access: earnedGrants(snapshot, lang, epoch) };
  }
  const schedule = load.schedule;
  const [epoch, summary, first] = await Promise.all([progressEpoch(), loadCourseStateSummary(lang), loadEventLog()]);
  const n = lakeLessonCount(completedLessonCount(summary, index), first, lang, epoch);

  let snapshot: EventLogSnapshot = first;
  let pending = pendingLakes({
    schedule, n, lang, epoch,
    grants: earnedGrants(snapshot, lang, epoch),
    rewards: storedRewards(snapshot, lang, epoch),
  });
  let learned: Map<string, string> | null = null;
  // Recording writes to the active account's log: only while it is still this run's owner's.
  if (record && pending.length > 0 && sameOwner(account, epoch)) {
    const known = learnedSince(snapshot, summary, lang, epoch);
    learned = known;
    // A combined reach (a first run, a tree change) puts the words on its last lake.
    const words = unrewardedWords(known, rewardedWords(storedRewards(snapshot, lang, epoch)));
    const digest = learnedDigest(known.keys());
    await appendCheckpointsReached(pending.map((lake, i) => ({
      lang,
      lake_key: lake.key,
      lake_index: lake.lake.index,
      at: lake.lake.at,
      n,
      schedule_id: schedule.schedule_id,
      content_version: schedule.content_version,
      reset_epoch: epoch,
      unlocks: [...lake.unlocks],
      words: i === pending.length - 1 ? words : [],
      words_total: known.size,
      snapshot: { learned_digest: digest },
      sentences_new: [],
      grammar_new: [],
      reader_new: [],
    })));
    snapshot = await loadEventLog();
    pending = [];
  }

  const grants = earnedGrants(snapshot, lang, epoch);
  const access = new Set<LakeUnlock>(grants);
  for (const lake of pending) for (const unlock of lake.unlocks) access.add(unlock);
  const rewards = new Map<number, LakeReward>();
  for (const reward of storedRewards(snapshot, lang, epoch).values()) {
    if (reward.event.schedule_id === schedule.schedule_id) rewards.set(reward.event.lake_index, reward);
  }
  const seen = seenLakeKeys(snapshot.checkpointsSeen, lang, epoch);
  const unseen = [...rewards.values()]
    .filter((reward) => !seen.has(reward.key))
    .sort((a, b) => a.event.lake_index - b.event.lake_index);
  const firstLake = firstLakeAt(snapshot, lang, epoch);
  const legacyCards = firstLake === null
    ? new Set<string>()
    : learnedBeforeLakes(learned ?? learnedSince(snapshot, summary, lang, epoch), firstLake);
  return { mode: "lakes", schedule, n, access, rewards, unseen, next: nextLake(schedule, n, access), legacyCards, epoch };
}
