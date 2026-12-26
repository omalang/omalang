/**
 * Lake checkpoints: the state.
 * Pure reducers over the event log; no I/O.
 *
 * - n: distinct lessons completed since the last progress reset.
 * - E (lakesDue / pendingLakes): the lakes due at n, and those not yet
 *   recorded under this schedule. Recording maps them by unlock id, so an
 *   unlock already granted is never rewarded twice.
 * - G (earnedGrants): the union of `unlocks` in this epoch's
 *   checkpoint_reached events. Pathways the unlock cascade (r3.7) opened
 *   before the learner's first lake also stay granted.
 * - R (storedRewards): per lake, the first writer's event and its full word
 *   list.
 * - P (seenLakeKeys): the lakes some device has shown.
 *
 * Access is G plus the unlocks of lakes due but not yet recorded, so it never
 * waits on recording, and never on the moment being seen (§4).
 */
import type { PatternCompletionEvidence } from "./guidedRuntime";
import type { ContentIndex } from "./content";
import type { CourseStateSummary } from "./courseState";
import type {
  CheckpointReachedEvent,
  CheckpointSeenEvent,
  CheckpointWordsEvent,
  EventLogSnapshot,
  PathwayUnlockEvent,
} from "./events";
import type { Lake, LakeSchedule, LakeUnlock } from "./lakeSchedule";

/** `${lang}|${reset_epoch}|${schedule_id}|${lake_index}` (§5.2). */
export function lakeKey(lang: string, epoch: string, scheduleId: string, index: number): string {
  return `${lang}|${epoch}|${scheduleId}|${index}`;
}

const byTsThenId = (a: { ts: string; id: string }, b: { ts: string; id: string }) =>
  a.ts !== b.ts ? (a.ts < b.ts ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * n: lessons (path, bonus and supplemental) whose active words are all past
 * New. A lesson with no active words doesn't count, so hiding reported cards
 * never completes a lesson on its own.
 */
export function completedLessonCount(summary: Pick<CourseStateSummary, "byLesson">, index: ContentIndex, evidence?: PatternCompletionEvidence): number {
  return completedLessons(summary,index,evidence).size;
}
/** `wordsOnly`: the learner keeps grammar separate (grammarSeparate.ts), so a lesson is finished on its words and needs no Pattern evidence. */
export function completedLessons(summary: Pick<CourseStateSummary, "byLesson">, index: ContentIndex, evidence?: PatternCompletionEvidence, wordsOnly = false) {
  const completed = new Set<string>();
  for (const lesson of [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])]) {
    if (!wordsOnly && index.library_tree?.schema_version===3 && lesson.required_patterns?.length) {
      const points=evidence?.completed.get(lesson.id);
      if (!points || evidence?.index!==index ||
        ("derivationRevision" in summary && summary.derivationRevision!==evidence.revision)) throw Error("Missing Pattern evidence");
      if (!lesson.required_patterns.every(id=>points.has(id))) continue;
    }
    const state = summary.byLesson.get(lesson.id);
    if (state && state.activeWordCount > 0 && state.knownCount >= state.activeWordCount) completed.add(lesson.id);
  }
  return completed;
}

/**
 * n as §1 defines it, monotone within a reset epoch: never below the n at
 * which this epoch's lakes were recorded, on any device. The live count can
 * fall (Undo on "I already know this word" reopens a lesson), and a lake
 * reached must stay reached: its lessons don't come back as still to do.
 */
export function lakeLessonCount(
  live: number,
  snapshot: Pick<EventLogSnapshot, "checkpointsReached">,
  lang: string,
  epoch: string
): number {
  let n = live;
  for (const ev of reachedInEpoch(snapshot.checkpointsReached, lang, epoch)) if (ev.n > n) n = ev.n;
  return n;
}

/**
 * The log with only the checkpoints recorded in these content versions, for a count that must not take over those of
 * a course it can't be compared with. Without versions, the log itself.
 */
export function checkpointsOfVersions<T extends Pick<EventLogSnapshot, "checkpointsReached">>(
  snapshot: T,
  versions: ReadonlySet<string> | undefined
): T {
  return versions
    ? { ...snapshot, checkpointsReached: snapshot.checkpointsReached.filter((ev) => versions.has(ev.content_version)) }
    : snapshot;
}

/** E: the lakes due at n. */
export function lakesDue(schedule: LakeSchedule, n: number): Lake[] {
  return schedule.lakes.filter((lake) => lake.at <= n);
}

/**
 * The first lake still ahead, and how many lessons away it is. With `open`
 * (Access), its unlocks are only those not open yet: a pathway the old
 * unlock cascade opened is not announced again as opening there.
 */
