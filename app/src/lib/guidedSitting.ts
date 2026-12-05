/**
 * A Guided v1 Learn sitting: at most N new items of a
 * lesson's play order, N being the learner's Learn count. Pure: no storage, no UI. The planner (guidedSequence.ts) and
 * the pacing (playOrderSession.ts) are unchanged; this module cuts the planner's queue into sittings.
 *
 * An item is a unit of the plan (`playOrderUnitKey`) with a step that teaches: a word card with card steps, a phrase,
 * a Pattern. A unit whose only entries are new-word screens (a learned card shown again as a second sense, the
 * planner's show-only entry) is a refresher: it rides with an item and never counts toward N. So is a learned card's
 * phrase shown again as a second sense: the planner gives it its fragment and production steps
 * (guidedSequence.ts:105-112), and only the learner's learned cards tell it from a new phrase.
 *
 * A checkpoint saved before sittings has no `sitting`: it plays to its end as stored, with no migration. Sittings apply to new launches and to checkpoints written by this code. Such a
 * checkpoint's counter counts its stored queue's units, labelled items too.
 */

import type { GuidedLesson } from "./guidedPack";
import type { GuidedItem, GuidedSessionState } from "./guidedSession";
import { playOrderProgress, playOrderUnitKey } from "./playOrderSession";

/** Stored in the Guided checkpoint state as `sitting`. */
export interface GuidedSitting {
  v: 1;
  origin: "planned";
  n: number;
  /** The sitting's items in selection order. */
  itemKeys: string[];
  /** Refresher key to the item it rides with. */
  attach: Record<string, string>;
  /** Every key of the visit's earlier sittings. */
  priorKeys: string[];
}

/** The Learn count when neither the launch nor the setting gives one (content.ts, DEFAULT_LEARN_COUNT). */
export const GUIDED_SITTING_DEFAULT_SIZE = 5;

const positiveWhole = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/**
 * N of a launch. `count` is the launch's count as GuidedLessonSwitch passes it. 0 builds no sitting; a missing or rejected count takes the
 * stored Learn count, else 5.
 */
export function guidedSittingSize(count: unknown, storedLearnCount: unknown): number {
  if (count === 0) return 0;
  if (positiveWhole(count)) return count;
  if (positiveWhole(storedLearnCount)) return storedLearnCount;
  return GUIDED_SITTING_DEFAULT_SIZE;
}

/**
 * Where a launch's count came from: the daily learn count under its conditions, or
 * navigation.count. GuidedLessonSwitch passes it with the count, so equal values from the two sources stay apart.
 */
export interface GuidedSittingLaunch {
  count: unknown;
  source: "pc3" | "navigation";
}

/** The launch count of a play-order lesson as GuidedLessonSwitch resolves it (unchanged rule, AMENDMENT-PC3), with its source. */
export function guidedLaunchCount<C>(
  daily: { reviewCount: number | "all"; learnCount: number; learnLessonId?: string | null } | null | undefined,
  lessonId: string,
  navigationCount: C,
): { count: C | number; source: GuidedSittingLaunch["source"] } {
  return daily?.reviewCount === 0 && daily.learnCount > 0 && daily.learnLessonId === lessonId
    ? { count: daily.learnCount, source: "pc3" }
    : { count: navigationCount, source: "navigation" };
}

/**
 * N of the next sitting, resolved when Continue is chosen: the count again for a launch,
 * else the stored Learn count read at that moment (else 5).
 */
export function guidedContinueSize(launch: GuidedSittingLaunch, storedLearnCount: unknown): number {
  return guidedSittingSize(launch.source === "pc3" ? launch.count : undefined, storedLearnCount);
}

