import { introducedCopy, wordsCopy } from "./learnerTerms";
/**
 * The trail with its lakes (lakes + new look, frame 3m) and the pathway
 * screen's header (frame 3l). Pure: no I/O.
 *
 * Where the lakes go. A lake is reached by n, the number of distinct lessons
 * completed of any kind: Foundations, pathway or bonus.
 * The design draws lake 2, then "Essentials 11, 12, 13", then lake 3, because
 * its learner followed one walk in order, so walk position and n agree. With
 * real data they don't: n also counts pathway and bonus lessons, and lessons
 * whose words were all learned elsewhere. A lake pinned to a walk position
 * would sit after lessons the learner never did, or before ones done long ago.
 * So the trail is the learner's own sequence of lessons:
 *
 * - lake k sits after the learner's `at`-th completed lesson;
 * - the stretch starts at the last lake reached and names the lessons
 *   completed since, in the order they were completed;
 * - then the current lesson (Home's suggestion) and one unnamed step per
 *   further lesson to the next lake, so the steps drawn always match
 *   "N lessons to the lake", whichever lessons they turn out to be.
 */
import type { Lake, LakeFeature, LakeSchedule, LakeUnlock } from "./lakeSchedule";
import type { ProgressLabelCounts } from "./progressPresentation";

const FEATURE_NAMES: Readonly<Record<LakeFeature, string>> = {
  "feature:grammar": "Grammar",
  "feature:sentences": "Sentences",
  "feature:reader": "Reader",
};

/** What an unlock is called: a feature, or a pathway by its label. */
export function lakeUnlockName(unlock: LakeUnlock, pathwayLabels: ReadonlyMap<string, string>): string {
  if (unlock in FEATURE_NAMES) return FEATURE_NAMES[unlock as LakeFeature];
  const id = unlock.slice("pathway:".length);
  return pathwayLabels.get(id) ?? id;
}

/** How n counts a lesson (lakeState.completedLessonCount). */
export interface LessonCompletionState {
  readonly activeWordCount: number;
  readonly knownCount: number;
}

export function isLessonCompleted(state: LessonCompletionState | undefined): boolean {
  return state !== undefined && state.activeWordCount > 0 && state.knownCount >= state.activeWordCount;
}

/**
 * Done, on a pathway screen: every active word learned, or none left to learn
 * (as gating's fronts see it). A lesson whose progress is unknown is not
 * claimed as done.
 */
export function isLessonDone(state: LessonCompletionState | undefined): boolean {
  return state !== undefined && state.knownCount >= state.activeWordCount;
}

/**
 * Ticked on a pathway screen, and counted in its title and on the Trail's row: the course's completed lessons where it
 * names them (CourseGatingState.completedLessonIds: words and Patterns both done), else isLessonDone.
 */
export function isLessonTicked(
  lessonId: string,
  state: LessonCompletionState | undefined,
  completedLessonIds: ReadonlySet<string> | undefined
): boolean {
  return completedLessonIds ? completedLessonIds.has(lessonId) : isLessonDone(state);
}

/** The words line of a lesson with only its Patterns left. */
export const GRAMMAR_LEFT_LINE = "All words known · grammar to learn";

/**
 * The lesson the learner is on. A lesson whose place an active, unclosed play-order checkpoint
 * keeps (Done with only Patterns left, every word learned) counts as current, not done, ahead of Home's suggestion:
 * the trail's step and Home's learn control then open its learn launch, which resumes the kept place. The
 * screens read the kept place with loadKeptLesson (lib/keptPlace.ts), which also checks that the row is not closed.
 */
export function currentLesson<T>(suggested: T | null, keptPlace: T | null | undefined): T | null {
  return keptPlace ?? suggested;
}

/**
 * The lessons n counts, in the order they were completed: a lesson completes
 * when the last of its active words is first learned. Ties (one word
 * completing two lessons) keep the course order.
 */
