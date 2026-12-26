/**
 * One lake evaluation for a language: load the schedule,
 * count completed lessons, record any lake just reached, and report access,
 * rewards, the lakes still to show and the next lake.
 */
import type { LanguageCode } from "./content";
import { loadCourseStateSummary } from "./courseState";
import { appendCheckpointsReached, countRawEvents, discardEventLogSnapshot, loadEventLog, type EventLogSnapshot } from "./events";
import { readGrammarSetting, settingLost, type GrammarSetting } from "./grammarSetting";
import type { Lake, LakeSchedule, LakeUnlock } from "./lakeSchedule";
import { loadLakeSchedule } from "./lakeScheduleLoader";
import { getActiveAccountId } from "./localNamespace";
import { historyArrived, recountOnArrival } from "./historyArrival";
import {
  completedLessons,
  completedLessonCount,
  checkpointsOfVersions,
  earnedGrants,
  firstLakeAt,
  lakeLessonCount, lakeKey, currentScheduleCount,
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
import { invalidate, progressEpoch, replayedProgressEpoch } from "./scheduler";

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
  /** Whether the course is tree 3. The schedule version can't tell: a signed tree-2 course has version 3 too. */
  readonly tree3?: boolean;
}

const EMPTY = (mode: "inactive" | "failClosed", epoch: string): LakeStateResult => ({
  mode, schedule: null, n: 0, access: new Set(), rewards: new Map(), unseen: [], next: null, legacyCards: new Set(), epoch,
});

const inflight = new Map<string, {
  expectedContentVersion: string | undefined;
  grammarSeparate: boolean;
  arrived: boolean;
  run: Promise<LakeStateResult>;
}>();
/** The last attempt begun or waiting, by account, language and mode. An attempt is one evaluateOnce, without what follows when it is lost. */
const attempts = new Map<string, Promise<LakeStateResult | null>>();

/**
 * Evaluate lakes for one language. Callers with the same version binding and
 * the same grammar setting share a run. Others wait for the attempt before
 * theirs, so overlapping runs cannot both see the same lakes as unrecorded.
 * They never wait for that run's answer: a run that starts again stands behind
 * them, and the two would wait for each other. The setting
 * is read once, on entry; a course evaluation passes the one it read. With
 * `record: false`, a lake just reached still grants access and the next
 * recording run records it.
 *
 * Runs belong to their owner: the account and progress epoch active when they
 * start. A run whose owner changes before it ends (a sign-in or account
 * switch, a reset replayed elsewhere) writes nothing, and its callers get a
 * fresh run for the owner now active, by that owner's own grammar setting, so
 * one account's or epoch's lakes never reach another's log. In a tree-3 course
 * that includes any reset replayed since the setting was read (settingLost),
 * also by the run itself, and also when it makes the run fail. A setting passed
 * in belongs to the owner it was read for: when that owner changes, the run is
 * refused, and the caller reads the setting again.
 */
export function evaluateLakeState(
  lang: LanguageCode,
  options: { record?: boolean; expectedContentVersion?: string; grammarSeparate?: boolean } = {},
): Promise<LakeStateResult> {
  const arrived = historyArrived();
  const record = options.record !== false;
  const { expectedContentVersion } = options;
  const setting = readGrammarSetting(lang, options.grammarSeparate);
  const { account, separate: grammarSeparate } = setting;
  const owner = `${account}:${lang}:${record ? "record" : "read"}`;
  const key = `${owner}:${replayedProgressEpoch(lang) ?? "?"}:${setting.resets}`;
  const existing = inflight.get(key);
  if (existing && existing.expectedContentVersion === expectedContentVersion && existing.grammarSeparate === grammarSeparate && existing.arrived === arrived) return existing.run;
  const start = () => evaluateOnce(lang, record, setting, expectedContentVersion, arrived);
  const previous = attempts.get(owner);
  const attempt = previous ? previous.then(start, start) : start();
  attempts.set(owner, attempt);
  const leave = () => {
    if (inflight.get(key)?.run === run) inflight.delete(key);
    if (attempts.get(owner) === attempt) attempts.delete(owner);
  };
  const run: Promise<LakeStateResult> = attempt
    .catch((error) => {
      if (settingLost(setting, lang) !== "reset") throw error;
      return null;
    })
    .then((result) => {
      if (result && sameOwner(account, lang, result.epoch) && !settingLost(setting, lang)) return result;
      if (options.grammarSeparate !== undefined) throw Error("Changed progress owner");
      // Leave the slot first: the fresh run may have the same key, and must not find this one.
      leave();
      return evaluateLakeState(lang, options);
    })
    .finally(leave);
  inflight.set(key, { expectedContentVersion, grammarSeparate, arrived, run });
  return run;
}

/** The run's owner is still the active one: its account, and no reset replayed since (the epoch mirror agrees). */
function sameOwner(account: string, lang: string, epoch: string): boolean {
  return getActiveAccountId() === account && (replayedProgressEpoch(lang) ?? epoch) === epoch;
}

