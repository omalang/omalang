/**
 * Which player a lesson launch took, and why. No React, no stored state, nothing changed in the choice.
 *
 * `chooseGuidedLesson` answers `learn` for many reasons and most of them are silent: a Foundations lesson with Patterns can
 * quietly play as the Learn session (cards only) and look like a missing feature. This module says, after the choice is made,
 * which route it was: a pure line for the DEV banner strip, and one console warning per lesson when a lesson of the Foundations
 * block (the course index's theme key, `guidedBlockLesson`) plays as Learn for any reason. It asks the same deps as the chooser
 * and reads the reasons in the chooser's order, with the learner's own "separate" style before the pack (the per-device switch
 * is the one a phone cannot show). It never decides anything: the choice it is given is the one that plays.
 *
 * The line is shown only in the private dev channel and not in the private alpha build (both switches are read
 * directly here, as `devMarksShown()` in devMark.ts does: NEXT_PUBLIC_POLKU_PREVIEW_FEATURES is "1" and
 * NEXT_PUBLIC_POLKU_PRIVATE_ALPHA is not "1"; this file does not import devMark.ts); the warning is given only
 * in a build where Guided is on, so a public build says and shows nothing. Marks ask `devMarksShown()`; the
 * functions of the channel ask `devMarkOn()`.
 */

import { isMissedSessionId, isCustomSessionId, isDailySessionId, isReadingSessionId, type LanguageCode } from "./content";
import { guidedBuildEnabled } from "./guidedFlag";
import { defaultGuidedLessonChoiceDeps, type GuidedLessonChoice, type GuidedLessonChoiceDeps, type PatternPlayChoice } from "./guidedLessonChoice";
import { GUIDED_LANGUAGES, guidedCourseLessonId } from "./guidedLessons";
import { guidedLessonIsFixed } from "./guidedSequence";
import type { ParsedSessionNavigation } from "./sessionNavigation";

/** Whether the strip is shown: the private dev channel and not the private alpha build (devMark.ts `devMarksShown`). Never on in a public build. */
export function routeLineOn(): boolean {
  return (
    process.env.NEXT_PUBLIC_POLKU_PREVIEW_FEATURES === "1" &&
    process.env.NEXT_PUBLIC_POLKU_PRIVATE_ALPHA !== "1"
  );
}

/** What the strip is told about a launch: the session navigation, and the `learn` count of a daily launch (`?learn=`, read from the address). */
export type RouteLaunch = Pick<ParsedSessionNavigation, "mode" | "scope"> & { readonly dailyLearn?: string | null };

/**
 * The plain label of a launch whose route id is no lesson (a daily, custom or reading session): there is nothing to look up in the
 * pack, so the strip says what the session is and never "lesson not in pack". Null for a lesson id. Home's review launch is
 * `daily:<lang>` with `?learn=0`; a daily launch that names one lesson has already been turned into that lesson's id.
 */
export function plainRouteLabel(routeId: string, launch: RouteLaunch): string | null {
  if (isDailySessionId(routeId)) return launch.dailyLearn === "0" || launch.mode === "review" ? "Review: due cards" : "Today's session";
  if (isCustomSessionId(routeId)) return "Custom words";
  if (isReadingSessionId(routeId)) return "Reading words";
  if (isMissedSessionId(routeId)) return "Words to practise";
  return null;
}

type LearnReason =
  | "guided off" | "review or practice" | "language not guided"
  | "separate style on" | "pack not read" | "pack missing" | "pack skewed"
  | "lesson not in pack" | "cards not loaded" | "load error";

type GuidedRouteWarning = `Foundations lesson plays as the Learn session: ${LearnReason}.`;

export interface GuidedRoute {
  /** The strip's text: "Guided v1", "Guided v1, cards only", "Learn: separate style on", "Unavailable: cards". */
  readonly line: string;
  /** The console warning: set only when a lesson of the Foundations block plays as the Learn session. */
  readonly warn: GuidedRouteWarning | null;
}

/** Why a launch the chooser answered `learn` did so, in the chooser's order (the separate style before the pack). */
export async function learnReason(
  language: LanguageCode,
  lessonId: string,
  navigation: Pick<ParsedSessionNavigation, "mode" | "scope">,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps
): Promise<LearnReason> {
  if (!guidedBuildEnabled()) return "guided off";
  if (navigation.mode === "review" || navigation.scope === "practice") return "review or practice";
  if (!GUIDED_LANGUAGES.includes(language)) return "language not guided";
  if (deps.separateStyle(language)) return "separate style on";
  try {
    if (deps.v1Failed?.(language) === true) return "pack not read";
    const pack = await deps.loadPack(language);
    if (!pack) return "pack missing";
    if (pack.language !== language || pack.courseVersion !== (await deps.contentVersion(language))) return "pack skewed";
    const courseId = guidedCourseLessonId(language, lessonId);
    if (!pack.lessons.some((entry) => guidedCourseLessonId(language, entry.foundationsLessonId) === courseId)) return "lesson not in pack";
    return "cards not loaded";
  } catch {
    return "load error";
  }
}

/** The route of a decided launch. A `learn` choice is explained by `learnReason`; the others already carry their own words. */
export async function describeGuidedRoute(
  language: LanguageCode,
  lessonId: string,
  navigation: RouteLaunch,
  choice: GuidedLessonChoice | PatternPlayChoice,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps
): Promise<GuidedRoute> {
  if (choice.kind === "guided") {
    const parts = [choice.pack.schema === "guided-pack.v2" ? "Guided v2" : guidedLessonIsFixed(choice.lesson) ? "Guided v1" : "Guided v0"];
    if (choice.lesson.cardsOnly === true) parts.push("cards only");
    if (choice.lesson.patternOnly !== undefined) parts.push("Pattern only");
    return { line: parts.join(", "), warn: null };
  }
  if (choice.kind === "closed") return { line: "Pattern not open", warn: null };
  if (choice.kind === "unavailable") return { line: `Unavailable: ${choice.reason}`, warn: null };
  const plain = plainRouteLabel(lessonId, navigation);
  if (plain !== null) return { line: plain, warn: null };
  const reason = await learnReason(language, lessonId, navigation, deps);
  let block = false;
  try {
    block = (await deps.blockLesson?.(language, lessonId)) === true;
  } catch {
    block = false;
  }
  return {
    line: `Learn: ${reason}`,
    warn: block && guidedBuildEnabled() ? `Foundations lesson plays as the Learn session: ${reason}.` : null,
  };
}

const warnedLessons = new Set<string>();

/** For tests: forget the lessons already warned about. */
export function resetGuidedRouteWarnings(): void {
  warnedLessons.clear();
}

/**
 * Says the route: one console warning per lesson (the first time only) when a Foundations block lesson plays as Learn, and the
 * strip's line in the dev channel (null elsewhere). Never throws: a failed look at the route changes nothing about the play.
 */
export async function noteGuidedRoute(
  language: LanguageCode,
  lessonId: string,
  navigation: RouteLaunch,
  choice: GuidedLessonChoice | PatternPlayChoice,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps
): Promise<string | null> {
  try {
    const route = await describeGuidedRoute(language, lessonId, navigation, choice, deps);
    if (route.warn !== null && !warnedLessons.has(lessonId)) {
      warnedLessons.add(lessonId);
      deps.warn(route.warn);
    }
    return routeLineOn() ? route.line : null;
  } catch {
    return null;
  }
}
