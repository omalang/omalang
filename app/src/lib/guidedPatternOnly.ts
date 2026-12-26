/**
 * A single Pattern in the Grammar view of non-guided mode.
 *
 * The dual of `guidedCardOnly`. It takes a lesson of the Guided pack and keeps
 * one of its points: the explanation, the fragments, the practice items and
 * the cloze sentences, played by the same planner, runtime and screens as in a
 * lesson, and writing the same records (`grammar_point_met`,
 * `grammar_point_learned`, the attempts) under the same ids. The lesson's own
 * cards are not part of it: the cards the Pattern needs are the point's
 * `introducedCardIds`, which a Pattern is only offered for once they are
 * learned (nonGuidedGrammar.ts), so no new-word screen or card step appears.
 * The gloss list stays, for the tap-for-meaning words of the fragments.
 *
 * A closing in the point's list that tests another point of the lesson is dropped: that point is not played
 * here, and the screen could not name it. Pure; the input is not changed. Null when the lesson does not hold the point.
 */
import type { GuidedLesson } from "./guidedPack";

export function guidedPatternOnly(lesson: GuidedLesson, pointId: string): GuidedLesson | null {
  if (Array.isArray(lesson.nodes)) return patternOnlyV1(lesson, pointId);
  const point = lesson.points.find((entry) => entry.pointId === pointId);
  if (!point) return null;
  return {
    ...lesson,
    cardIds: [],
    preloadCardIds: [...point.introducedCardIds],
    points: [{ ...point, cloze: point.cloze.filter((closing) => closing.testsPoint === point.pointId) }],
    patternOnly: pointId,
  };
}

/**
 * The same for a lesson that carries a play order (`guided-pack.v1`, `nodes`): the lesson's own cards are not
 * part of it, and nor are its other nodes and items. It plays the one Pattern node and its P item, as the
 * lesson plays them (fragment card, first example card, typed step; no explanation screen, no practice).
 * `preloadCardIds` are the cards the node requires, which Grammar mode opens the Pattern for only once they
 * are learned, so no new-word screen or card step appears; `glossCardIds` are the other cards the first play
 * shows (the words of the item's fragment and first example), loaded for tap-for-meaning. Null when the lesson
 * holds no such Pattern node and item.
 */
function patternOnlyV1(lesson: GuidedLesson, pointId: string): GuidedLesson | null {
  const node = lesson.nodes?.find((entry) => entry.type === "pattern" && entry.pointId === pointId);
  const item = lesson.items?.find((entry) => entry.kind === "pattern" && entry.itemId === pointId);
  if (!node || node.type !== "pattern" || !item) return null;
  const required = new Set(node.requiredCardIds);
  const shown = [...item.front.parts, ...item.firstExample.front.parts].flatMap((part) => (part.cardId !== undefined && !required.has(part.cardId) ? [part.cardId] : []));
  return {
    ...lesson,
    nodes: [node],
    items: [item],
    ...(lesson.checkedCards ? { checkedCards: [] } : {}),
    cardIds: [],
    preloadCardIds: [...node.requiredCardIds],
    glossCardIds: [...new Set(shown)],
    points: [],
    patternOnly: pointId,
  };
}
