/**
 * The example line of a Pattern card: each P item's example lines are a
 * pool, its `examples` bank (which holds the first example). Every time the example card plays, its line is drawn at
 * random from the bank lines whose words the learner has already met; there is no fixed first line. The draw avoids the
 * line the same item showed last in this running app, when another line is eligible. The drawn line supplies its active
 * production. Unmarked v1 uses the separate fragment or waits. The last line and each play's displayed pair are
 * gone after a reload; each item keeps the pairs of its live plays and of its newest other plays only
 * (`PATTERN_EXAMPLE_PLAYS_PER_ITEM`). With no eligible line, the card shows the first example. Pure helpers, no UI.
 */

import { checkpointKey, type CheckpointContext } from "./checkpointIdentity";
import type { GuidedItemPair, GuidedLesson, GuidedPItem } from "./guidedPack";
import { guidedRandom, type GuidedItem, type GuidedSessionState } from "./guidedSession";

/** The memory key of a P item: its language and id. */
export function patternExampleKey(language: string, itemId: string): string {
  return `${language}\u0000${itemId}`;
}

function cardOf(item: GuidedItem, phrases: ReadonlySet<string>): string | null {
  if (item.kind === "card_step" || item.kind === "new_word") return item.cardId;
  if (item.kind === "production") return item.cardId ?? null;
  if (item.kind === "fragment" && phrases.has(item.pointId)) return item.pointId;
  return null;
}

/**
 * The cards the learner had met when the example card of `itemId` was shown: learned before the session, or shown in it
 * before that card (a word card with a step played, or a phrase whose card or typed step was played). The steps after the
 * example card do not count, so the example card and the typed step of one play read the same cards. A card the session
 * plays (it has card steps, or is a phrase's card) counts only once shown, even if it is learned by the time the lesson
 * data is loaded again.
 */
export function playOrderMetCards(
  lesson: Pick<GuidedLesson, "items">,
  session: Pick<GuidedSessionState, "played" | "queue">,
  learnedCards: ReadonlySet<string>,
  itemId: string
): Set<string> {
  const phrases = new Set((lesson.items ?? []).filter((entry) => entry.kind === "phrase").map((entry) => entry.itemId));
  const played = new Set<string>();
  for (const item of [...session.played, ...session.queue]) {
    if (item.kind === "card_step" || item.kind === "production" || (item.kind === "fragment" && phrases.has(item.pointId))) {
      const cardId = cardOf(item, phrases);
      if (cardId !== null) played.add(cardId);
    }
  }
  const met = new Set([...learnedCards].filter((cardId) => !played.has(cardId)));
  const at = session.played.findIndex((item) => item.kind === "fragment" && item.pointId === itemId && item.index === 1);
  for (const item of at === -1 ? session.played : session.played.slice(0, at)) {
    const cardId = cardOf(item, phrases);
    if (cardId !== null) met.add(cardId);
  }
  return met;
}

/**
 * One draw: the line, its place in the bank (null when the line shown is not in the bank) and whether it is the fallback
 * (no line was eligible, so the first example is shown).
 */
export interface PatternExampleDraw {
  index: number | null;
  pair: GuidedItemPair;
  fallback: boolean;
}

/** The place of a pair in the item's bank, by value; null when the bank does not hold it. */
function bankIndexOf(item: GuidedPItem, pair: GuidedItemPair): number | null {
  const at = item.examples.findIndex((entry) => entry.front.text === pair.front.text && entry.back === pair.back);
  return at === -1 ? null : at;
}

/**
 * Draw the example line of a P item: a bank line whose every card word is met (and whose `availableAfterCard`, if any,
 * is met), at random by `random`. When the pick is `avoid` and another line is eligible, a second pick among the others
 * replaces it. A phrase's own card counts as met (its fragment card showed it). No eligible line: the first example.
 */
export function drawPatternExample(item: GuidedPItem, met: (cardId: string) => boolean, random: () => number, avoid: number | null = null): PatternExampleDraw {
  const known = (cardId: string) => met(cardId) || (item.kind === "phrase" && cardId === item.itemId);
  const eligible = item.examples.flatMap((pair, index) =>
    pair.front.parts.every((part) => part.cardId === undefined || known(part.cardId)) && (pair.availableAfterCard === undefined || known(pair.availableAfterCard)) ? [index] : []
  );
  if (eligible.length === 0) return { index: bankIndexOf(item, item.firstExample), pair: item.firstExample, fallback: true };
  const pick = (from: number[]) => from[Math.min(from.length - 1, Math.floor(random() * from.length))];
  let index = pick(eligible);
  if (index === avoid && eligible.length > 1) index = pick(eligible.filter((entry) => entry !== avoid));
  return { index, pair: item.examples[index], fallback: false };
}

type PlayOrderExampleDraw = PatternExampleDraw & { avoid: number | null };
type ExamplePlay = { avoid: number | null; pair: GuidedItemPair };
type ExampleHistory = { lastIndex: number | null; plays: Map<string, ExamplePlay> };

