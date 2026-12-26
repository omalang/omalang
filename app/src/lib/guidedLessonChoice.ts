/**
 * Whether the session page plays a Guided lesson
 * or the Learn session, and with what. One decision, made before the first
 * screen; no React.
 *
 * A launch plays Guided only when all of these hold; anything else, a failed
 * load included, plays the Learn session exactly as before:
 * - the Guided switch is on (`guidedBuildEnabled()`); with it off nothing is
 *   loaded and nothing is asked;
 * - the launch is a lesson's learn launch: not a review (`mode=review`) and
 *   not Library practice (`scope=practice`);
 * - `guidedLessonFor` gives the lesson (language, the learner's style toggle,
 *   the pack, the live course version);
 * - the lesson's data loaded and every preload card is there
 *   (`guidedLessonPlayable`).
 * A lesson with a play order (a `guided-pack.v1` lesson) has no Learn
 * fallback once the pack names it: when its data cannot be loaded the choice
 * is `unavailable`. If the v1 file cannot be read for a reason other than a 404, a lesson of the
 * Foundations block stays unavailable until the next load. A 404 allows v0 alone. A v1 file that was read but is for
 * another course version than the live one (a tab opened before a deploy) is the same: a lesson of the block is
 * `unavailable` until a reload brings the live course and the pack together.
 */

import { loadIndex, type LanguageCode } from "./content";
import { loadEventLog } from "./events";
import { keepsGrammarSeparate } from "./grammarSeparate";
import { FI08_PATTERN, FI18_CHECK, FI964, fi964Block, fi964Destination, findNode, type Fi964Block } from "./guidedCheckedCard";
import { privateGuided } from "./alphaBinding";
import { privateFiBlock } from "./guidedCheckedCard";
import { boundLesson, svAccess, sv955Absent, SV_OWNER, SV_TARGET, type SvBlock } from "./sv955Gate";
import { guidedBuildEnabled } from "./guidedFlag";
import { guidedLessonPlayable, loadGuidedLessonData, type GuidedLessonData } from "./guidedLessonData";
import { guidedBlockLesson, guidedCourseLessonId, guidedLessonFor, guidedV1LoadFailed, guidedV1PackSkewed, loadGuidedCoursePack } from "./guidedLessons";
import type { GuidedLesson, GuidedPack } from "./guidedPack";
import { guidedLessonIsFixed } from "./guidedSequence";
import { getStoredGuidedSeparateStyle } from "./guidedStyle";
import { guidedPatternOnly } from "./guidedPatternOnly";
import { requiredCardsLeft } from "./nonGuidedGrammar";
import { getStoredNonGuidedMode } from "./nonGuidedMode";
import { progressSince, resetEpochFor } from "./progressBoundary";
import { knownSet } from "./scheduler";
import type { ParsedSessionNavigation } from "./sessionNavigation";

export type GuidedLessonChoice =
  | { kind: "learn" }
  | { kind: "unavailable"; reason: string }
  | { kind: "guided"; pack: GuidedPack; lesson: GuidedLesson; data: GuidedLessonData; focusCheck?: string };

export interface GuidedLessonChoiceDeps {
  loadPack(language: LanguageCode): Promise<GuidedPack | null>;
  contentVersion(language: LanguageCode): Promise<string>;
  /** The learner's "Separate words, sentences and grammar" toggle for this language. */
  separateStyle(language: LanguageCode): boolean;
  /** The learner's non-guided setting for this language. A deps set without it means off. */
  nonGuided?(language: LanguageCode): boolean;
  /** Whether Grammar is open without words or lessons: a tree-3 course, grammar kept separate. A deps set without it means no. */
  grammarOpen?(language: LanguageCode): Promise<boolean>;
  /** Whether this Pattern is learned and may be played again from the page after lessons 50 and 100. A deps set without it means no. */
  reviewOpen?(language: LanguageCode, pointId: string): Promise<boolean>;
  /** Which of these cards the learner has learned (Grammar mode: a Pattern opens once its cards are). Default: the scheduler's. */
  learned?(cardIds: string[]): Promise<Set<string>>;
  /** Whether the language's v1 file could not be read the last time it was asked for (not a 404). A deps set without it means no. */
  v1Failed?(language: LanguageCode): boolean;
  /** Whether the course index holds this lesson in the Foundations block (its theme key; no pack needed). A deps set without it means no. */
  blockLesson?(language: LanguageCode, lessonId: string): Promise<boolean>;
  loadData(language: LanguageCode, lesson: GuidedLesson, pack?: GuidedPack): Promise<GuidedLessonData | null>;
  warn(message: string): void;
}

