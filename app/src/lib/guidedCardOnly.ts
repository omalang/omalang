/**
 * The cards-only form of a Guided lesson: non-guided mode.
 *
 * Non-guided mode teaches the same curriculum, the same cards in the same
 * order, and leaves out only the grammar Patterns. This is that projection on
 * a lesson of the Guided pack: the lesson's own cards stay, in their order and
 * under their ids; the points, their cloze sentences and the gloss list (which
 * only a point's fragments and practice items read) go, and so do the early
 * cards a point introduced from a later lesson. Nothing here reads a store, a
 * flag or the network, and the input is not changed.
 *
 * It changes what is shown, never what is recorded: card ids are the course's
 * note ids, so a card learned in either form is the same record. The plan of
 * a cards-only lesson is built by the same `buildGuidedPlan`, which then holds
 * only new-word screens and card steps.
 *
 * Engine's `card_only` (`play_order_pins`) is the same rule on the signed play
 * order. A lesson of the v0 pack (points and early cards) is projected as
 * above; a lesson that carries a play order (`guided-pack.v1`, `nodes`) is
 * projected as Engine's `card_only` does it: its card nodes stay in order, word
 * cards and phrase cards, its Pattern nodes go, and so do the P items of the
 * Patterns (a phrase card keeps its P item). Its card lists and its digest stay
 * as they are, so the same cards and the same records serve both forms; the
 * resume fingerprint tells the two forms apart (`guidedPlanFingerprint`).
 *
 * A Pattern is played in the separate Grammar mode (`guidedPatternOnly`).
 *
 * A lesson's card-face table (guidedCardFace.ts) may name cards that only a
 * point reads, such as the gloss list; the cards-only lesson does not load
 * them, and the table's rule is that a row for a card the lesson does not load
 * is a refusal. `guidedCardOnlyFaces` leaves those rows out.
 */
import type { GuidedCardFaceTable } from "./guidedCardFace";
import type { GuidedLesson, GuidedNode } from "./guidedPack";

export function guidedCardOnly(lesson: GuidedLesson): GuidedLesson {
  if (Array.isArray(lesson.nodes)) {
    return {
      ...lesson,
      nodes: lesson.nodes.filter((node): node is Extract<GuidedNode, { type: "card" }> => node.type === "card"),
      items: (lesson.items ?? []).filter((item) => item.kind === "phrase"),
      points: [],
      cardsOnly: true,
    };
  }
  const own = new Set(lesson.cardIds);
  return {
    ...lesson,
    preloadCardIds: lesson.preloadCardIds.filter((cardId) => own.has(cardId)),
    glossCardIds: [],
    points: [],
    cardsOnly: true,
  };
}

/**
 * The card-face table as a cards-only lesson reads it: the rows (card and token) for cards that the lesson
 * loads (`cardIds`) stay, the rest go. A card row still decides what its card shows, so a card looks the same
 * in either form; a token row only matters to a fragment or a practice item, which a cards-only lesson has
 * none of. Null stays null, and the table is not changed.
 */
export function guidedCardOnlyFaces(table: GuidedCardFaceTable | null, cardIds: readonly string[]): GuidedCardFaceTable | null {
  if (!table) return null;
  const loaded = new Set(cardIds);
  return {
    ...table,
    lessons: table.lessons.map((rows) => ({
      ...rows,
      cards: rows.cards.filter((row) => loaded.has(row.cardId)),
      tokens: rows.tokens.filter((row) => loaded.has(row.cardId)),
    })),
  };
}
