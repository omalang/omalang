/**
 * Lakeland Home (next build): what Home says about lakes, and the "New" marks
 * on its Grammar and Sentences rows. Pure, apart from the acknowledgements,
 * which go through the Storage they are given.
 *
 * Every count here comes from the lake evaluation; nothing is invented.
 */
import type { LakeStateResult } from "./lakeEvaluation";
import type { LakeMomentView } from "./lakeMoment";
import { promisedLake, type LakeContent } from "./lakePromises";
import type { Lake, LakeFeature, LakeUnlock } from "./lakeSchedule";
import type { LakeReward } from "./lakeState";
import { accountOwnedStorageKey } from "./localNamespace";

/** "1 lesson", "4 lessons". */
export function countOf(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Learn 10 new words"; "Learn 1 new word". */
export function learnLabel(words: number): string {
  return `Learn ${countOf(words, "new word", "new words")}`;
}

/** "8 reviews due"; "1 review due". */
export function reviewsDueLabel(due: number): string {
  return `${countOf(due, "review", "reviews")} due`;
}

/**
 * An unlock's name in running text: Grammar, Sentences, the Reader, or the
 * pathway's label. Null for an unlock the tree can't name.
 */
export function unlockName(unlock: LakeUnlock | string, pathwayLabels: ReadonlyMap<string, string>): string | null {
  if (unlock === "feature:grammar") return "Grammar";
  if (unlock === "feature:sentences") return "Sentences";
  if (unlock === "feature:reader") return "the Reader";
  if (unlock.startsWith("pathway:")) return pathwayLabels.get(unlock.slice("pathway:".length)) ?? null;
  return null;
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export interface NextLakeLine {
  /** "4 lessons to the next lake" (lake-blue text). */
  readonly remaining: string;
  /** "Grammar opens"; null for a reward lake, which opens nothing new. */
  readonly opens: string | null;
  /** The lake as the line promises it, for its emblem. */
  readonly lake: Lake;
  /**
   * What the lake opens is still being read: the line says only the distance
   * and keeps its emblem's place, so nothing below it moves when it lands.
   */
  readonly pending: boolean;
}

/**
 * The line under Home's next step: how far the next lake is and what it
 * opens, naming only unlocks with something to open in this language (Paja
 * 521: Swedish lake 1 opens Grammar, which has no topic yet, so its line is
 * "5 lessons to the next lake"). Null when no lake is ahead (lakes off, failed
 * closed, or past the final lake); `pending` while the content it would name
 * is still being read.
 */
export function nextLakeLine(
  next: LakeStateResult["next"] | undefined,
  pathwayLabels: ReadonlyMap<string, string>,
  content: LakeContent
): NextLakeLine | null {
  if (!next || next.lessonsRemaining < 1) return null;
  const remaining = `${countOf(next.lessonsRemaining, "lesson", "lessons")} to the next checkpoint`;
  const lake = promisedLake(next.lake, content);
  if (!lake) return { remaining, opens: null, lake: next.lake, pending: true };
  const names = lake.unlocks
    .map((unlock) => unlockName(unlock, pathwayLabels))
    .filter((name): name is string => name !== null);
  return {
    remaining,
    opens: names.length === 0 ? null : `${joinNames(names)} ${names.length === 1 ? "opens" : "open"}`,
    lake,
    pending: false,
  };
}

/**
 * The "lake reached" card at the top of Home: it leads to the lake moment,
 * which shows what opened, or, when nothing did (a reward lake, or one whose
 * pathway was open already), the words.
 */
export function lakeReachedCopy(view: Pick<LakeMomentView, "lakeIndex" | "otherDevice" | "unlocks">): { title: string; action: string } {
  return {
    title: `You reached checkpoint ${view.lakeIndex}${view.otherDevice ? " on another device" : ""}`,
    action: view.unlocks.length > 0 ? "See what opened" : "See your words",
  };
}

// ── "New" on the Grammar and Sentences rows ─────────────────────────────────
// A row says "New" once per unlock, until the learner opens it. The unlock is
// the lake that granted the feature (its lake key carries the language, the
// progress epoch and the schedule), so a fresh start that reaches the lake
// again says "New" again.

/** The features that have a Home row. The Reader has its tab instead. */
export type HomeRowFeature = Extract<LakeFeature, "feature:grammar" | "feature:sentences">;

const ACKNOWLEDGED_KEY = "polku-home-unlock-seen";

/** Account-owned, per language. */
export function acknowledgedStorageKey(lang: string): string {
  return accountOwnedStorageKey(`${ACKNOWLEDGED_KEY}:${lang}`);
}

/**
 * The lake that granted a feature under this schedule: its key, or null when
 * no stored lake of this schedule did (lakes off, owner mode, or a grant from
 * an earlier tree, which is not new any more).
 */
export function grantingLakeKey(rewards: ReadonlyMap<number, LakeReward>, feature: LakeFeature): string | null {
  let first: LakeReward | null = null;
  for (const reward of rewards.values()) {
    if (!reward.event.unlocks.includes(feature)) continue;
    if (!first || reward.event.lake_index < first.event.lake_index) first = reward;
  }
  return first?.key ?? null;
}

export type Acknowledged = Readonly<Partial<Record<HomeRowFeature, string>>>;

/**
 * The lake key each row was last opened for. Null when storage can't be read:
 * a mark the learner could never clear is worse than none.
 */
export function readAcknowledged(storage: Pick<Storage, "getItem"> | null | undefined, lang: string): Acknowledged | null {
  if (!storage) return null;
  try {
    const value: unknown = JSON.parse(storage.getItem(acknowledgedStorageKey(lang)) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const record = value as Record<string, unknown>;
    const acknowledged: Partial<Record<HomeRowFeature, string>> = {};
    for (const feature of ["feature:grammar", "feature:sentences"] as const) {
      if (typeof record[feature] === "string") acknowledged[feature] = record[feature] as string;
    }
    return acknowledged;
  } catch {
    return null;
  }
}

/** Record that the learner opened a row for the lake that granted it. */
export function acknowledgeUnlock(
  storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
  lang: string,
  feature: HomeRowFeature,
  lakeKey: string
): Acknowledged | null {
  const current = readAcknowledged(storage, lang);
  if (!storage || current === null) return current;
  const next = { ...current, [feature]: lakeKey };
  try {
    storage.setItem(acknowledgedStorageKey(lang), JSON.stringify(next));
  } catch {
    // A highlight only: the row still opens.
  }
  return next;
}

/** Whether a row says "New": its unlock is known and not yet opened. */
export function isUnlockNew(acknowledged: Acknowledged | null, feature: HomeRowFeature, lakeKey: string | null): boolean {
  return lakeKey !== null && acknowledged !== null && acknowledged[feature] !== lakeKey;
}
