/**
 * A word's rung in the reader, derived from its card rather than remembered
 * separately.
 *
 * The reader used to keep its own marks in localStorage while the course
 * derived a completely separate ladder from scheduled interval days — two
 * records of one fact, guaranteed to drift the moment a learner studied a word
 * anywhere else. `knowledgeLadder.ts` has said so all along: "The reader color
 * gradient and every maturity decision should consume this ordered data
 * directly."
 *
 * So a word that has a card takes its rung from the card, and a maturing
 * interval turns the word green on its own with nobody marking anything. A
 * word with NO card keeps its local mark, because there is nothing to derive
 * from and a learner's note about a word the course has never seen is still
 * worth honouring.
 *
 * WHY THE TWO LADDERS DO NOT LINE UP ONE-TO-ONE. The reader's rungs are about
 * reading — can I go past this word — while KNOWLEDGE_LADDER's are about
 * recall. `familiar` (7 days) and `learning` (0 days) are both words you would
 * still stumble over on a page, so both read as Learning. The top is the one
 * that matters and it is exact: KNOWN is `mature`, 90 days, the same threshold
 * the already-known seed uses, so a word the reader calls known and a word FSRS
 * matured are the same word in the same state.
 *
 * THE RUNGS ARE NOT WHAT IS SHOWN. They decide what a tap undoes and what
 * coverage counts, as before. The name and colour on the page are the course's
 * own: `readerMark` below.
 */

import type { SchedulerCardSnapshot } from "../scheduler";
import { KNOWLEDGE_LADDER } from "../knowledgeLadder";
import type { ProgressLabel } from "../progressPresentation";
import type { KnownLevel } from "@/components/reader/SectionReader";

/** Reader rungs, named so the mapping below reads as prose. */
const LEARNING: KnownLevel = 3;
const ALMOST: KnownLevel = 4;
const KNOWN: KnownLevel = 5;

/** Interval thresholds, read from the canonical ladder rather than repeated.
 *  [1] learning >= 0, [2] familiar >= 7, [3] known >= 30, [4] mature >= 90. */
const KNOWN_DAYS = KNOWLEDGE_LADDER[3].minIntervalDays ?? 30;
const MATURE_DAYS = KNOWLEDGE_LADDER[4].minIntervalDays ?? 90;

/**
 * The rung a card earns, or `null` when there is no card to earn one.
 *
 * `null` is not "unknown": it means the course has never scheduled this word,
 * so the reader's own mark is the only thing anyone knows about it.
 */
export function levelFromCard(
  snapshot: SchedulerCardSnapshot | undefined
): KnownLevel | null {
  if (!snapshot) return null;
  const { progressState, scheduledDays } = snapshot;

  // "new" means there is no FSRS state at all, and `schedulerStateByNid`
  // returns a row for EVERY nid it is asked about -- so this, not `undefined`,
  // is what a word the course has never scheduled looks like. An early version
  // read it as "staged but unstudied" and painted nearly all of a section's words
  // Seen, with coverage reporting 0% known.
  //
  // Staging cannot be detected here in any case: custom_add adds a nid to a
  // list and creates no card, so a staged word and an untouched one are the
  // same row. Anything wanting to show "in your queue" has to ask the queue.
  if (progressState === "new") return null;

  // Marked already-known seeds a card at the configured interval and is
  // deliberately NOT special-cased here: it flows through the same thresholds
  // as everything else, so lowering that setting to 30 days honestly shows the
  // word as Almost rather than asserting Known on the strength of a checkbox.
  if (scheduledDays >= MATURE_DAYS) return KNOWN;
  if (scheduledDays >= KNOWN_DAYS) return ALMOST;
  // Everything below 30 days reads as Learning, `familiar` included. On a page
  // a word you would recall after a week is still a word you stop at, so the
  // reader has no use for the distinction the course draws at 7 days.
  return LEARNING;
}

/** The rungs of a section, with the course's name for every word that has a card. */
export class DerivedLevels extends Map<number, KnownLevel> {
  readonly cardNames = new Map<number, ProgressLabel>();
}

/**
 * The name a word is shown under. Nothing stored changes by it.
 *
 * `known` is a mark of Known made by hand, which is the course's Already knew;
 * only a card that has itself reached Known says more. Otherwise a card's own
 * name wins, and a word without a card that was marked in any other way (the
 * old Seen, Learning and Almost) is Learning, never New.
 */
export function readerMark({ card, known, marked }: {
  card?: ProgressLabel;
  known: boolean;
  marked: boolean;
}): ProgressLabel {
  if (known) return card === "known" ? "known" : "alreadyKnew";
  if (card && card !== "new") return card;
  return marked ? "learning" : "new";
}

/** What one word of a section shows, from its rungs and the mark on this one occurrence. */
export function sectionMark(
  levels: ReadonlyMap<number, KnownLevel>,
  realizationId: number | null,
  instance?: KnownLevel
): ProgressLabel {
  const card = levels instanceof DerivedLevels && realizationId !== null ? levels.cardNames.get(realizationId) : undefined;
  const level = (realizationId === null ? undefined : levels.get(realizationId)) ?? 1;
  return readerMark({
    card,
    // With a card the rung is the card's, not a mark made by hand.
    known: instance === KNOWN || (instance === undefined && !card && level === KNOWN),
    marked: (instance ?? level) > 1,
  });
}

/**
 * Merge derived rungs over a section's local marks.
 *
 * The card wins wherever there is one. This is the whole point: one record of
 * one fact. A local mark on a word that later gained a card is not deleted,
 * merely outranked -- which matters because the log is append-only everywhere
 * else in this app and silently dropping a learner's note would be the odd one
 * out.
 */
export function mergeDerived(
  local: ReadonlyMap<number, KnownLevel>,
  derived: ReadonlyMap<string, SchedulerCardSnapshot>
): DerivedLevels {
  const merged = new DerivedLevels(local);
  for (const [nid, snapshot] of derived) {
    const level = levelFromCard(snapshot);
    if (level === null) continue;
    // Number("") is 0 and Number.isFinite(0) is true, so a blank or padded
    // key would quietly become realization id 0. Match the shape instead.
    if (!/^\d+$/.test(nid)) continue;
    merged.set(Number(nid), level);
    merged.cardNames.set(Number(nid), snapshot.label);
  }
  return merged;
}