export function nextLake(
  schedule: LakeSchedule,
  n: number,
  open?: ReadonlySet<LakeUnlock>
): { lake: Lake; lessonsRemaining: number } | null {
  const lake = schedule.lakes.find((candidate) => candidate.at > n);
  if (!lake) return null;
  const unlocks = open ? lake.unlocks.filter((unlock) => !open.has(unlock)) : lake.unlocks;
  return { lake: unlocks.length === lake.unlocks.length ? lake : { ...lake, unlocks }, lessonsRemaining: lake.at - n };
}

function reachedInEpoch(events: readonly CheckpointReachedEvent[], lang: string, epoch: string): CheckpointReachedEvent[] {
  return events.filter((ev) => ev.lang === lang && ev.reset_epoch === epoch);
}

export interface LakeReward {
  readonly key: string;
  /** The first writer's event (§5.2): its reward is the lake's reward. */
  readonly event: CheckpointReachedEvent;
  /** Its words, with any checkpoint_words parts it wrote. */
  readonly words: readonly string[];
}

/** R: per lake key in this epoch, the first writer's reward. */
export function storedRewards(
  snapshot: Pick<EventLogSnapshot, "checkpointsReached" | "checkpointWords">,
  lang: string,
  epoch: string
): Map<string, LakeReward> {
  const first = new Map<string, CheckpointReachedEvent>();
  for (const ev of reachedInEpoch(snapshot.checkpointsReached, lang, epoch)) {
    const held = first.get(ev.lake_key);
    if (!held || byTsThenId(ev, held) < 0) first.set(ev.lake_key, ev);
  }
  const parts = new Map<string, CheckpointWordsEvent[]>();
  for (const part of snapshot.checkpointWords) {
    const list = parts.get(part.reached_id) ?? [];
    list.push(part);
    parts.set(part.reached_id, list);
  }
  const rewards = new Map<string, LakeReward>();
  for (const [key, event] of first) {
    const more = (parts.get(event.id) ?? []).sort((a, b) => a.part - b.part).flatMap((part) => part.words);
    rewards.set(key, { key, event, words: [...event.words, ...more] });
  }
  return rewards;
}

/**
 * G: every unlock recorded at a lake in this epoch, on any device and under
 * any schedule. Pathways the r3.7 cascade opened (frontier unlocks, in this
 * epoch) also stay granted, but only those from before the learner's first
 * lake. After that, only lakes open pathways, and an old client's unlocks are
 * ignored (§5.4).
 */
export function earnedGrants(
  snapshot: Pick<EventLogSnapshot, "checkpointsReached" | "pathwayUnlocks">,
  lang: string,
  epoch: string
): Set<LakeUnlock> {
  const reached = reachedInEpoch(snapshot.checkpointsReached, lang, epoch);
  const grants = new Set<LakeUnlock>();
  for (const ev of reached) for (const unlock of ev.unlocks) grants.add(unlock as LakeUnlock);
  const firstLake = firstLakeAt(snapshot, lang, epoch);
  for (const ev of snapshot.pathwayUnlocks as readonly PathwayUnlockEvent[]) {
    if (ev.lang !== lang || ev.source === "rollout" || ev.ts < epoch) continue;
    if (firstLake !== null && ev.ts >= firstLake) continue;
    grants.add(`pathway:${ev.pathway_id}`);
  }
  return grants;
}

/** P: lake keys some device has shown, in this language and epoch. */
export function seenLakeKeys(seen: readonly CheckpointSeenEvent[], lang: string, epoch: string): Set<string> {
  const prefix = `${lang}|${epoch}|`;
  return new Set(seen.filter((ev) => ev.lang === lang && ev.lake_key.startsWith(prefix)).map((ev) => ev.lake_key));
}

export interface PendingLake {
  readonly lake: Lake;
  readonly key: string;
  /** Its unlocks not yet granted; empty makes it a reward lake. */
  readonly unlocks: readonly LakeUnlock[];
}

/**
 * The lakes due at n with no stored reward under this schedule, in order,
 * each carrying only the unlocks not yet granted. After a tree change, a
 * learner already past new lakes gets them all at once (one combined lake),
 * and no unlock is rewarded twice.
 */