/**
 * The most plays of one item that no session slot holds, kept in this running app. A play stays while its
 * session can still be resumed: each session slot (`patternExampleSlot`, the session's checkpoint slot) holds one live
 * play, and opening a play in a slot releases that slot's older play from every item once no other slot holds it
 * (`openPlay`). So an item keeps one play per slot it was shown in, a paused Learn play and a standalone Grammar play
 * side by side, however many plays of the item come and go. Eight is the backstop for plays no slot holds (a screen
 * mounted without its session, as in tests): past it the oldest of them goes first, and a play a slot holds is never
 * evicted. A play whose example view commits again becomes the newest. An evicted play is read as a play this app
 * never recorded (the item's last index). The item's last index is never evicted.
 */
export const PATTERN_EXAMPLE_PLAYS_PER_ITEM = 8;

/**
 * The session slot of a play order session: its checkpoint slot (`checkpointKey`: product, account, language, lesson
 * and mode), which holds one session. A launch's pacing (its word count), typing and access mode, the content version
 * and the plan are not part of it, so a resume after any of them changed is the same play in the same slot.
 */
export function patternExampleSlot(context: CheckpointContext): string {
  return checkpointKey(context);
}

/** Example commits for this running app, keyed by language, item and play seed. */
export class PatternExampleMemory {
  private readonly history = new Map<string, ExampleHistory>();
  /** The live play of each session slot. */
  private readonly slots = new Map<string, string>();

  /**
   * A play order session opened (fresh or resumed) in `slot`: its seed is the slot's live play. The slot's older play
   * is released from every item once no other slot holds it (its last live owner is gone).
   */
  openPlay(slot: string, seed: string): void {
    const previous = this.slots.get(slot);
    this.slots.set(slot, seed);
    if (previous === undefined || previous === seed) return;
    if ([...this.slots.values()].includes(previous)) return;
    for (const history of this.history.values()) history.plays.delete(previous);
  }

  /** A known play keeps its original exclusion. A fresh play avoids the last recorded index. */
  avoidFor(key: string, seed: string): number | null {
    const history = this.history.get(key);
    const play = history?.plays.get(seed);
    return play ? play.avoid : history?.lastIndex ?? null;
  }

  /** The pair this play actually showed, even if another play has since committed. */
  displayedPair(key: string, seed: string): GuidedItemPair | undefined {
    return this.history.get(key)?.plays.get(seed)?.pair;
  }

  record(key: string, seed: string, { avoid, index, pair }: PlayOrderExampleDraw): void {
    let history = this.history.get(key);
    if (!history) {
      history = { lastIndex: null, plays: new Map() };
      this.history.set(key, history);
    }
    const play = history.plays.get(seed);
    if (play) {
      // A new commit can change what was visible, but only a play's first commit affects future draws.
      play.pair = pair;
      // The play is on the screen again (a resumed play), so it becomes the newest and the last to be evicted.
      history.plays.delete(seed);
      history.plays.set(seed, play);
      return;
    }
    history.plays.set(seed, { avoid, pair });
    history.lastIndex = index;
    // Past the backstop, the oldest plays no slot holds go first (insertion order); a held play and `lastIndex` stay.
    const live = new Set(this.slots.values());
    const loose = [...history.plays.keys()].filter((entry) => !live.has(entry));
    for (let excess = history.plays.size - PATTERN_EXAMPLE_PLAYS_PER_ITEM; excess > 0 && loose.length > 0; excess -= 1) history.plays.delete(loose.shift()!);
  }
}

/** The app's example history (cleared by a reload). */
export const patternExampleMemory = new PatternExampleMemory();

/**
 * Draw the example card's line, or reconstruct it at the typed step when this app has no record for the play.
 * The bank and the words met before the example card determine eligibility. The draw uses the seed and item id.
 * The caller records a draw only after the example view commits.
 */
export function playOrderExample(input: {
  language: string;
  lesson: Pick<GuidedLesson, "items">;
  item: GuidedPItem;
  session: Pick<GuidedSessionState, "seed" | "played" | "queue">;
  learnedCards: ReadonlySet<string>;
  memory?: PatternExampleMemory;
}): PlayOrderExampleDraw {
  const { item, session } = input;
  const memory = input.memory ?? patternExampleMemory;
  const avoid = memory.avoidFor(patternExampleKey(input.language, item.itemId), session.seed);
  const met = playOrderMetCards(input.lesson, session, input.learnedCards, item.itemId);
  const draw = drawPatternExample(item, (cardId) => met.has(cardId), guidedRandom(`${session.seed}\u0000example\u0000${item.itemId}`), avoid);
  return { ...draw, avoid };
}

/** Where the last review of each Pattern drew its line, by `patternExampleKey` (gone after a reload). */
const lastReviewExample = new Map<string, number>();

/**
 * The line of a review's card: one random draw, not the line shown last for this Pattern
 * when another is open. With nothing open, the Pattern's own two sides: its first example may hold a word the learner
 * hasn't met.
 */
export function reviewPatternExample(language: string, item: GuidedPItem, met: (cardId: string) => boolean, random: () => number = Math.random): GuidedItemPair {
  const key = patternExampleKey(language, item.itemId);
  const draw = drawPatternExample(item, met, random, lastReviewExample.get(key) ?? null);
  if (draw.fallback) return { front: item.front, back: item.back };
  if (draw.index !== null) lastReviewExample.set(key, draw.index);
  return draw.pair;
}