export const defaultGuidedLessonChoiceDeps: GuidedLessonChoiceDeps = {
  loadPack: (language) => loadGuidedCoursePack(language),
  contentVersion: async (language) => (await loadIndex(language)).version,
  separateStyle: (language) => getStoredGuidedSeparateStyle(language),
  nonGuided: (language) => getStoredNonGuidedMode(language),
  grammarOpen: async (language) => keepsGrammarSeparate(language) && (await loadIndex(language)).library_tree?.schema_version === 3,
  reviewOpen: async (language, pointId) => {
    if ((await loadIndex(language)).library_tree?.schema_version !== 3) return false;
    const log = await loadEventLog();
    return progressSince(log.all, resetEpochFor(log.progressResets, language))
      .some((event) => event.type === "grammar_point_learned" && event.lang === language && event.point_id === pointId);
  },
  learned: (cardIds) => knownSet(cardIds),
  v1Failed: (language) => guidedV1LoadFailed(language),
  blockLesson: async (language, lessonId) => guidedBlockLesson((await loadIndex(language)).lessons, language, lessonId),
  loadData: (language, lesson, pack) => loadGuidedLessonData(language, lesson, undefined, pack),
  warn: (message) => console.warn(message),
};

const LEARN: GuidedLessonChoice = { kind: "learn" };

