/**
 * Whether the session page plays a Guided lesson (the woven lesson view, F3)
 * or the Learn session, and with what. One decision, made before the first
 * screen; no React.
 *
 * A launch plays Guided only when all of these hold; anything else, a failed
 * load included, plays the Learn session exactly as before:
 * - the Guided switch is on (`guidedBuildEnabled`); with it off nothing is
 *  loaded and nothing is asked;
 * - the launch is a lesson's learn launch: not a review (`mode=review`) and
 *  not Library practice (`scope=practice`);
 * - `guidedLessonFor` gives the lesson (language, the learner's style toggle,
 *  the pack, the live course version);
 * - the lesson's data loaded and every preload card is there
 *  (`guidedLessonPlayable`).
 * A lesson with a play order (a `guided-pack.v1` lesson) has no Learn
 * fallback once the pack names it: when its data cannot be loaded the choice
 * is `unavailable`, so an unordered first play never stands in for it (spec
 * FOUNDATIONS-REBUILD 3.8). The same holds when the language's v1 file could not be read (not a 404): a lesson of the
 * Foundations block is then `unavailable` until the next load asks again, since the pack that would hold it is missing
 * A 404 leaves the v0 pack playing alone, as before the insert.
 */

import { loadIndex, type LanguageCode } from "./content";
import { guidedBuildEnabled } from "./guidedFlag";
import { guidedLessonPlayable, loadGuidedLessonData, type GuidedLessonData } from "./guidedLessonData";
import { guidedBlockLesson, guidedLessonFor, guidedV1LoadFailed, loadGuidedCoursePack } from "./guidedLessons";
import type { GuidedLesson, GuidedPack } from "./guidedPack";
import { guidedLessonIsFixed } from "./guidedSequence";
import { getStoredGuidedSeparateStyle } from "./guidedStyle";
import { guidedPatternOnly } from "./guidedPatternOnly";
import { requiredCardsLeft } from "./nonGuidedGrammar";
import { getStoredNonGuidedMode } from "./nonGuidedMode";
import { knownSet } from "./scheduler";
import type { ParsedSessionNavigation } from "./sessionNavigation";

export type GuidedLessonChoice =
  | { kind: "learn" }
  | { kind: "unavailable"; reason: string }
  | { kind: "guided"; pack: GuidedPack; lesson: GuidedLesson; data: GuidedLessonData };

export interface GuidedLessonChoiceDeps {
  loadPack(language: LanguageCode): Promise<GuidedPack | null>;
  contentVersion(language: LanguageCode): Promise<string>;
  /** The learner's "Separate words, sentences and grammar" toggle for this language. */
  separateStyle(language: LanguageCode): boolean;
  /** The learner's non-guided setting for this language. A deps set without it means off. */
  nonGuided?(language: LanguageCode): boolean;
  /** Which of these cards the learner has learned (Grammar mode: a Pattern opens once its cards are). Default: the scheduler's. */
  learned?(cardIds: string[]): Promise<Set<string>>;
  /** Whether the language's v1 file could not be read the last time it was asked for (not a 404). A deps set without it means no. */
  v1Failed?(language: LanguageCode): boolean;
  /** Whether the course index holds this lesson in the Foundations block (its theme key; no pack needed). A deps set without it means no. */
  blockLesson?(language: LanguageCode, lessonId: string): Promise<boolean>;
  loadData(language: LanguageCode, lesson: GuidedLesson): Promise<GuidedLessonData | null>;
  warn(message: string): void;
}

export const defaultGuidedLessonChoiceDeps: GuidedLessonChoiceDeps = {
  loadPack: (language) => loadGuidedCoursePack(language),
  contentVersion: async (language) => (await loadIndex(language)).version,
  separateStyle: (language) => getStoredGuidedSeparateStyle(language),
  nonGuided: (language) => getStoredNonGuidedMode(language),
  learned: (cardIds) => knownSet(cardIds),
  v1Failed: (language) => guidedV1LoadFailed(language),
  blockLesson: async (language, lessonId) => guidedBlockLesson((await loadIndex(language)).lessons, language, lessonId),
  loadData: (language, lesson) => loadGuidedLessonData(language, lesson),
  warn: (message) => console.warn(message),
};

const LEARN: GuidedLessonChoice = { kind: "learn" };

export async function chooseGuidedLesson(
  language: LanguageCode,
  lessonId: string,
  navigation: Pick<ParsedSessionNavigation, "mode" | "scope">,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps
): Promise<GuidedLessonChoice> {
  if (!guidedBuildEnabled()) return LEARN;
  if (navigation.mode === "review" || navigation.scope === "practice") return LEARN;
  let fixed = false;
  try {
    const pack = await deps.loadPack(language);
    // A v1 file that could not be read leaves no pack to say which lessons are the block's: a lesson the course index puts in the
    // block never plays unordered. The learner's own "separate" style keeps Learn, as it does with the pack.
    if (deps.v1Failed?.(language) === true && !deps.separateStyle(language) && (await deps.blockLesson?.(language, lessonId)) === true) {
      deps.warn(`Guided lesson ${lessonId} cannot play: the Guided v1 pack could not be read.`);
      return { kind: "unavailable", reason: "pack" };
    }
    if (!pack) return LEARN;
    const contentVersion = await deps.contentVersion(language);
    const lesson = guidedLessonFor(language, lessonId, {
      pack,
      contentVersion,
      separateStyle: deps.separateStyle(language),
      nonGuided: deps.nonGuided?.(language) ?? false,
    });
    if (!lesson) return LEARN;
    fixed = guidedLessonIsFixed(lesson);
    const data = await deps.loadData(language, lesson);
    if (!data || !guidedLessonPlayable(lesson, data)) {
      if (fixed) {
        deps.warn(`Guided lesson ${lessonId} cannot play: its cards could not all be loaded.`);
        return { kind: "unavailable", reason: "cards" };
      }
      deps.warn(`Guided lesson ${lessonId} plays as the Learn session: its cards could not all be loaded.`);
      return LEARN;
    }
    return { kind: "guided", pack, lesson, data };
  } catch (error) {
    if (fixed) {
      deps.warn(`Guided lesson ${lessonId} cannot play: ${String(error)}`);
      return { kind: "unavailable", reason: "error" };
    }
    deps.warn(`Guided lesson ${lessonId} plays as the Learn session: ${String(error)}`);
    return LEARN;
  }
}

