import { PRACTICE_NOTE } from "./learnerTerms";
/**
 * The ordinary session end under lakes (next build; frame 3e, tokens-v4 §3
 * "Session end dock" and §7): where the learner stands between two lakes,
 * what the next lake opens, the line under the title, and when the end hands
 * over to the lake moment. Pure: it reads a lake evaluation and the lesson's
 * word counts, never the event log.
 */
import type { LakeStateResult } from "./lakeEvaluation";
import { nextLakeMoment } from "./lakeMoment";
import type { Lake, LakeFeature } from "./lakeSchedule";

/** A lesson's words: how many are known of how many active. */
export interface LessonWordProgress {
  readonly known: number;
  readonly active: number;
}

/** The steps between two lakes, as LessonSteps draws them. */
export interface SessionEndSteps {
  /** Lessons from the last lake (or the trailhead) to the next. */
  readonly total: number;
  /** Lessons completed since the last lake. */
  readonly done: number;
  /**
   * How far into the current lesson, 0..1. A completed lesson is already
   * counted in `done`, so it adds nothing here.
   */
  readonly current: number;
  /** Before lake 1 the strip starts at the trailhead, which has no lake. */
  readonly start: "lake" | "trailhead";
  /** The next lake. */
  readonly lake: Lake;
  readonly lessonsRemaining: number;
  /** The strip's text alternative: "3 of 5 lessons to lake 2". */
  readonly label: string;
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/**
 * The steps to the next lake: `total` is the next lake's `at` less the
 * previous lake's (0 before lake 1), and `done` is n less the previous `at`.
 * Null when there is no next lake to walk to: lakes off or failing closed, or
 * the course's last lake behind the learner.
 */
export function sessionEndSteps(
  lakes: Pick<LakeStateResult, "mode" | "schedule" | "n" | "next"> | null,
  lesson: LessonWordProgress | null
): SessionEndSteps | null {
  if (!lakes || lakes.mode !== "lakes" || !lakes.schedule || !lakes.next) return null;
  const { schedule, n, next } = lakes;
  const position = schedule.lakes.findIndex((lake) => lake.index === next.lake.index);
  const previous = position > 0 ? schedule.lakes[position - 1] : null;
  const prevAt = previous?.at ?? 0;
  const total = Math.max(1, next.lake.at - prevAt);
  const done = Math.min(total, Math.max(0, n - prevAt));
  const complete = lesson !== null && lesson.active > 0 && lesson.known >= lesson.active;
  const current =
    lesson === null || complete || lesson.active <= 0 || done >= total
      ? 0
      : Math.min(1, Math.max(0, lesson.known / lesson.active));
  return {
    total,
    done,
    current,
    start: previous ? "lake" : "trailhead",
    lake: next.lake,
    lessonsRemaining: next.lessonsRemaining,
    label: `${done} of ${total} ${plural(total, "lesson", "lessons")} to checkpoint ${next.lake.index}`,
  };
}

const FEATURE_NAMES: Readonly<Record<LakeFeature, string>> = {
  "feature:grammar": "Grammar",
  "feature:sentences": "Sentences",
  "feature:reader": "Reader",
};

/**
 * What a lake opens, by name: features by their title, pathways by their
 * course-gating label. An unlock without a name is left out, never shown as
 * an id. A reward lake opens nothing new.
 */
export function lakeUnlockNames(lake: Pick<Lake, "unlocks">, pathwayLabels: ReadonlyMap<string, string>): string[] {
  const names: string[] = [];
  for (const unlock of lake.unlocks) {
    const name = unlock.startsWith("pathway:")
      ? pathwayLabels.get(unlock.slice("pathway:".length))
      : FEATURE_NAMES[unlock as LakeFeature];
    if (name) names.push(name);
  }
  return names;
}

/** "3 lessons to the lake". */
export function lakeDistanceCopy(lessonsRemaining: number): string {
  return `${lessonsRemaining} ${plural(lessonsRemaining, "lesson", "lessons")} to the checkpoint`;
}

/** "Grammar opens", "Grammar and Sentences open"; null when nothing opens. */
export function lakeOpensCopy(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${list} ${names.length === 1 ? "opens" : "open"}`;
}

/** "12 of 18 words". */
export function lessonWordsCopy(progress: LessonWordProgress): string {
  return `${progress.known} of ${progress.active} ${plural(progress.active, "word", "words")}`;
}

const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** A count in running text: words up to ten, figures above. */
export function countCopy(count: number, capital = false): string {
  const word = Number.isInteger(count) && count >= 0 && count <= 10 ? NUMBER_WORDS[count] : String(count);
  return capital ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/** What a session did, for the line under the title. */
export interface SessionEndCounts {
  /** New words started (graduated) in the session. */
  readonly learned: number;
  /** New words the learner marked "already knew". */
  readonly knew: number;
  /** Words reviewed (or practised). */
  readonly reviewed: number;
  /** Not only words were reviewed. */
  readonly items?: true;
  /** Library practice: nothing is scheduled. */
  readonly practice: boolean;
  /** One set of a lesson, not the whole session. */
  readonly set?: true;
}

export function sessionEndNote(counts: SessionEndCounts): string | null {
  return counts.practice ? PRACTICE_NOTE : null;
}

export function sessionEndHeading(counts: SessionEndCounts): string {
  const { learned, knew, reviewed } = counts;
  if (counts.practice) {
    return reviewed > 0
      ? `${countCopy(reviewed, true)} ${plural(reviewed, "word", "words")} practised`
      : "Practice complete";
  }
  if (learned > 0 && reviewed > 0) {
    return `${countCopy(learned, true)} new ${plural(learned, "word", "words")} and ${countCopy(reviewed)} reviewed`;
  }
  if (learned > 0) return `${countCopy(learned, true)} new ${plural(learned, "word", "words")}`;
  if (reviewed > 0) {
    const [one, many] = counts.items ? ["item", "items"] : ["word", "words"];
    return `${countCopy(reviewed, true)} ${plural(reviewed, one, many)} reviewed`;
  }
  if (knew > 0) return `${countCopy(knew, true)} ${plural(knew, "word", "words")} you already knew`;
  return counts.set ? "Set complete" : "Session complete";
}

/**
 * The handoff guard: the session end gives way to the lake moment only for a
 * lake recorded during this session, one unseen now that was not unseen when
 * the session started. A lake left unseen from before (another device's, or
 * one the learner walked past) never takes over an ordinary session end, and
 * an unknown start never does either.
 */
export function lakeHandoffDue(
  lakes: Pick<LakeStateResult, "mode" | "schedule" | "unseen" | "rewards"> | null,
  unseenAtStart: ReadonlySet<string> | null,
  deviceId: string
): boolean {
  if (!lakes || unseenAtStart === null) return false;
  if (!lakes.unseen.some((reward) => !unseenAtStart.has(reward.key))) return false;
  return nextLakeMoment(lakes, deviceId) !== null;
}