export async function chooseGuidedLesson(
  language: LanguageCode,
  lessonId: string,
  navigation: Pick<ParsedSessionNavigation, "mode" | "scope">,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps,
  requestedCheck?: string,
): Promise<GuidedLessonChoice> {
  if (!guidedBuildEnabled()) return LEARN;
  if (navigation.mode === "review" || navigation.scope === "practice") return LEARN;
  let fixed = false;
  try {
    const pack = await deps.loadPack(language);
    // A v1 file that could not be read leaves no pack to say which lessons are the block's: a lesson the course index puts in the
    // block never plays unordered. The learner's own "separate" style keeps Learn, as it does with the pack.
    if (deps.v1Failed?.(language) === true && !deps.separateStyle(language) && (await deps.blockLesson?.(language, lessonId)) === true) {
      deps.warn("Guided lesson cannot play: the Guided v1 pack could not be read.");
      return { kind: "unavailable", reason: "pack" };
    }
    if (!pack) return privateGuided() ? { kind: "unavailable", reason: "pack" } : LEARN;
    const contentVersion = await deps.contentVersion(language);
    if (privateGuided() && (pack.language !== language || pack.courseVersion !== contentVersion)) {
      return { kind: "unavailable", reason: "pack" };
    }
    // A v1 pack for another course version hosts nothing (guidedLessonFor refuses it), so it cannot say which block lessons it omits on
    // purpose: every lesson the course index puts in the block is unavailable, the pack's own or not. Every other lesson, the learner's
    // "separate" style, and a v0 pack alone are as they were.
    if (guidedV1PackSkewed(pack, language, contentVersion) && !deps.separateStyle(language) && (await deps.blockLesson?.(language, lessonId)) === true) {
      deps.warn("Guided lesson cannot play: the Guided v1 pack is not for this course version.");
      return { kind: "unavailable", reason: "pack" };
    }
    const checkLesson = pack.patternGates && findNode(pack, FI18_CHECK.card_id)?.lesson;
    const focusCheck = requestedCheck === FI18_CHECK.card_id && language === "fi" && checkLesson &&
      guidedCourseLessonId(language, checkLesson.foundationsLessonId) === guidedCourseLessonId(language, lessonId) &&
      checkLesson.checkedCards?.some((entry) => entry.itemId === requestedCheck) ? requestedCheck : undefined;
    const lesson = guidedLessonFor(language, lessonId, {
      pack,
      contentVersion,
      separateStyle: focusCheck === undefined && deps.separateStyle(language),
      nonGuided: deps.nonGuided?.(language) ?? false,
    });
    if (!lesson) return LEARN;
    fixed = guidedLessonIsFixed(lesson);
    const data = language === "sv" && lesson.items?.some(i => i.itemId === SV_TARGET)
      ? await deps.loadData(language, lesson, pack) : await deps.loadData(language, lesson);
    if (!data || (privateGuided() && data.contentVersion !== contentVersion) || !guidedLessonPlayable(lesson, data)) {
      if (fixed) {
        deps.warn("Guided lesson cannot play: its cards could not all be loaded.");
        return { kind: "unavailable", reason: "cards" };
      }
      deps.warn("Guided lesson plays as the Learn session: its cards could not all be loaded.");
      return LEARN;
    }
    return { kind: "guided", pack, lesson, data, ...(focusCheck ? { focusCheck } : {}) };
  } catch {
    if (fixed || privateGuided()) {
      deps.warn("Guided lesson cannot play: loading failed.");
      return { kind: "unavailable", reason: "error" };
    }
    deps.warn("Guided lesson plays as the Learn session: loading failed.");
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

export type PatternPlayChoice = { kind: "closed"; gate?: { pack: GuidedPack; block: Fi964Block | SvBlock } } | Extract<GuidedLessonChoice, { kind: "guided" }>;

const CLOSED: PatternPlayChoice = { kind: "closed" };

/**
 * Whether a launch that names a Pattern (`?pattern=`, nonGuidedGrammar.ts) plays it, and with what. Grammar mode of
 * non-guided mode: the Guided switch is on, the language is a Guided language, the learner's lesson style is not
 * "separate", the non-guided setting is on, the pack holds the Pattern in this lesson, and every card its examples
 * need is learned. Anything else is "closed": the page says so and goes back to Grammar, and nothing is played or
 * written. A Pattern plays as one point of its lesson (`guidedPatternOnly`). Where `grammarOpen` holds, either of the
 * two settings is enough and a lesson with a play order asks for no learned cards; everything else stays.
 * A review from the page after lessons 50 and 100 (`checkpoint`) plays an ordinary Pattern that is already learned, under any
 * setting and with any of its words missing, and never anything else: it can't start new learning.
 */
export async function choosePatternPlay(
  language: LanguageCode,
  lessonId: string,
  pointId: string,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps,
  route: { review?: boolean; prerequisite?: boolean; checkpoint?: boolean } = {},
): Promise<PatternPlayChoice> {
  if (!guidedBuildEnabled()) return CLOSED;
  try {
    const svOwner = language === "sv" && pointId === SV_OWNER;
    const target = language === "sv" && pointId === SV_TARGET;
    const ownerLaunch = (svOwner || (language === "fi" && pointId === FI08_PATTERN)) && route.prerequisite === true;
    if (route.prerequisite && (!ownerLaunch || route.review)) return CLOSED;
    const replay = route.review === true && route.checkpoint === true;
    if (replay && ([SV_OWNER, SV_TARGET, FI964].includes(pointId) || (await deps.reviewOpen?.(language, pointId)) !== true)) return CLOSED;
    const patternReview = replay || ((target || (language === "fi" && pointId === FI964)) && route.review === true);
    const grammarOpen = (await deps.grammarOpen?.(language)) === true;
    if (!ownerLaunch && !patternReview && !grammarOpen && deps.nonGuided?.(language) !== true) return CLOSED;
    const pack = await deps.loadPack(language);
    if (!pack) return CLOSED;
    const contentVersion = await deps.contentVersion(language);
    const whole = guidedLessonFor(language, lessonId, { pack, contentVersion, separateStyle: !ownerLaunch && !replay && !grammarOpen && deps.separateStyle(language) });
    const checkedOwner = () => svOwner && (ownerLaunch || (privateGuided() && !sv955Absent(pack)));
    if (checkedOwner() || target) {
      if (!whole || !boundLesson(pack, whole, target ? "target" : "owner")) return CLOSED;
    }
    if (ownerLaunch && !svOwner) {
      const found = findNode(pack, FI08_PATTERN);
      const node = found && whole?.nodes?.[found.nodeIndex];
      if (!pack.patternGates || whole?.ordinal !== found?.lesson.ordinal || node?.type !== "pattern" || node.pointId !== FI08_PATTERN) return CLOSED;
    }
    const gated = language === "fi" && pointId === FI964;
    if (gated && (!whole || fi964Destination(pack)?.ordinal !== whole.ordinal || !pack.patternGates)) return CLOSED;
    const projected = whole ? guidedPatternOnly(whole, pointId) : null;
    if (!projected) return CLOSED;
    const lesson: GuidedLesson = patternReview ? { ...projected, patternReview: true } : projected;
    const wordGate = !replay && !(grammarOpen && lesson.nodes);
    const learned = !wordGate ? new Set<string>() : await (deps.learned ?? ((cardIds: string[]) => knownSet(cardIds)))(lesson.preloadCardIds);
    // The cards the Pattern needs are the lesson's preload list: a point's introduced cards, or a v1 Pattern node's required cards.
    if (wordGate && requiredCardsLeft(lesson.preloadCardIds, learned) > 0) return CLOSED;
    const data = language === "sv" && lesson.items?.some(i => i.itemId === SV_TARGET)
      ? await deps.loadData(language, lesson, pack) : await deps.loadData(language, lesson);
    if (!data || !guidedLessonPlayable(lesson, data)) {
      deps.warn("Pattern is not played: its cards could not all be loaded.");
      return CLOSED;
    }
    if (privateGuided() && (data.contentVersion !== contentVersion ||
        (wordGate && requiredCardsLeft(lesson.preloadCardIds, data.learnedCards ?? learned) > 0))) return CLOSED;
    if (checkedOwner() && !boundLesson(pack, lesson, "owner")) return CLOSED;
    if (target) {
      if (!boundLesson(pack, lesson, "target")) return CLOSED;
      const access = await svAccess(pack);
      if (access.block) return { kind: "closed", gate: { pack, block: access.block } };
      return { kind: "guided", pack, lesson, data: { ...data, svAccess: access } };
    }
    if (gated) {
      const block = privateGuided() ? await privateFiBlock(pack) : fi964Block(pack, data.fi18Checked === true, data.learnedPoints);
      if (block) return { kind: "closed", gate: { pack, block } };
    }
    return { kind: "guided", pack, lesson, data };
  } catch {
    deps.warn("Pattern is not played: loading failed.");
    return CLOSED;
  }
}

/**
 * The lesson id the course gate decides a launch on. A bare deep link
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
