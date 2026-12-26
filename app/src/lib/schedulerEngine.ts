import { fsrs, generatorParameters, State, type Card, type Grade } from "ts-fsrs";
import type { MarkKnownEvent, ReviewEvent } from "./events";
import { getStoredRetention, type AlreadyKnownScheduling } from "./settings";
import { MAX_OFFSET_DAYS } from "./clock";
import { KNOWLEDGE_LADDER } from "./knowledgeLadder";
import { PRE_FSRS_LEARNING_STEPS } from "./learningSteps";
import { isRecallMode } from "./recallMode";

/**
 * FSRS replay engine.
 *
 * Review events are grouped by concept (nid) and replayed in (ts, id) order
 * through ts-fsrs to produce the concept's current card state. There is ONE
 * FSRS state per concept: both flip_fwd and flip_back events feed the same
 * state — `mode` rides along
 * on each event but never partitions state, so a future per-mode split
 * remains possible without losing history.
 *
 * FSRS version note: ts-fsrs is pinned via package.json/lockfile. If the
 * pinned version is ever bumped in a way that changes the algorithm, the
 * full event log must be replayed under the new version.
 *
 * Desired-retention note: `request_retention` is a
 * scheduling PARAMETER, not stored per-event, so changing it must re-derive
 * every concept's card state from the same event log under the new
 * parameter — there's no incremental update. `buildScheduler()` reads the
 * persisted retention (src/lib/settings.ts) each time the FSRS instance is
 * (re)built, and `invalidate()` (called by settings.ts on slider change)
 * drops both the FSRS instance and the replay cache so the next read
 * rebuilds `f` from the new retention and fully re-replays.
 *
 * Legacy/unknown-event tolerance: ts-fsrs's
 * `f.next()` throws synchronously on an out-of-range or non-numeric rating
 * (e.g. `0`/Manual, or a stale schema's non-1..4 value). Previously a single
 * such event anywhere in the whole log would throw inside `replay()`, and
 * because the replay promise was memoized in `cachePromise` without ever
 * being cleared on rejection, EVERY subsequent stats read (`knownSet`,
 * `dueNids`, Home's dashboard, Path's/Library's due counts) would reject
 * forever for the rest of the session — this is what surfaced as "the
 * dashboard doesn't populate anything." Two fixes below: (1) skip individual
 * malformed events during replay instead of throwing, so one bad legacy
 * event degrades gracefully rather than poisoning every stat; (2) reset the
 * memoized promise on rejection so a transient failure (e.g. IndexedDB not
 * yet ready) can be retried rather than sticking forever.
 */

const FSRS_LEARNING_STEPS = ["1m", "1d"] as const;

export let f = buildScheduler();

export function buildScheduler(
  learningSteps:
    | typeof FSRS_LEARNING_STEPS
    | typeof PRE_FSRS_LEARNING_STEPS = FSRS_LEARNING_STEPS,
  retention: number = getStoredRetention()
) {
  return fsrs(
    generatorParameters({
      request_retention: retention,
      // The app owns the pre-FSRS learning sequence as replayable evidence
      // (payload.step). At the anchored 8-hour handoff, FSRS starts with a
      // calibrated two-step curve: Again stays in minutes, Hard is sub-day,
      // Good graduates at one day, and Easy keeps FSRS's several-day seed.
      learning_steps: learningSteps,
    })
  );
}

/**
 * Synthetic FSRS Review-card seed for an effective Already-knew mark.
 * Stability is deliberately equal to the tier interval, difficulty is the
 * neutral midpoint, and due is anchored exactly at mark time + interval.
 */
export const ALREADY_KNOWN_SEED_INTERVAL_DAYS: Record<
  AlreadyKnownScheduling,
  number
> = {
  "30": 30,
  "90": KNOWLEDGE_LADDER[4].minIntervalDays,
  "180": 180,
  "365": 365,
  never: 3650,
};
const ALREADY_KNOWN_SEED_DIFFICULTY = 5;
const DAY_MS = 86_400_000;

