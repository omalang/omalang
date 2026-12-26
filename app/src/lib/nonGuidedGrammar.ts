/**
 * Grammar mode in non-guided mode.
 *
 * In non-guided mode a lesson never plays a Pattern. The Patterns are learned
 * apart, in Grammar, the mode that already opens at its checkpoint
 * (`feature:grammar`, the way Sentences opens at its own). This module is the
 * rule of that mode's list, and nothing else: no store, no flag, no network.
 *
 * - A Pattern is open to play when every card its examples need is learned.
 *   The cards are the point's `introducedCardIds`, the ones Guided's planner
 *   also holds a fragment back for. Counted from the learned set it is given,
 *   never stored.
 * - Every Pattern of the pack is listed. Each has its reference page
 *   (read-only), whether or not its cards are learned, when the served grammar
 *   catalogue opens that page; a reference the catalogue cannot open (the
 *   concept or its section is not in the served release) is not offered.
 * - A Pattern met or learned in a lesson (Guided) shows as such here: one
 *   progress log and the same ids serve both modes.
 * - A lesson of a `guided-pack.v1` pack (it carries `nodes`) lists its Pattern
 *   nodes the same way. A Pattern node names the cards it requires
 *   (`requiredCardIds`; the ones the course's play order says come before it),
 *   and the Pattern is open once every one is learned, counted by card id. The
 *   P item of the node gives its title (the item's English side); the pack
 *   carries no reference page for a v1 Pattern, so it has no reference link.
 * - In a tree-3 course those Pattern nodes wait for no cards (`wordGate` false).
 */

import { conceptReferenceHref } from "@/app/grammar/concepts/conceptAnchors";
import { guidedCourseLessonId } from "./guidedLessons";
import type { GuidedLesson, GuidedPack, GuidedPoint } from "./guidedPack";
import { boundLesson, SV_TARGET, type SvAccess } from "./sv955Gate";
import { FI964, fi964Block } from "./guidedCheckedCard";
import type { GuidedPointRecords } from "./guidedReference";

export type NonGuidedPatternState = "learned" | "met" | "available" | "waiting";

export interface NonGuidedPattern {
  /** The course's id of the lesson that hosts the Pattern. */
  lessonId: string;
  pointId: string;
  title: string;
  state: NonGuidedPatternState;
  /** Cards its examples need that are not learned yet. */
  cardsLeft: number;
  /** The Pattern's reference page: there for a v0 Pattern whose reference the catalogue opens; null for one it does not, and for a v1 Pattern, whose pack names none. */
  referenceHref: string | null;
  /** Where it plays: null while any card is left (met or not), and once it is learned. */
  playHref: string | null;
}

/** The query parameter that names the Pattern a session launch plays. */
export const PATTERN_PLAY_PARAM = "pattern";

/** How many of the cards a Pattern's examples need are not learned. */
export function patternCardsLeft(point: Pick<GuidedPoint, "introducedCardIds">, learnedCards: ReadonlySet<string>): number {
  return requiredCardsLeft(point.introducedCardIds, learnedCards);
}

/** How many of the cards a Pattern needs are not learned: a v0 point's `introducedCardIds`, a v1 Pattern node's `requiredCardIds`. */
export function requiredCardsLeft(cardIds: readonly string[], learnedCards: ReadonlySet<string>): number {
  return cardIds.filter((cardId) => !learnedCards.has(cardId)).length;
}

/** The cards a lesson's Patterns need, in order and without repeats: the points' introduced cards, or the Pattern nodes' required cards. */
export function lessonPatternCardIds(lesson: GuidedLesson): string[] {
  const ids = lesson.nodes
    ? lesson.nodes.flatMap((node) => (node.type === "pattern" ? node.requiredCardIds : []))
    : lesson.points.flatMap((point) => point.introducedCardIds);
  return [...new Set(ids)];
}