interface Unit {
  key: string;
  pattern: boolean;
  /** The unit keys a Pattern requires (its node's requiredCardIds as a card or a phrase). */
  requires: string[];
  refresher: boolean;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The units of a queue in first-appearance order, classified as the planner emits them and by the learner's learned
 * cards: a unit of a learned card (a second sense shown again) is a refresher, whatever its steps.
 */
export function guidedSittingUnits(items: readonly GuidedItem[], lesson: GuidedLesson, learnedCards: ReadonlySet<string> = NONE): Unit[] {
  const order: string[] = [];
  const byKey = new Map<string, Unit>();
  const learnedUnit = (key: string) =>
    (lesson.nodes ?? []).some((entry) => entry.type === "card" && learnedCards.has(entry.cardId) && (key === `card:${entry.cardId}` || key === `item:${entry.cardId}`));
  for (const item of items) {
    const key = playOrderUnitKey(item);
    if (key === null) continue;
    const known = byKey.get(key);
    if (known) {
      if (item.kind !== "new_word" && !learnedUnit(key)) known.refresher = false;
      continue;
    }
    const node = (lesson.nodes ?? []).find((entry) => entry.type === "pattern" && `item:${entry.pointId}` === key);
    const requires = node?.type === "pattern" ? node.requiredCardIds.flatMap((cardId) => [`card:${cardId}`, `item:${cardId}`]) : [];
    order.push(key);
    byKey.set(key, { key, pattern: node !== undefined, requires, refresher: item.kind === "new_word" || learnedUnit(key) });
  }
  return order.map((key) => byKey.get(key)!);
}

/**
 * The next sitting: the next n new items in lesson order. A Pattern waits while one of
 * its prerequisites is a new unit of this remainder that is neither seen nor taken; it is taken as soon as that
 * prerequisite is taken in the same walk, if room remains. A refresher rides with the next item taken after it, or
 * with the last one when no new unit follows it; it waits for the next sitting when the sitting is full first. With no
 * new unit left there is no sitting (itemKeys empty): the lesson ends. N is a hard cap: a Pattern left
 * after the n items, waiting for a prerequisite or not, stays in the rest for the next sitting (R5.10).
 */
export function selectGuidedSitting(
  items: readonly GuidedItem[],
  lesson: GuidedLesson,
  n: number,
  seen: ReadonlySet<string>,
  priorKeys: readonly string[],
  learnedCards: ReadonlySet<string> = NONE,
): GuidedSitting {
  const prior = new Set(priorKeys);
  const units = guidedSittingUnits(items, lesson, learnedCards).filter((unit) => !prior.has(unit.key));
  const sitting: GuidedSitting = { v: 1, origin: "planned", n, itemKeys: [], attach: {}, priorKeys: [...priorKeys] };
  if (n <= 0) return sitting;
  const fresh = units.filter((unit) => !unit.refresher);
  if (fresh.length === 0) return sitting;
  const remainderNew = new Set(fresh.map((unit) => unit.key));
  const taken = new Set<string>();
  const waits = (unit: Unit) => unit.pattern && unit.requires.some((key) => remainderNew.has(key) && !taken.has(key) && !seen.has(key));
  let pending: string[] = [];
  let waiting: Unit[] = [];
  const take = (unit: Unit) => {
    sitting.itemKeys.push(unit.key);
    taken.add(unit.key);
    for (const key of pending) sitting.attach[key] = unit.key;
    pending = [];
    let freed = waiting.find((entry) => !waits(entry));
    while (freed && sitting.itemKeys.length < n) {
      waiting = waiting.filter((entry) => entry !== freed);
      sitting.itemKeys.push(freed.key);
      taken.add(freed.key);
      freed = waiting.find((entry) => !waits(entry));
    }
  };
  let full = false;
  for (const [index, unit] of units.entries()) {
    if (sitting.itemKeys.length >= n) {
      const rest = units.slice(index);
      full = rest.some((entry) => !entry.refresher);
      if (!full) pending.push(...rest.map((entry) => entry.key));
      break;
    }
    if (unit.refresher) {
      pending.push(unit.key);
      continue;
    }
    if (waits(unit)) {
      waiting.push(unit);
      continue;
    }
    take(unit);
  }
  if (sitting.itemKeys.length === 0) {
    // Only possible with a prerequisite cycle: take the first new unit.
    waiting = waiting.filter((entry) => entry.key !== fresh[0].key);
    take(fresh[0]);
  }
  if (!full) {
    const last = sitting.itemKeys[sitting.itemKeys.length - 1];
    for (const key of pending) sitting.attach[key] = last;
  }
  return sitting;
}

/** The keys a sitting plays: its items and the refreshers riding with them. */
export function guidedSittingKeys(sitting: GuidedSitting): Set<string> {
  return new Set([...sitting.itemKeys, ...Object.keys(sitting.attach)]);
}

/** Split a queue into the sitting's entries (planner order kept) and the rest of the visit. */
export function splitGuidedSitting(items: readonly GuidedItem[], sitting: GuidedSitting): { queue: GuidedItem[]; rest: GuidedItem[] } {
  const keys = guidedSittingKeys(sitting);
  const inSitting = (item: GuidedItem) => keys.has(playOrderUnitKey(item) ?? "");
  return { queue: items.filter(inSitting), rest: items.filter((item) => !inSitting(item)) };
}

/**
 * What the rest of the visit holds after a sitting: "none" when no new unit is left (the visit is
 * over), "patterns" when every new unit left is a Pattern (waiting for a prerequisite or not), else "words". The end
 * of a sitting offers Continue unless it is "none"; there Done keeps the place when it is "patterns".
 */
export function guidedSittingRemaining(rest: readonly GuidedItem[], lesson: GuidedLesson, learnedCards: ReadonlySet<string> = NONE): "none" | "patterns" | "words" {
  const left = guidedSittingUnits(rest, lesson, learnedCards).filter((unit) => !unit.refresher);
  if (left.length === 0) return "none";
  return left.every((unit) => unit.pattern) ? "patterns" : "words";
}

/**
 * The counter of a sitting: items finished out of the sitting's items. An item is finished when no entry
 * of its own key, and none of a refresher riding with it, is queued. `partial` is the share of the current unit done.
 */
export function guidedSittingProgress(
  sitting: GuidedSitting,
  session: Pick<GuidedSessionState, "played" | "queue">,
): { completed: number; total: number; partial: number; unit: "item" | "items" } {
  const queued = new Set(session.queue.map((item) => playOrderUnitKey(item) ?? ""));
  const open = (key: string) => queued.has(key) || Object.entries(sitting.attach).some(([ride, on]) => on === key && queued.has(ride));
  const total = sitting.itemKeys.length;
  const completed = sitting.itemKeys.filter((key) => !open(key)).length;
  const current = session.queue[0];
  const key = current ? playOrderUnitKey(current) : null;
  let partial = 0;
  if (key) {
    const done = session.played.filter((item) => playOrderUnitKey(item) === key).length;
    const left = session.queue.filter((item) => playOrderUnitKey(item) === key).length;
    partial = done / (done + left);
  }
  return { completed, total, partial, unit: total === 1 ? "item" : "items" };
}

/** The counter's unit: "item" for a total of one, "items" otherwise, visible and in the accessible text. */
export const GUIDED_ITEMS = { one: "item", other: "items" } as const;

/**
 * The counter of a play-order session: a sitting's items (guidedSittingProgress), or, for a session
 * without a valid sitting (a checkpoint saved before sittings, played as stored, R6), the stored queue's own units
 * (playOrderProgress, unchanged). Both are labelled items.
 */
export function guidedCounter(
  sitting: GuidedSitting | null | undefined,
  session: Pick<GuidedSessionState, "played" | "queue">,
): { completed: number; total: number; partial: number; label: typeof GUIDED_ITEMS } {
  if (sitting) {
    const { completed, total, partial } = guidedSittingProgress(sitting, session);
    return { completed, total, partial, label: GUIDED_ITEMS };
  }
  return { ...playOrderProgress(session), label: GUIDED_ITEMS };
}

/** A stored sitting that fails this check is treated as absent: the checkpoint plays as stored. */
export function isGuidedSitting(value: unknown): value is GuidedSitting {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  const strs = (a: unknown): a is string[] => Array.isArray(a) && a.every((key) => typeof key === "string");
  if (o.v !== 1 || o.origin !== "planned") return false;
  if (typeof o.n !== "number" || !Number.isInteger(o.n) || o.n < 0) return false;
  if (!strs(o.itemKeys) || !strs(o.priorKeys)) return false;
  if (new Set(o.itemKeys).size !== o.itemKeys.length) return false;
  const items = new Set(o.itemKeys);
  if (o.priorKeys.some((key) => items.has(key))) return false;
  if (typeof o.attach !== "object" || o.attach === null || Array.isArray(o.attach)) return false;
  for (const [ride, on] of Object.entries(o.attach as Record<string, unknown>)) {
    if (typeof on !== "string" || !items.has(on) || items.has(ride)) return false;
  }
  return true;
}