export function lessonsInCompletionOrder(input: {
  /** Path, bonus and supplemental lessons. */
  readonly lessons: Iterable<{ readonly id: string; readonly order: number; readonly seq: number }>;
  readonly byLesson: ReadonlyMap<string, LessonCompletionState>;
  readonly activeNidsByLesson: ReadonlyMap<string, ReadonlySet<string>>;
  /** Card id -> when it was first learned (lakeState.learnedSince). */
  readonly learned: ReadonlyMap<string, string>;
  /** The course's completed lessons where it names them (isLessonTicked); without them, words alone decide. */
  readonly completedLessonIds?: ReadonlySet<string>;
}): string[] {
  const done: { id: string; at: string; order: number; seq: number }[] = [];
  for (const lesson of input.lessons) {
    if (!(input.completedLessonIds ? input.completedLessonIds.has(lesson.id) : isLessonCompleted(input.byLesson.get(lesson.id)))) continue;
    let at = "";
    for (const card of input.activeNidsByLesson.get(lesson.id) ?? []) {
      const ts = input.learned.get(card);
      if (ts !== undefined && ts > at) at = ts;
    }
    done.push({ id: lesson.id, at, order: lesson.order, seq: lesson.seq });
  }
  done.sort((a, b) =>
    a.at !== b.at ? (a.at < b.at ? -1 : 1)
    : a.order - b.order || a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  return done.map((lesson) => lesson.id);
}

export interface LakeTrail {
  /** Lessons completed: the lakes' counter. */
  readonly n: number;
  /** Every lake reached (n >= at), in order. */
  readonly reached: readonly Lake[];
  /** The last lake reached: the stretch starts there. */
  readonly last: Lake | null;
  /** How many lessons were completed since the last lake (from n alone). */
  readonly since: number;
  /**
   * Those lessons by id, oldest first, as far as the completion order names
   * them: fewer than `since` while it lags n or can't be read.
   */
  readonly done: readonly string[];
  /** The lesson the learner is on: Home's suggestion. */
  readonly current: string | null;
  /** Unnamed steps after the current lesson, before the next lake. */
  readonly ahead: number;
  readonly next: { readonly lake: Lake; readonly lessonsRemaining: number } | null;
  /** The lake after the next one, drawn small. */
  readonly later: Lake | null;
}

/** The most steps drawn on either side of the current lesson; a schedule's gaps are 5 or 10. */
export const MAX_STEPS = 24;

export function lakeTrail(input: {
  readonly schedule: Pick<LakeSchedule, "lakes">;
  readonly n: number;
  /** The completed lessons in completion order (lessonsInCompletionOrder). */
  readonly completed: readonly string[];
  /** Home's suggested lesson; null when nothing can be started. */
  readonly current: string | null;
  /** A lesson whose place a play-order checkpoint keeps (currentLesson): the current lesson, never a done step. */
  readonly keptPlace?: string | null;
}): LakeTrail {
  const { schedule, n } = input;
  const reached = schedule.lakes.filter((lake) => lake.at <= n);
  const last = reached[reached.length - 1] ?? null;
  const nextLake = schedule.lakes.find((lake) => lake.at > n) ?? null;
  const next = nextLake ? { lake: nextLake, lessonsRemaining: nextLake.at - n } : null;
  const later = nextLake ? schedule.lakes.find((lake) => lake.at > nextLake.at) ?? null : null;
  // The n-th completed lesson is completed[n - 1], so those since lake k are
  // completed[at .. n - 1]. The current lesson is never complete.
  const current = currentLesson(input.current, input.keptPlace);
  const counted = Math.min(MAX_STEPS, Math.max(0, n - (last?.at ?? 0)));
  // A kept place that n counts is drawn as the current step, not as a step done: one step fewer behind, one more ahead.
  const kept = current !== null && current === input.keptPlace && input.completed.slice(n - counted, n).includes(current) ? 1 : 0;
  const since = counted - kept;
  const done = input.completed.slice(n - counted, n).filter((id) => id !== current);
  const ahead = next ? Math.min(MAX_STEPS, Math.max(0, next.lessonsRemaining - (current ? 1 : 0) + kept)) : 0;
  return { n, reached, last, since, done, current, ahead, next, later };
}

const lessons = (count: number) => `${count} ${count === 1 ? "lesson" : "lessons"}`;
/** "20 words". */
export const wordCount = (count: number) => `${count} ${count === 1 ? "word" : "words"}`;

/**
 * A lesson's words: "6 of 20 words" once begun, else "20 words". Without
 * progress, the lesson's own word count.
 */
export function lessonWordsLine(state: LessonCompletionState | undefined, memberCount: number): string {
  if (!state) return wordCount(memberCount);
  return state.knownCount > 0 ? `${state.knownCount} of ${wordCount(state.activeWordCount)}` : wordCount(state.activeWordCount);
}

export interface LessonLabelState {
  readonly activeWordCount: number;
  readonly labelCounts: ProgressLabelCounts;
}

/** Words the learner marked, by their ruled label ("Already knew"): counted beside "known", never added to it. */
export const alreadyKnewPart = (count: number): string[] => (count > 0 ? [`${count.toLocaleString("en-US")} already knew`] : []);

/**
 * A lesson's words by label: '6 of 20 known · 3 learning · 1 already knew' once begun, else '20 words'.
 * A part that is zero is left out.
 */
export function lessonLabelLine(state: LessonLabelState | undefined, memberCount: number): string {
  if (!state) return wordCount(memberCount);
  const { known, learning, alreadyKnew } = state.labelCounts;
  const parts = [
    ...(known > 0 ? [`${known} of ${state.activeWordCount} known`] : []),
    ...(learning > 0 ? [`${learning} learning`] : []),
    ...alreadyKnewPart(alreadyKnew),
  ];
  return parts.length > 0 ? parts.join(" · ") : wordCount(state.activeWordCount);
}

/** A course's words in one line: the first of known and learning that isn't zero, then the marked ones. */
export function courseLabelLine({ known, learning, alreadyKnew }: ProgressLabelCounts): string {
  const lead = known > 0 ? [`${known.toLocaleString("en-US")} known`]
    : learning > 0 ? [`${learning.toLocaleString("en-US")} learning`]
    : [];
  return [...lead, ...alreadyKnewPart(alreadyKnew)].join(" · ") || "0 known";
}

/** The current lesson on the trail uses Home’s Introduced count. */
export function lessonProgressCue(state: LessonCompletionState | undefined, memberCount: number): string {
  const active = state ? state.activeWordCount : memberCount;
  const known = state ? state.knownCount : 0;
  return known > 0 ? introducedCopy(known, active) : wordsCopy(active);
}

/** The trail's subtitle: "12 lessons done · lake 2 reached". */
export const TRAIL_NONE_DONE = "No lessons done yet";
export function trailSubtitle(trail: Pick<LakeTrail, "n" | "last">): string {
  if (trail.n === 0) return TRAIL_NONE_DONE;
  const done = `${lessons(trail.n)} done`;
  return trail.last ? `${done} · checkpoint ${trail.last.index} reached` : done;
}

/** "3 lessons to the lake". */
export function lessonsToTheLake(remaining: number): string {
  return `${lessons(remaining)} to the checkpoint`;
}

/** Names of what lakes open, joined for a sentence: "Grammar and Sentences". */
export function unlockNames(unlocks: readonly LakeUnlock[], name: (unlock: LakeUnlock) => string): string {
  const names = unlocks.map(name);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** A reached lake's line: "10 lessons · Sentences opened", or "70 lessons". */
export function reachedLakeLine(at: number, unlocks: readonly LakeUnlock[], name: (unlock: LakeUnlock) => string): string {
  return unlocks.length > 0 ? `${lessons(at)} · ${unlockNames(unlocks, name)} opened` : lessons(at);
}

/** The small lake after the next: "Lake 4 · at 20 lessons". */
export function laterLakeLine(lake: Pick<Lake, "index" | "at">): string {
  return `Checkpoint ${lake.index} · at ${lessons(lake.at)}`;
}

export interface PathwayProgress {
  /** Walk lessons complete (gating's view, as the front uses it). */
  readonly completed: number;
  readonly total: number;
  /** The next lesson: the gating front, with its 1-based walk position. */
  readonly next: { readonly lessonId: string; readonly position: number } | null;
}

/** The pathway screen's counts. */
export function pathwayProgress(
  walk: readonly string[],
  complete: (lessonId: string) => boolean,
  front: string | null
): PathwayProgress {
  const position = front === null ? -1 : walk.indexOf(front);
  return {
    completed: walk.filter(complete).length,
    total: walk.length,
    next: position < 0 ? null : { lessonId: walk[position], position: position + 1 },
  };
}

/** "Work & Working Life: 15 of 120 lessons"; the count never breaks across lines. */
export function pathwayTitle(label: string, progress: Pick<PathwayProgress, "completed" | "total">): string {
  return `${label}: ${progress.completed}\u00a0of\u00a0${progress.total}\u00a0lessons`;
}

/**
 * Under a pathway's title: "120 lessons · the most useful words first". `counted`: the title has the count already, so
 * only what is left is said; null when nothing is.
 */
export function pathwaySubtitle(total: number, layout: "walk" | "themes" = "walk", counted = false): string | null {
  if (counted) return layout === "themes" ? null : "The most useful words first";
  return layout === "themes" ? lessons(total) : `${lessons(total)} \u00b7 the most useful words first`;
}

/**
 * "Continue with lesson 16" when the learner's place in it is kept, else "Start with lesson 16". While the
 * kept places are unread (`kept` null), a pathway or lesson begun continues.
 */
export function pathwayContinueLabel(
  progress: PathwayProgress,
  started: boolean,
  position: number | null = progress.next?.position ?? null,
  kept: boolean | null = null,
): string | null {
  if (!progress.next || position === null) return null;
  const verb = kept ?? (progress.completed > 0 || started) ? "Continue" : "Start";
  return `${verb} with lesson ${position}`;
}