/** One run. Null when it lost its grammar setting before it counted the lessons. */
async function evaluateOnce(
  lang: LanguageCode,
  record: boolean,
  setting: GrammarSetting,
  expectedContentVersion: string | undefined,
  arrived: boolean,
): Promise<LakeStateResult | null> {
  const { account } = setting;
  const { index, load } = await loadLakeSchedule(lang);
  const simple = setting.tree3 = index.library_tree?.schema_version===3;
  if (expectedContentVersion !== undefined && (index.language !== lang || index.version !== expectedContentVersion)) {
    throw new Error("The lake index does not match the requested release");
  }
  if (load.mode === "inactive") return EMPTY("inactive", await progressEpoch(lang));
  if (load.mode === "failClosed") {
    // Nothing new opens, and what was earned at lakes stays open.
    // The log first, here and below: the epoch then comes from the same read (loadProgressResets).
    const [snapshot, epoch] = await Promise.all([loadEventLog(), progressEpoch(lang)]);
    return { ...EMPTY("failClosed", epoch), access: earnedGrants(snapshot, lang, epoch) };
  }
  const schedule = load.schedule;
  if (expectedContentVersion !== undefined && (schedule.language !== lang || schedule.content_version !== expectedContentVersion)) {
    throw new Error("The lake schedule does not match the requested release");
  }
  const [first, epoch, summary] = await Promise.all([loadEventLog(), progressEpoch(lang), loadCourseStateSummary(lang)]);
  if (expectedContentVersion !== undefined && (summary.language !== lang || summary.contentVersion !== expectedContentVersion)) {
    throw new Error("Lake progress does not match the requested release");
  }
  let live:number;
  if (settingLost(setting, lang)) return null;
  // Finished on its words. The evidence isn't read either: it can refuse the whole evaluation over a grammar check.
  const wordsOnly = simple && setting.separate;
  let completedCount=0;
  // The content versions whose checkpoints are this course's own: its count, and the rewards it has and shows.
  // What was opened and the words already shown come from the whole log.
  let versions: ReadonlySet<string> | undefined;
  if (schedule.schema_version===3) {
    if (summary.language!==lang || summary.contentVersion!==index.version || summary.lessonErrors.size ||
        schedule.content_version!==index.version || schedule.language!==lang || !schedule.schedule_sha256) throw Error("Stale schedule");
    const {reconcile,checkpointVersions}=await import("./alphaContinuity");
    const {getDerivationRevision}=await import("./scheduler");
    const evidence = simple && !wordsOnly ? await (await import("./guidedRuntime")).patternCompletionEvidence(index,first,summary.derivationRevision) : undefined;
    if (evidence && (evidence.account!==account || evidence.epoch!==epoch)) throw Error("Changed progress owner");
    const completed=completedLessons(summary,index,evidence,wordsOnly);
    completedCount=completed.size;
    // Another tab has removed events that this tab still counts: a claim or a guest reset (a store it deleted
    // refuses the read by itself), or discarded entries. No record from such a log. The next run reads the stored one,
    // and works the progress out anew.
    if (sameOwner(account,lang,epoch) && await countRawEvents()<first.all.length) {
      discardEventLogSnapshot();
      invalidate();
      throw Error("The event log is out of date");
    }
    const recount = () => {
      const attempt = (retry: boolean) => {
        const again = () => { if (retry) attempt(false); };
        try { evaluateLakeState(lang, { record: false }).catch(again); } catch { again(); }
      };
      attempt(true);
    };
    live=await reconcile(index,account,epoch,completed,schedule.schedule_id,schedule.schedule_sha256,
      ()=>sameOwner(account,lang,epoch) && !settingLost(setting,lang) && (!simple || getDerivationRevision()===summary.derivationRevision),
      simple ? {snapshot:first,revision:summary.derivationRevision,account,epoch,wordsOnly,
        ...(arrived ? {} : {postpone:()=>recountOnArrival(lang,recount)})} : undefined);
    versions=await checkpointVersions(index,account,epoch);
  } else live=completedLessonCount(summary,index);
  const ownRewards = (log: EventLogSnapshot) => storedRewards(checkpointsOfVersions(log, versions), lang, epoch);
  const high = lakeLessonCount(live, checkpointsOfVersions(first, versions), lang, epoch);
  const n = simple ? currentScheduleCount(high, schedule.total_lessons, completedCount,
    ownRewards(first).has(lakeKey(lang,epoch,schedule.schedule_id,schedule.lakes.length))) : high;

  let snapshot: EventLogSnapshot = first;
  let pending = pendingLakes({
    schedule, n, lang, epoch,
    grants: earnedGrants(snapshot, lang, epoch),
    rewards: ownRewards(snapshot),
  });
  let learned: Map<string, string> | null = null;
  // Recording writes to the active account's log: only while it is still this run's owner's.
  if (record && pending.length > 0 && sameOwner(account, lang, epoch)) {
    const known = learnedSince(snapshot, summary, lang, epoch);
    learned = known;
    // A combined reach (a first run, a tree change) puts the words on its last lake.
    const words = unrewardedWords(known, new Set([...rewardedWords(storedRewards(snapshot, lang, epoch)), ...rewardedWords(ownRewards(snapshot))]));
    const digest = learnedDigest(known.keys());
    const reached = pending.map((lake, i) => ({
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
    }));
    // The log may still have to load: in a tree-3 course the setting is asked for again right at the write.
    await (simple ? appendCheckpointsReached(reached, () => !settingLost(setting, lang), versions) : appendCheckpointsReached(reached));
    snapshot = await loadEventLog();
    pending = [];
  }

  const grants = earnedGrants(snapshot, lang, epoch);
  const access = new Set<LakeUnlock>(grants);
  for (const lake of pending) for (const unlock of lake.unlocks) access.add(unlock);
  const rewards = new Map<number, LakeReward>();
  for (const reward of ownRewards(snapshot).values()) {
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
  return { mode: "lakes", schedule, n, access, rewards, unseen, next: nextLake(schedule, n, access), legacyCards, epoch, tree3: simple };
}