export function resetEngine(): void {
  f = buildScheduler();
}

/** Replayed state for a single concept. */
export interface ConceptState {
  card: Card;
  reviewCount: number;
}

/** Replayed flashcard state with progress-label flags. */
export interface FlashcardConceptState extends ConceptState {
  realReview: boolean;
  proven: boolean;
  everQualified: boolean;
}

/**
 * FSRS INSTANT UNDER ADMIN FAST-FORWARD.
 *
 * `ts` is always the REAL instant an event was recorded. Replaying a warped
 * review at its real `ts` would show FSRS ~0 elapsed days, so stability never
 * grows and the fast-forward mode cannot exercise the review ladder at all —
 * which is the only reason the mode exists. Replaying it at a warped `ts`
 * would poison provenance and sync (that is the bug being fixed).
 *
 * So the two concerns are separated: the event stores real `ts` PLUS the
 * offset that was active (`clock_offset_days`), and replay reconstructs the
 * effective instant here. Consequences worth stating:
 *   - Replay stays a pure function of the log: the offset travels WITH the
 *     event, so every device derives identical card state.
 *   - Ordering still uses (ts, id) — the real causal order of the learner's
 *     actions — never the effective instant.
 *   - Because ordering and instants can therefore disagree (warp 30 days,
 *     reset to 0, review again), the effective instant is clamped to be
 *     non-decreasing per concept. ts-fsrs derives elapsed days from
 *     `now - last_review`; a backwards instant would otherwise yield a
 *     negative elapsed time and nonsense stability.
 */
export function effectiveInstantMs(ev: {
  ts: string;
  clock_offset_days?: number;
}): number {
  const base = new Date(ev.ts).getTime();
  const offset = ev.clock_offset_days;
  if (
    typeof offset !== "number" ||
    !Number.isInteger(offset) ||
    offset <= 0 ||
    offset > MAX_OFFSET_DAYS
  ) {
    return base;
  }
  return base + offset * DAY_MS;
}

/** Non-decreasing effective instant along one concept's replay chain. */
export function monotonicInstant(previousMs: number | null, currentMs: number): number {
  return previousMs !== null && currentMs < previousMs ? previousMs : currentMs;
}

/** Apply one flashcard review to a concept state, computing the progress-label
 *  flags from the pre-answer card and the step activity before the answer. */
export function stepConcept(
  state: FlashcardConceptState,
  ev: ReviewEvent,
  instantMs: number,
  stepActive: boolean
): FlashcardConceptState {
  const pre = state.card;
  const preReal = state.realReview;
  const grade = Number(ev.rating) as Grade;
  const next = f.next(pre, new Date(instantMs), grade).card;
  let proven = state.proven;
  let everQualified = state.everQualified;
  if (pre.state === State.Review && grade === 1) {
    proven = false;
  }
  if (
    pre.state === State.Review &&
    preReal &&
    grade >= 2 &&
    isRecallMode(ev.mode) &&
    !stepActive
  ) {
    proven = true;
    everQualified = true;
  }
  if (next.state !== State.Review) {
    proven = false;
  }
  return {
    card: next,
    reviewCount: state.reviewCount + 1,
    realReview: true,
    proven,
    everQualified,
  };
}

export function seedAlreadyKnownCard(
  mark: MarkKnownEvent,
  tier: AlreadyKnownScheduling
): Card {
  const intervalDays = ALREADY_KNOWN_SEED_INTERVAL_DAYS[tier];
  // Effective, not real: a mark made under fast-forward seeds its interval
  // from the same warped instant its later reviews will be replayed against.
  const markedAt = new Date(effectiveInstantMs(mark));
  return {
    due: new Date(markedAt.getTime() + intervalDays * DAY_MS),
    stability: intervalDays,
    difficulty: ALREADY_KNOWN_SEED_DIFFICULTY,
    elapsed_days: 0,
    scheduled_days: intervalDays,
    learning_steps: 0,
    reps: 1,
    lapses: 0,
    state: State.Review,
    last_review: markedAt,
  };
}
