/**
 * Pure helpers for the review-session engine. The queue itself is trivial —
 * shuffled due members, FIFO, misses re-queue at the END — so it lives as
 * component state in src/app/session/[lessonId]/SessionPageClient.tsx; this module holds
 * the decisions that must stay consistent and testable:
 *
 * - Per-appearance exercise roll: session mode "mix" pays down per-item mode
 *  debt. It guarantees typed recall at least once in every four eligible
 *  appearances, otherwise preferring the least-practised exercise and then
 *  the least-practised direction. Fixed modes always yield themselves.
 *  Typed is always English -> target.
 *
 * - Final rating for engine-graded passes (mc/typed — flip is self-graded
 *  and appends its chosen rating immediately, as before):
 *  mc pass -> 3 (Good)
 *  typed pass, no hint -> 4 (Easy)
 *  typed pass, hint used -> 3 (Good)
 *  any pass after >=1 miss -> 2 (Hard) — overrides the mode rating
 *  Wrong answers append NO event (typos happen); the word re-queues and
 *  exactly ONE review event per word is appended when it finally passes,
 *  carrying the mode that passed. That single event has no `payload.step`,
 *  so it is the word's one FSRS-replayable outcome for the session.
 */

import type { ReviewSessionMode } from "./settings";
import type { Rating } from "./events";
import {
  enabledExerciseTypes,
  exerciseTypesFromReviewMode,
  type ExerciseTypeSelection,
} from "./exerciseTypes";

export type ReviewExerciseMode = "flip" | "mc" | "typed" | "gender";

/** What one appearance of one word looks like: which exercise, and which
 *  direction (forward = target shown first / options in English). */
export interface ReviewAppearance {
  mode: ReviewExerciseMode;
  forward: boolean;
}

export type ReviewAppearanceHistoryEntry =
  | "flip_fwd"
  | "flip_back"
  | "mc_fwd"
  | "mc_back"
  | "typed"
  | "gender";

export interface PracticeCounts {
  flip: number;
  mc: number;
  typed: number;
  gender: number;
  flipFwd: number;
  flipBack: number;
  mcFwd: number;
  mcBack: number;
}

interface CachedPracticeCounts {
  length: number;
  counts: PracticeCounts;
}

const practiceCountCache = new WeakMap<
  readonly ReviewAppearanceHistoryEntry[],
  CachedPracticeCounts
>();

export function emptyPracticeCounts(): PracticeCounts {
  return {
    flip: 0,
    mc: 0,
    typed: 0,
    gender: 0,
    flipFwd: 0,
    flipBack: 0,
    mcFwd: 0,
    mcBack: 0,
  };
}