export function pendingLakes(input: {
  schedule: LakeSchedule;
  n: number;
  grants: ReadonlySet<LakeUnlock>;
  rewards: ReadonlyMap<string, LakeReward>;
  lang: string;
  epoch: string;
}): PendingLake[] {
  const granted = new Set(input.grants);
  const pending: PendingLake[] = [];
  for (const lake of lakesDue(input.schedule, input.n)) {
    const key = lakeKey(input.lang, input.epoch, input.schedule.schedule_id, lake.index);
    if (input.rewards.has(key)) continue;
    const unlocks = lake.unlocks.filter((unlock) => !granted.has(unlock));
    for (const unlock of unlocks) granted.add(unlock);
    pending.push({ lake, key, unlocks });
  }
  return pending;
}

/**
 * When each card was first learned in this epoch: its first flashcard review
 * or "already knew". Cloze lanes review sentence items, not cards, so they
 * don't count. Only cards the summary still counts as past New are kept.
 */
export function learnedSince(
  snapshot: Pick<EventLogSnapshot, "reviews" | "markKnown">,
  summary: Pick<CourseStateSummary, "byNid">,
  lang: string,
  epoch: string
): Map<string, string> {
  const first = new Map<string, string>();
  const note = (concept: string, ts: string) => {
    const held = first.get(concept);
    if (held === undefined || ts < held) first.set(concept, ts);
  };
  for (const ev of snapshot.reviews) {
    if (ev.lang !== lang || ev.ts < epoch || ev.mode === "cloze_typed" || ev.mode === "cloze_mc") continue;
    note(ev.concept, ev.ts);
  }
  for (const ev of snapshot.markKnown) {
    if (ev.lang !== lang || ev.ts < epoch) continue;
    note(ev.concept, ev.ts);
  }
  for (const concept of [...first.keys()]) {
    const state = summary.byNid.get(concept);
    if (state === undefined || state === "new") first.delete(concept);
  }
  return first;
}

/** When this epoch's first lake was recorded, on any device; null before it. */
export function firstLakeAt(
  snapshot: Pick<EventLogSnapshot, "checkpointsReached">,
  lang: string,
  epoch: string
): string | null {
  return reachedInEpoch(snapshot.checkpointsReached, lang, epoch)
    .reduce<string | null>((min, ev) => (min === null || ev.ts < min ? ev.ts : min), null);
}

/**
 * Cards learned before this epoch's first lake: history from before lakes
 * existed for this learner. Only it can keep a lesson of a closed pathway
 * open (lakeGating). Before the first lake there is none.
 */
export function learnedBeforeLakes(learned: ReadonlyMap<string, string>, firstLake: string | null): Set<string> {
  const cards = new Set<string>();
  if (firstLake === null) return cards;
  for (const [card, ts] of learned) if (ts < firstLake) cards.add(card);
  return cards;
}

/** Every card a stored lake has shown in this epoch: the learned set as of
 *  the last lake (§3.1). */
export function rewardedWords(rewards: ReadonlyMap<string, LakeReward>): Set<string> {
  const words = new Set<string>();
  for (const reward of rewards.values()) for (const word of reward.words) words.add(word);
  return words;
}

/**
 * Cards learned but not yet shown at a lake, in learning order: the words of
 * the next lake. Taking what no lake has shown, rather than what was learned
 * after the last lake's timestamp, lets a card whose events synced late from
 * another device still reach the next lake instead of none.
 */
export function unrewardedWords(learned: ReadonlyMap<string, string>, rewarded: ReadonlySet<string>): string[] {
  return [...learned]
    .filter(([concept]) => !rewarded.has(concept))
    .sort(([a, at], [b, bt]) => (at !== bt ? (at < bt ? -1 : 1) : a < b ? -1 : a > b ? 1 : 0))
    .map(([concept]) => concept);
}

/**
 * The sentence pool's word set between lakes (§3.1): the words shown at this
 * epoch's lakes, so the pool grows only at a lake. Null before the first lake.
 */
export function lakeWordSnapshot(
  snapshot: Pick<EventLogSnapshot, "checkpointsReached" | "checkpointWords">,
  lang: string,
  epoch: string
): Set<string> | null {
  const rewards = storedRewards(snapshot, lang, epoch);
  return rewards.size === 0 ? null : rewardedWords(rewards);
}

/** A short digest of the learned set: its size and a hash of its sorted ids. */
export function learnedDigest(cards: Iterable<string>): string {
  const sorted = [...cards].sort();
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(sorted.join("\n"))) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return `${sorted.length}:${hash.toString(16).padStart(8, "0")}`;
}

export function currentScheduleCount(highWater:number, total:number, completed:number, finalRecorded:boolean) {
  if (total<1 || completed>total) throw Error("Inconsistent lesson total");
  return finalRecorded || completed===total ? total : Math.min(total-1,highWater);
}