/** The launch of one Pattern's play, from Grammar, or from the page after lessons 50 and 100 (`returnTo`, its address). */
export function patternPlayHref(courseLessonId: string, pointId: string, mode: "learn" | "review" = "learn", returnTo?: string): string {
  const params = new URLSearchParams({ mode, [PATTERN_PLAY_PARAM]: pointId, origin: returnTo ? "checkpoint" : "grammar", returnTo: returnTo ?? "/grammar" });
  return `/session/${encodeURIComponent(courseLessonId)}?${params.toString()}`;
}

/** The Pattern a launch names, or null. */
export function patternPlayParam(params: Pick<URLSearchParams, "getAll">): string | null {
  const values = params.getAll(PATTERN_PLAY_PARAM);
  return values.length === 1 && values[0].trim() !== "" ? values[0] : null;
}

/** A v0 Pattern's reference page, or null when the catalogue does not open it. */
function referenceOf(point: GuidedPoint, referenceOpens: ((conceptId: string, anchor: string) => boolean) | undefined): string | null {
  const { conceptId, anchor } = point.explanation.reference;
  return referenceOpens === undefined || referenceOpens(conceptId, anchor) ? conceptReferenceHref(conceptId, anchor) : null;
}

/** The Patterns of a pack in the course's order, with what each one is for this learner. */
export function nonGuidedPatterns(
  language: string,
  pack: GuidedPack,
  learnedCards: ReadonlySet<string>,
  records: GuidedPointRecords,
  /** Whether the served catalogue opens a reference; without it every v0 reference is offered, as before. */
  referenceOpens?: (conceptId: string, anchor: string) => boolean,
  fi18Checked = false,
  access?: SvAccess,
  /** False: a Pattern node is open whether or not its required cards are learned. */
  wordGate = true,
): NonGuidedPattern[] {
  const stateOf = (pointId: string, cardsLeft: number): NonGuidedPatternState =>
    records.learned.has(pointId) ? "learned" : records.met.has(pointId) ? "met" : cardsLeft === 0 ? "available" : "waiting";
  return pack.lessons.flatMap((lesson) => {
    const lessonId = guidedCourseLessonId(language, lesson.foundationsLessonId);
    if (lesson.nodes) {
      return lesson.nodes.flatMap((node): NonGuidedPattern[] => {
        const item = node.type === "pattern" ? lesson.items?.find((entry) => entry.kind === "pattern" && entry.itemId === node.pointId) : undefined;
        if (node.type !== "pattern" || !item) return [];
        const svGated = node.pointId === SV_TARGET;
        if (svGated && (language !== "sv" || !access?.current() || access.block || !boundLesson(pack, lesson, "target"))) return [];
        const gated = language === "fi" && node.pointId === FI964;
        if (gated && fi964Block(pack, fi18Checked, records.learned)) return [];
        const cardsLeft = wordGate ? requiredCardsLeft(node.requiredCardIds, learnedCards) : 0;
        const state = stateOf(node.pointId, cardsLeft);
        return [
          {
            lessonId,
            pointId: node.pointId,
            title: item.back,
            state,
            cardsLeft,
            referenceHref: null,
            playHref: cardsLeft > 0 ? null
              : state === "available" || state === "met" ? patternPlayHref(lessonId, node.pointId)
              : (gated || svGated) && state === "learned" ? patternPlayHref(lessonId, node.pointId, "review") : null,
          },
        ];
      });
    }
    return lesson.points.filter((point) => point.pointId !== SV_TARGET && (language !== "fi" || point.pointId !== FI964)).map((point): NonGuidedPattern => {
      const cardsLeft = patternCardsLeft(point, learnedCards);
      const state = stateOf(point.pointId, cardsLeft);
      return {
        lessonId,
        pointId: point.pointId,
        title: point.title,
        state,
        cardsLeft,
        referenceHref: referenceOf(point, referenceOpens),
        playHref: (state === "available" || state === "met") && cardsLeft === 0 ? patternPlayHref(lessonId, point.pointId) : null,
      };
    });
  });
}