export function addHistoryEntry(
  counts: PracticeCounts,
  entry: ReviewAppearanceHistoryEntry
): void {
  const increments =
    entry === "typed"
      ? (["typed"] as const)
      : entry === "gender"
        ? (["gender"] as const)
        : entry === "flip_fwd"
          ? (["flip", "flipFwd"] as const)
          : entry === "flip_back"
            ? (["flip", "flipBack"] as const)
            : entry === "mc_fwd"
              ? (["mc", "mcFwd"] as const)
              : (["mc", "mcBack"] as const);
  if (increments.some((key) => counts[key] >= Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Review appearance history reached the safe-integer limit");
  }
  if (entry === "typed") {
    counts.typed += 1;
    return;
  }
  if (entry === "gender") {
    counts.gender += 1;
    return;
  }

  if (entry.startsWith("flip")) counts.flip += 1;
  else counts.mc += 1;

  if (entry === "flip_fwd") counts.flipFwd += 1;
  else if (entry === "flip_back") counts.flipBack += 1;
  else if (entry === "mc_fwd") counts.mcFwd += 1;
  else counts.mcBack += 1;
}

function practiceCounts(history: readonly ReviewAppearanceHistoryEntry[]): PracticeCounts {
  const cached = practiceCountCache.get(history);
  const canExtend = cached !== undefined && cached.length <= history.length;
  const counts = canExtend ? cached.counts : emptyPracticeCounts();
  const start = canExtend ? cached.length : 0;

  for (let index = start; index < history.length; index += 1) {
    addHistoryEntry(counts, history[index]);
  }

  practiceCountCache.set(history, { length: history.length, counts });
  return counts;
}

/** Build the exact sufficient statistics used by review selection. The
 * returned object is detached from the history/cache and can be persisted. */
export function practiceCountsFromHistory(
  history: readonly ReviewAppearanceHistoryEntry[]
): PracticeCounts {
  return { ...practiceCounts(history) };
}

function randomIndex(length: number, random: () => number): number {
  const roll = random();
  if (!Number.isFinite(roll) || roll <= 0) return 0;
  return Math.min(length - 1, Math.floor(roll * length));
}

function randomChoice<T>(values: readonly T[], random: () => number): T {
  return values[randomIndex(values.length, random)];
}

function leastPractisedMode(
  counts: PracticeCounts,
  random: () => number,
  genderEligible: boolean,
  enabled: readonly ReviewExerciseMode[]
): ReviewExerciseMode {
  const modes: readonly ReviewExerciseMode[] = genderEligible
    ? [...enabled, "gender"]
    : enabled;
  const minimum = Math.min(...modes.map((mode) => counts[mode]));
  const candidates = modes.filter((mode) => counts[mode] === minimum);
  return randomChoice(candidates, random);
}

function leastPractisedDirection(
  mode: "flip" | "mc",
  counts: PracticeCounts,
  random: () => number
): boolean {
  const forward = mode === "flip" ? counts.flipFwd : counts.mcFwd;
  const backward = mode === "flip" ? counts.flipBack : counts.mcBack;
  if (forward === backward) return random() < 0.5;
  return forward < backward;
}

/** Convert an appearance to the compact history representation consumed by
 *  `rollAppearance`. */
export function appearanceHistoryEntry(
  appearance: ReviewAppearance
): ReviewAppearanceHistoryEntry {
  if (appearance.mode === "typed" || appearance.mode === "gender") {
    return appearance.mode;
  }
  return `${appearance.mode}_${appearance.forward ? "fwd" : "back"}`;
}

/** Pay down at most one unit of gender debt per item in one session. This
 * prevents old histories (which predate gender evidence) from producing a
 * long run of supplementary gender prompts before lexical recall. */
export function genderEligibleThisSession(
  nid: string,
  contentEligible: boolean,
  seenNids: ReadonlySet<string>
): boolean {
  return contentEligible && !seenNids.has(nid);
}

/** Roll one appearance. Mix mode guarantees typed recall in every rolling
 *  window of four, then pays down the item's least-practised mode and
 *  direction debt. The injected random source only breaks ties. */
export function rollAppearance(
  sessionMode: ReviewSessionMode,
  history: readonly ReviewAppearanceHistoryEntry[] = [],
  random: () => number = Math.random,
  sessionHistory: readonly ReviewAppearanceHistoryEntry[] = history,
  genderEligible = false,
  typingEnabled = true
): ReviewAppearance {
  return rollAppearanceForTypes(
    exerciseTypesFromReviewMode(sessionMode, typingEnabled),
    history,
    random,
    sessionHistory,
    genderEligible
  );
}

/**
 * Roll one appearance against an arbitrary set of enabled exercise types
 * (axis 2 — see src/lib/exerciseTypes.ts).
 *
 * This is the general form. The legacy single-mode `rollAppearance` above is
 * now a thin adapter onto it, because the old four-valued mode could only
 * express five of the seven possible non-empty subsets — {flip,typed} and
 * {mc,typed} had no name at all, which is precisely what the owner's
 * independent toggles need.
 *
 * Behaviour, unchanged from the single-mode engine:
 * - Exactly ONE type enabled: that exercise every appearance. Typed is
 *   always English -> target.
 * - Two or more: per-item debt gives each word balanced practice over time,
 *   and the session history acts as a starvation fence for fresh/sparse items
 *   rotating through the queue — three consecutive non-typed prompts force
 *   the fourth typed. The fence only applies when typing is among the
 *   enabled types.
 * - Gender is a supplementary, content-driven exercise, not a user-selectable
 *   type. It is offered only alongside typing, preserving the inherited rule
 *   that a typing-free rotation is also gender-free.
 */
export function rollAppearanceForTypes(
  selection: ExerciseTypeSelection,
  history: readonly ReviewAppearanceHistoryEntry[] = [],
  random: () => number = Math.random,
  sessionHistory: readonly ReviewAppearanceHistoryEntry[] = history,
  genderEligible = false
): ReviewAppearance {
  return rollAppearanceFromCounts(
    selection,
    practiceCounts(history),
    random,
    sessionHistory.slice(-3),
    genderEligible
  );
}

/** Roll from the persisted exact counts plus the three-entry starvation
 * fence. This is behavior-identical to rollAppearanceForTypes, including tie
 * breaking and direction balance, while remaining bounded after arbitrarily
 * many appearances. */
export function rollAppearanceFromCounts(
  selection: ExerciseTypeSelection,
  counts: Readonly<PracticeCounts>,
  random: () => number = Math.random,
  sessionLastThree: readonly ReviewAppearanceHistoryEntry[] = [],
  genderEligible = false
): ReviewAppearance {
  const enabled = enabledExerciseTypes(selection) as ReviewExerciseMode[];
  const typedEnabled = selection.typed === true;

  if (enabled.length === 1) {
    const only = enabled[0];
    if (only === "typed") return { mode: "typed", forward: false };
    return { mode: only, forward: random() < 0.5 };
  }

  const lastThree = sessionLastThree.slice(-3);
  if (typedEnabled && lastThree.length === 3 && !lastThree.includes("typed")) {
    return { mode: "typed", forward: false };
  }

  const mode = leastPractisedMode(
    counts,
    random,
    genderEligible && typedEnabled,
    enabled
  );
  if (mode === "typed" || mode === "gender") return { mode, forward: false };
  return { mode, forward: leastPractisedDirection(mode, counts, random) };
}

/** Rating for an engine-graded pass (mc/typed). `missedBefore` = the word
 *  missed at least once this session (any mode) — it finally passed, so it
 *  gets Hard regardless of how it passed. */
export function reviewPassRating(
  mode: "mc" | "typed",
  hintUsed: boolean,
  missedBefore: boolean
): Rating {
  if (missedBefore) return 2;
  if (mode === "mc") return 3;
  return hintUsed ? 3 : 4;
}