/** A lesson's learn launch: neither a review nor Library practice (sessionNavigation.ts). */
const LEARN_LAUNCH: Pick<ParsedSessionNavigation, "mode" | "scope"> = { mode: "learn", scope: null };

/**
 * The play-order lesson a learn launch of this lesson opens: chooseGuidedLesson's own decision for a
 * learn launch, made after the lesson's data loaded (the switch, a v1 file that failed for a block lesson, the pack,
 * the lesson, its data and every preload card), and only a "guided" choice of a lesson with a play order: the choice
 * GuidedLessonSwitch hands to the play-order player. Null for anything else: the launch opens no play-order checkpoint.
 * The kept-place read (keptPlace.ts) takes a row's checkpoint context from it. Its warnings stay with the launch itself.
 */
export async function guidedPlayOrderLaunch(
  language: LanguageCode,
  lessonId: string,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps
): Promise<Extract<GuidedLessonChoice, { kind: "guided" }> | null> {
  const choice = await chooseGuidedLesson(language, lessonId, LEARN_LAUNCH, { ...deps, warn: () => undefined });
  return choice.kind === "guided" && guidedLessonIsFixed(choice.lesson) ? choice : null;
}

export type PatternPlayChoice = { kind: "closed" } | Extract<GuidedLessonChoice, { kind: "guided" }>;

const CLOSED: PatternPlayChoice = { kind: "closed" };

/**
 * Whether a launch that names a Pattern (`?pattern=`, nonGuidedGrammar.ts) plays it, and with what. Grammar mode of
 * non-guided mode: the Guided switch is on, the language is a Guided language, the learner's lesson style is not
 * "separate", the non-guided setting is on, the pack holds the Pattern in this lesson, and every card its examples
 * need is learned. Anything else is "closed": the page says so and goes back to Grammar, and nothing is played or
 * written. A Pattern plays as one point of its lesson (`guidedPatternOnly`).
 */
export async function choosePatternPlay(
  language: LanguageCode,
  lessonId: string,
  pointId: string,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps
): Promise<PatternPlayChoice> {
  if (!guidedBuildEnabled()) return CLOSED;
  try {
    if (deps.nonGuided?.(language) !== true) return CLOSED;
    const pack = await deps.loadPack(language);
    if (!pack) return CLOSED;
    const contentVersion = await deps.contentVersion(language);
    const whole = guidedLessonFor(language, lessonId, { pack, contentVersion, separateStyle: deps.separateStyle(language) });
    const lesson = whole ? guidedPatternOnly(whole, pointId) : null;
    if (!lesson) return CLOSED;
    const learned = await (deps.learned ?? ((cardIds: string[]) => knownSet(cardIds)))(lesson.preloadCardIds);
    // The cards the Pattern needs are the lesson's preload list: a point's introduced cards, or a v1 Pattern node's required cards.
    if (requiredCardsLeft(lesson.preloadCardIds, learned) > 0) return CLOSED;
    const data = await deps.loadData(language, lesson);
    if (!data || !guidedLessonPlayable(lesson, data)) {
      deps.warn(`Pattern ${pointId} is not played: its cards could not all be loaded.`);
      return CLOSED;
    }
    return { kind: "guided", pack, lesson, data };
  } catch (error) {
    deps.warn(`Pattern ${pointId} is not played: ${String(error)}`);
    return CLOSED;
  }
}

/**
 * The lesson id the course gate decides a launch on (F3-5b). A bare deep link
 * (`/session/<id>`) to a lesson the Guided rule plays (`guidedLessonFor`) is
 * decided on under the course's id (`<id>:<lang>`), the id the chooser plays it
 * under: the gate admits it exactly when it admits the qualified link. Every
 * other launch keeps its own id, as before: the switch off, an id that is
 * already the course's, a review or Library practice launch, another language,
 * a lesson outside the pack, the learner's separate style, a missing pack.
 */
export async function guidedGateLessonId(
  language: LanguageCode,
  lessonId: string,
  navigation: Pick<ParsedSessionNavigation, "mode" | "scope">,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps
): Promise<string> {
  if (!guidedBuildEnabled() || lessonId.includes(":")) return lessonId;
  if (navigation.mode === "review" || navigation.scope === "practice") return lessonId;
  try {
    const pack = await deps.loadPack(language);
    if (!pack) return lessonId;
    const contentVersion = await deps.contentVersion(language);
    const lesson = guidedLessonFor(language, lessonId, { pack, contentVersion, separateStyle: deps.separateStyle(language) });
    return lesson ? lesson.foundationsLessonId : lessonId;
  } catch {
    return lessonId;
  }
}
