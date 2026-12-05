import { createEmptyCard, fsrs, generatorParameters, State, type Card, type Grade } from "ts-fsrs";
import { reportHidesCard } from "./reportReasons";
import {
  loadAll,
  loadMarkKnown,
  loadMarkUnknown,
  loadReportErrors,
  loadReportRetracts,
  loadProgressResets,
  getEventLanguage,
  isClozeReviewEvent,
  type MarkKnownEvent,
  type MarkUnknownEvent,
  type ReviewEvent,
} from "./events";
import {
  memberFingerprint,
  legacyFingerprint,
  cardHash,
  cachedContentIndex,
  courseFormatFor,
  loadCardHashes,
  memberCardHash,
  type LanguageCode,
  type LessonMember,
  type MemberTriple,
} from "./content";
import {
  getStoredAlreadyKnownScheduling,
  getStoredRetention,
  subscribeAlreadyKnownScheduling,
  subscribeRetention,
  type AlreadyKnownScheduling,
} from "./settings";
import { MAX_OFFSET_DAYS, schedulingToday } from "./clock";
import {
  deriveProgressLabel,
  deriveProgressState,
  type ProgressLabel,
  type ProgressState,
} from "./progressPresentation";
import { KNOWLEDGE_LADDER } from "./knowledgeLadder";
import { accountOwnedStorageKey, getActiveAccountId, type LocalAccountId } from "./localNamespace";
import {
  deriveLearningSteps,
  PRE_FSRS_LEARNING_STEPS,
  type PendingLearningStep,
  type PendingLearningPhase,
} from "./learningSteps";
import { isRecallMode } from "./recallMode";

/**
 * Progress events belong to the language studied. Older events without a language stay in the
 * log and are excluded from replay.
 */
function eventLang(ev: { lang?: string }): string | null {
  return ev.lang ?? null;
}

/**
 * Ignore review and known-word events before the static progress cutoff. A later progress
 * reset advances the cutoff. Card reports are independent of progress and remain in effect.
 */
const PROGRESS_EPOCH = "2026-07-07T18:10:25Z";

/**
 * Use the later of the static cutoff and the latest progress reset. Replay progress events at
 * or after that cutoff. Card reports and unrelated account events are independent of this
 * cutoff.
 */
export async function progressEpoch(): Promise<string> {
  const account = getActiveAccountId();
  const resets = await loadProgressResets();
  let epoch = PROGRESS_EPOCH;
  for (const ev of resets) {
    if (ev.ts > epoch) epoch = ev.ts;
  }
  recordReplayedEpoch(account, epoch);
  return epoch;
}

/** localStorage, per account: the progress epoch this device last replayed. */
export const REPLAYED_EPOCH_STORAGE_KEY = "polku-progress-epoch";

/**
 * The progress epoch this device last replayed for the active account, read
 * without loading the event log. A first paint that shows what the device
 * remembered (the lake features it last found open) accepts only what was
 * remembered in this epoch. progressEpoch() records it, so it moves on as
 * soon as anything re-derives after a local or synced reset. Null before the
 * first replay, or when storage can't be read.
 */
export function replayedProgressEpoch(): string | null {
  try {
    return window.localStorage.getItem(accountOwnedStorageKey(REPLAYED_EPOCH_STORAGE_KEY));
  } catch {
    return null;
  }
}

function recordReplayedEpoch(account: LocalAccountId, epoch: string): void {
  // The account changed during the replay: the next replay records the new one.
  if (getActiveAccountId() !== account) return;
  try {
    const key = accountOwnedStorageKey(REPLAYED_EPOCH_STORAGE_KEY, account);
    if (window.localStorage.getItem(key) !== epoch) window.localStorage.setItem(key, epoch);
  } catch {
    // No storage here (a worker, a test): readers that need the epoch await progressEpoch().
  }
}

function beforeEpoch(ev: { ts: string }, epoch: string): boolean {
  return ev.ts < epoch; // ISO-8601 UTC strings compare lexically
}

/**
 * FSRS replay engine (see././docs/event-log.md "Replay").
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
 * full event log must be re-replayed under the new version (see
 * docs/event-log.md "FSRS version pinning").
 *
 * Desired-retention note (Task 19, /settings): `request_retention` is a
 * scheduling PARAMETER, not stored per-event, so changing it must re-derive
 * every concept's card state from the same event log under the new
 * parameter — there's no incremental update. `buildScheduler` reads the
 * persisted retention (src/lib/settings.ts) each time the FSRS instance is
 * (re)built, and `invalidate` (called by settings.ts on slider change)
 * drops both the FSRS instance and the replay cache so the next read
 * rebuilds `f` from the new retention and fully re-replays.
 *
 * Legacy/unknown-event tolerance (task 18 dashboard-population fix): ts-fsrs's
 * `f.next` throws synchronously on an out-of-range or non-numeric rating
 * (e.g. `0`/Manual, or a stale schema's non-1.4 value). Previously a single
 * such event anywhere in the whole log would throw inside `replay`, and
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

let f = buildScheduler();

function buildScheduler(
  learningSteps:
    | typeof FSRS_LEARNING_STEPS
    | typeof PRE_FSRS_LEARNING_STEPS = FSRS_LEARNING_STEPS
) {
  return fsrs(
    generatorParameters({
      request_retention: getStoredRetention(),
      // The app owns the pre-FSRS learning sequence as replayable evidence
      // (payload.step). At the anchored 8-hour handoff, FSRS starts with a
      // Again stays in minutes and Hard within a day.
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

// Keep the live FSRS instance in sync with the persisted retention setting
// even if some other tab/component changes it without going through this
// module's invalidate() (belt-and-suspenders — settings.ts also calls
// invalidate() directly on change).
if (typeof window !== "undefined") {
  subscribeRetention(() => {
    invalidate();
  });
  subscribeAlreadyKnownScheduling(() => {
    invalidate();
  });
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

/** Compatibility name for the per-card scheduling state (FSRS maturity), not a learner-facing label. */
export type CardState = ProgressState;

/** One bulk scheduler-derived row consumed by the course-state aggregator. */
export interface SchedulerCardSnapshot {
  progressState: CardState;
  due: boolean;
  /** Epoch milliseconds for the current FSRS due date, or null when unscheduled. */
  dueAt: number | null;
  /** FSRS review outcomes; pre-FSRS learning evidence is counted separately. */
  reviewsCompleted: number;
  /** Current FSRS interval in days, 0 when unscheduled. The KNOWLEDGE_LADDER
   *  rungs are defined in these units, so anything presenting that ladder --
   *  the reader's word colouring among them -- needs the number itself and not
   *  only the coarser progressState derived from it. */
  scheduledDays: number;
  /** Four-way learner-facing progress label from B2 deriveProgressLabel. */
  label: ProgressLabel;
  /** At least one successful FSRS review on a real event since the seed. */
  realReview: boolean;
  /** Currently holds a recall pass made in real Review state. */
  proven: boolean;
  /** Has ever earned proven since the effective seed. */
  everQualified: boolean;
  /** The nid has a pending pre-FSRS learning step. */
  learningStepActive: boolean;
  /** The nid is marked Already knew for this language (knownMarked.has(nid)). */
  markedKnown: boolean;
}

type DerivationRevisionListener = () => void;

let derivationRevision = 0;
const derivationRevisionListeners = new Set<DerivationRevisionListener>();

/** Monotonic process-local revision for every scheduler/report derivation change. */
export function getDerivationRevision(): number {
  return derivationRevision;
}

/** Subscribe to scheduler/report derivation changes. */
export function subscribeDerivationRevision(
  listener: DerivationRevisionListener
): () => void {
  derivationRevisionListeners.add(listener);
  return () => derivationRevisionListeners.delete(listener);
}

function bumpDerivationRevision(): void {
  derivationRevision++;
  for (const listener of [...derivationRevisionListeners]) {
    try {
      listener();
    } catch {
      // One broken subscriber must not prevent cache invalidation or other
      // subscribers from observing the new revision.
    }
  }
}

const VALID_GRADES = new Set([1, 2, 3, 4]);

/** Re-exported so callers that think in scheduler terms can gate the cloze
 *  lane without importing events.ts directly. */
export { isClozeReviewEvent };

/** Well-formedness gate for the cloze lane, the exact twin of
 *  isReplayableEvent for flashcard reviews. */
function isReplayableClozeEvent(ev: ReviewEvent): boolean {
  return (
    ev.type === "review" &&
    isClozeReviewEvent(ev) &&
    ev.payload?.step !== true &&
    typeof ev.concept === "string" &&
    ev.concept.length > 0 &&
    typeof ev.ts === "string" &&
    !Number.isNaN(new Date(ev.ts).getTime()) &&
    VALID_GRADES.has(Number(ev.rating))
  );
}

/** Tolerant of unknown/legacy event shapes: only replay events that look
 *  like a well-formed review (concept id, a parseable ts, and a 1-4 rating).
 *  Anything else (a future event type, a corrupt/partial record from an
 *  older DB version, etc.) is skipped rather than thrown on.
 *
 * Learning and practice evidence is marked `payload.step === true` and is
 * deliberately excluded here. Graduation and optional immediate-review
 * markers are replayed separately by learningSteps.ts; the ordinary 8-hour
 * outcome is the first event allowed to initialize FSRS.
 *
 * CLOZE EXCLUSION IS SAFETY-CRITICAL: cloze review events carry a
 * cloze_item_key in `concept`, which is not a nid. If they entered this
 * predicate they would create phantom flashcard state under a key that looks
 * like a concept and leak into learningSteps.ts, customLesson.ts and
 * unitLearn.ts. They are replayed by the cloze lane instead (see
 * replayScheduler), which is why the mode check is part of the definition
 * rather than a caller's responsibility.
 *
 * Exported for src/lib/customLesson.ts (plan step 4 auto-leave rule): a nid
 * leaves the "Learn now" list when it has a REPLAYABLE review event after
 * its latest custom_add — the same predicate that gates FSRS replay, so
 * gauntlet-step events (payload.step) never evict. */
export function isReplayableEvent(ev: ReviewEvent): boolean {
  return (
    ev.type === "review" &&
    !isClozeReviewEvent(ev) &&
    ev.payload?.step !== true &&
    typeof ev.concept === "string" &&
    ev.concept.length > 0 &&
    typeof ev.ts === "string" &&
    !Number.isNaN(new Date(ev.ts).getTime()) &&
    VALID_GRADES.has(Number(ev.rating))
  );
}

interface EventKey {
  ts: string;
  id: string;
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
 *  - Replay stays a pure function of the log: the offset travels WITH the
 *  event, so every device derives identical card state.
 *  - Ordering still uses (ts, id) — the real causal order of the learner's
 *  actions — never the effective instant.
 *  - Because ordering and instants can therefore disagree (warp 30 days,
 *  reset to 0, review again), the effective instant is clamped to be
 *  non-decreasing per concept. ts-fsrs derives elapsed days from
 *  `now - last_review`; a backwards instant would otherwise yield a
 *  negative elapsed time and nonsense stability.
 */
function effectiveInstantMs(ev: {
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
function monotonicInstant(previousMs: number | null, currentMs: number): number {
  return previousMs !== null && currentMs < previousMs ? previousMs : currentMs;
}

export interface ReplayCache {
  states: Map<string, FlashcardConceptState>;
  learningSteps: Map<string, PendingLearningStep>;
  lastKeys: Map<string, EventKey>;
  /** Last effective FSRS instant applied per concept, so an incremental
   *  patch (applyLocalReview) can keep the chain non-decreasing exactly as a
   *  full replay would. */
  lastInstants: Map<string, number>;
  /**
   * Cloze lane (occurrence-keyed FSRS): one state per cloze_item_key.
   *  Deliberately separate from the flashcard maps above — the cloze lane
   *  never reads or perturbs flashcard state, and
   *  flashcard replay never reads these. No learning steps and no
   *  mark_known seeding exist here (spec: they do not apply).
   */
  clozeStates: Map<string, ConceptState>;
  clozeLastKeys: Map<string, EventKey>;
  clozeLastInstants: Map<string, number>;
  epoch: string;
}

const cacheByLang = new Map<string, ReplayCache>();
const cachePromiseByLang = new Map<string, Promise<ReplayCache>>();

function keyAfter(a: EventKey, b: EventKey): boolean {
  return a.ts > b.ts || (a.ts === b.ts && a.id > b.id);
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

function seedAlreadyKnownCard(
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

/**
 * Q9a: legacy de/ru card keys are notion ids (all digits). Once the loaded
 *  de/ru course is v2 (manifest course_format 2) they no longer name any card and
 *  are left out of replay. Legacy courses, fi and sv: never.
 */
export function retiredLegacyKeys(lang: string): boolean {
  if (lang !== "de" && lang !== "ru") return false;
  const index = cachedContentIndex(lang);
  return index !== undefined && courseFormatFor(lang, index.version) === 2;
}
export function isLegacyNotionKey(concept: string): boolean { return /^\d+$/.test(concept); }

/** Replay cache memo key: a language replays differently once its course is v2. */
function replayCacheKey(lang: string, drop: boolean): string {
  return `${lang}|${drop ? "v2" : "legacy"}`;
}

/**
 * A known/unknown mark for a de/ru legacy notion-id key, once that course is v2.
 *  `drop` is the caller's captured retiredLegacyKeys(lang), so the filter agrees with the memo key.
 */
function retiredLegacyMark(ev: { concept: string }, drop: boolean): boolean {
  return drop && isLegacyNotionKey(ev.concept);
}

function notLegacyKey(ev: { concept: string }): boolean {
  return !isLegacyNotionKey(ev.concept);
}

/** Pure event replay. Persisted preferences are supplied by the call boundary. */
export function replayScheduler(
  rawEvents: ReviewEvent[],
  rawMarkKnownEvents: MarkKnownEvent[],
  rawMarkUnknownEvents: MarkUnknownEvent[],
  lang: string,
  epoch: string,
  alreadyKnownScheduling: AlreadyKnownScheduling,
  dropLegacyKeys = false
): ReplayCache {
  // Q9a: with v2 loaded, notion-id keys are dropped before grouping,
  // seeding and learning-step derivation. Default false keeps every call as-is.
  const events = dropLegacyKeys ? rawEvents.filter(notLegacyKey) : rawEvents;
  const markKnownEvents = dropLegacyKeys
    ? rawMarkKnownEvents.filter(notLegacyKey)
    : rawMarkKnownEvents;
  const markUnknownEvents = dropLegacyKeys
    ? rawMarkUnknownEvents.filter(notLegacyKey)
    : rawMarkUnknownEvents;

  const seenEventIds = new Set<string>();
  const dedupedEvents: ReviewEvent[] = [];
  for (const ev of events) {
    if (seenEventIds.has(ev.id)) continue;
    seenEventIds.add(ev.id);
    dedupedEvents.push(ev);
  }

  const latestMarkByConcept = new Map<
    string,
    MarkKnownEvent | MarkUnknownEvent
  >();
  const marks = [...markKnownEvents, ...markUnknownEvents]
    .filter(
      (ev) =>
        eventLang(ev) === lang &&
        !beforeEpoch(ev, epoch) &&
        !Number.isNaN(new Date(ev.ts).getTime())
    )
    .sort((a, b) => {
      if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  for (const mark of marks) latestMarkByConcept.set(mark.concept, mark);

  const activeKnownByConcept = new Map<string, MarkKnownEvent>();
  for (const [concept, mark] of latestMarkByConcept) {
    if (mark.type === "mark_known") activeKnownByConcept.set(concept, mark);
  }

  // Step evidence is kept separately from the FSRS lane. It mirrors the
  // admission filters in learningSteps.ts, including its "sv" fallback for
  // langless events, and is never passed to f.next.
  const evidenceByConcept = new Map<string, ReviewEvent[]>();
  for (const ev of dedupedEvents) {
    if ((ev.lang ?? "sv") !== lang) continue;
    if (beforeEpoch(ev, epoch)) continue;
    if (typeof ev.concept !== "string" || ev.concept.length === 0) continue;
    if (Number.isNaN(Date.parse(ev.ts))) continue;
    if (isClozeReviewEvent(ev)) continue;
    const list = evidenceByConcept.get(ev.concept);
    if (list) list.push(ev);
    else evidenceByConcept.set(ev.concept, [ev]);
  }
  for (const list of evidenceByConcept.values()) {
    list.sort((a, b) => {
      if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  const byConcept = new Map<string, ReviewEvent[]>();
  for (const ev of dedupedEvents) {
    if (!isReplayableEvent(ev)) continue;
    if (eventLang(ev) !== lang) continue;
    if (beforeEpoch(ev, epoch)) continue;
    const list = byConcept.get(ev.concept);
    if (list) list.push(ev);
    else byConcept.set(ev.concept, [ev]);
  }
  for (const concept of activeKnownByConcept.keys()) {
    if (!byConcept.has(concept)) byConcept.set(concept, []);
  }

  const states = new Map<string, FlashcardConceptState>();
  const lastKeys = new Map<string, EventKey>();
  const lastInstants = new Map<string, number>();
  for (const [concept, unsortedEvents] of byConcept) {
    const seed = activeKnownByConcept.get(concept);
    const seedKey = seed ? { ts: seed.ts, id: seed.id } : null;
    const evs = [...unsortedEvents]
      .sort((a, b) => {
        if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .filter((ev) => !seedKey || keyAfter(ev, seedKey));
    if (!seed && evs.length === 0) continue;

    // Ordering is (ts, id) — real causal order. The FSRS instant is the
    // effective (fast-forward-aware) one, clamped non-decreasing.
    let instantMs: number | null = null;
    let state: FlashcardConceptState;
    if (seed) {
      state = {
        card: seedAlreadyKnownCard(seed, alreadyKnownScheduling),
        reviewCount: 0,
        realReview: false,
        proven: false,
        everQualified: false,
      };
      instantMs = effectiveInstantMs(seed);
    } else {
      instantMs = effectiveInstantMs(evs[0]);
      state = {
        card: createEmptyCard(new Date(instantMs)),
        reviewCount: 0,
        realReview: false,
        proven: false,
        everQualified: false,
      };
      instantMs = null; // the first review below sets the real starting point
    }
    if (seedKey) lastKeys.set(concept, seedKey);

    const evidence = evidenceByConcept.get(concept) ?? [];
    for (const ev of evs) {
      const nextMs = monotonicInstant(instantMs, effectiveInstantMs(ev));
      const stepActive = deriveLearningSteps(
        evidence.filter(
          (candidate) =>
            candidate.ts < ev.ts ||
            (candidate.ts === ev.ts && candidate.id < ev.id)
        ),
        lang,
        epoch
      ).has(concept);
      try {
        state = stepConcept(state, ev, nextMs, stepActive);
        instantMs = nextMs;
        lastKeys.set(concept, { ts: ev.ts, id: ev.id });
      } catch {
        // A malformed legacy review must not poison the rest of replay.
      }
    }
    if (instantMs !== null) lastInstants.set(concept, instantMs);
    states.set(concept, state);
  }

  // CLOZE LANE. Same epoch/lang partition, ordering and monotonic-instant
  // rules as flashcard replay, but grouped by cloze_item_key and kept in its
  // own maps. No mark_known seeding and no pre-FSRS learning steps (spec).
  const clozeByKey = new Map<string, ReviewEvent[]>();
  for (const ev of dedupedEvents) {
    if (!isReplayableClozeEvent(ev)) continue;
    if (eventLang(ev) !== lang) continue;
    if (beforeEpoch(ev, epoch)) continue;
    const list = clozeByKey.get(ev.concept);
    if (list) list.push(ev);
    else clozeByKey.set(ev.concept, [ev]);
  }
  const clozeStates = new Map<string, ConceptState>();
  const clozeLastKeys = new Map<string, EventKey>();
  const clozeLastInstants = new Map<string, number>();
  for (const [key, unsortedEvents] of clozeByKey) {
    const evs = [...unsortedEvents].sort((a, b) => {
      if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    let instantMs: number | null = effectiveInstantMs(evs[0]);
    let card = createEmptyCard(new Date(instantMs));
    instantMs = null; // the first review below sets the real starting point
    let replayedCount = 0;
    for (const ev of evs) {
      const grade = Number(ev.rating) as Grade;
      const nextMs = monotonicInstant(instantMs, effectiveInstantMs(ev));
      try {
        card = f.next(card, new Date(nextMs), grade).card;
        replayedCount++;
        instantMs = nextMs;
        clozeLastKeys.set(key, { ts: ev.ts, id: ev.id });
      } catch {
        // A malformed legacy review must not poison the rest of replay.
      }
    }
    if (instantMs !== null) clozeLastInstants.set(key, instantMs);
    clozeStates.set(key, { card, reviewCount: replayedCount });
  }
  return {
    states,
    learningSteps: deriveLearningSteps(dedupedEvents, lang, epoch),
    lastKeys,
    lastInstants,
    clozeStates,
    clozeLastKeys,
    clozeLastInstants,
    epoch,
  };
}

const markKnownCacheByLang = new Map<string, Set<string>>();
const markKnownPromiseByLang = new Map<string, Promise<Set<string>>>();
// nid -> reported card fingerprints (error reports, current language)
const reportedCacheByLang = new Map<string, Map<string, Set<string>>>();
const reportedPromiseByLang = new Map<string, Promise<Map<string, Set<string>>>>();
// nid -> reported card fingerprint HASHES (index/lite path — see
// filterReportedLite). Derived from the same report_error events.
const reportedHashCacheByLang = new Map<string, Map<string, Set<string>>>();
const reportedHashPromiseByLang = new Map<string, Promise<Map<string, Set<string>>>>();

/** Clear derived scheduler/report/known caches only; events.ts owns its raw
 *  snapshot. Also rebuilds the FSRS instance from persisted retention, so a
 *  retention change is a full replay under the new parameter, not an incremental
 *  patch. Clears every language's cache — cheap, and language switches are
 *  rare relative to reads. The cloze lane lives inside the same per-language
 *  replay cache, so its states, last-keys and last-instants are cleared here
 *  too (spec: invalidate() clears the cloze lane's caches). */
export function invalidate(): void {
  cacheByLang.clear();
  cachePromiseByLang.clear();
  markKnownCacheByLang.clear();
  markKnownPromiseByLang.clear();
  reportedCacheByLang.clear();
  reportedPromiseByLang.clear();
  reportedHashCacheByLang.clear();
  reportedHashPromiseByLang.clear();
  f = buildScheduler();
  bumpDerivationRevision();
}

/** Incremental cloze-lane twin of applyLocalReview: patch one newly appended
 *  cloze review into the lane's maps, with the same epoch, language, ordering
 *  and monotonic-instant rules a cold replay uses. Any ambiguity falls back to
 *  a full invalidation. Flashcard maps are never touched. */
function applyLocalClozeReview(ev: ReviewEvent): void {
  if (!isReplayableClozeEvent(ev)) {
    invalidate();
    return;
  }
  const lang = eventLang(ev);
  if (lang === null) {
    invalidate();
    return;
  }
  // Q9a (A9b-1): with v2 loaded a numeric de/ru key names no card, and a
  // cold replay drops it, so the incremental cloze lane must ignore it too.
  const drop = retiredLegacyKeys(lang);
  if (drop && isLegacyNotionKey(ev.concept)) return;
  const cache = cacheByLang.get(replayCacheKey(lang, drop));
  if (!cache || beforeEpoch(ev, cache.epoch)) {
    invalidate();
    return;
  }
  const concept = ev.concept;
  const key = { ts: ev.ts, id: ev.id };
  const previousKey = cache.clozeLastKeys.get(concept);
  if (previousKey && !keyAfter(key, previousKey)) {
    invalidate();
    return;
  }

  const existing = cache.clozeStates.get(concept);
  const instantMs = monotonicInstant(
    existing ? cache.clozeLastInstants.get(concept) ?? null : null,
    effectiveInstantMs(ev)
  );
  const card: Card = existing
    ? existing.card
    : createEmptyCard(new Date(instantMs));
  try {
    const next = f.next(card, new Date(instantMs), Number(ev.rating) as Grade).card;
    cache.clozeStates.set(concept, {
      card: next,
      reviewCount: (existing?.reviewCount ?? 0) + 1,
    });
    cache.clozeLastKeys.set(concept, key);
    cache.clozeLastInstants.set(concept, instantMs);
    bumpDerivationRevision();
  } catch {
    invalidate();
  }
}

/** Patch an already-built language replay cache for one newly appended local
 *  review. A duplicate key (same ts and id as the concept's last applied key)
 *  is a no-op; an earlier key takes the full-replay path. Any ordering/epoch/
 *  cache ambiguity takes the safe full-replay path. */
export function applyLocalReview(ev: ReviewEvent): void {
  // Cloze reviews route to their own lane: their concept is a
  // cloze_item_key, not a nid, so they must never patch flashcard state.
  if (isClozeReviewEvent(ev)) {
    applyLocalClozeReview(ev);
    return;
  }
  // Step events never feed FSRS. Named learning steps do change the separate
  // pre-FSRS derivation, so take the safe full-replay path for those only.
  if (ev.payload?.step === true) {
    if (ev.payload.learning_step) invalidate();
    return;
  }
  if (!isReplayableEvent(ev)) {
    invalidate();
    return;
  }
  const lang = eventLang(ev);
  if (lang === null) {
    invalidate();
    return;
  }
  const drop = retiredLegacyKeys(lang);
  // Q9a: with v2 loaded a numeric key names no card, so replay ignores
  // this review and there is no state to patch.
  if (drop && isLegacyNotionKey(ev.concept)) return;
  const cache = cacheByLang.get(replayCacheKey(lang, drop));
  if (!cache || beforeEpoch(ev, cache.epoch)) {
    invalidate();
    return;
  }
  // The first ordinary outcome after graduation simultaneously creates an
  // FSRS card and removes pending learning state. A cold replay owns that
  // cross-model handoff and also validates ordering against the graduation
  // marker, which the FSRS-only incremental key map intentionally omits.
  if (cache.learningSteps.has(ev.concept)) {
    invalidate();
    return;
  }
  const key = { ts: ev.ts, id: ev.id };
  const previousKey = cache.lastKeys.get(ev.concept);
  if (previousKey && key.ts === previousKey.ts && key.id === previousKey.id) {
    return;
  }
  if (previousKey && !keyAfter(key, previousKey)) {
    invalidate();
    return;
  }

  const existing = cache.states.get(ev.concept);
  // Same effective-instant rule as the full replay, so an incremental patch
  // and a cold rebuild always agree (see effectiveInstantMs).
  const instantMs = monotonicInstant(
    existing ? cache.lastInstants.get(ev.concept) ?? null : null,
    effectiveInstantMs(ev)
  );
  const state: FlashcardConceptState =
    existing ?? {
      card: createEmptyCard(new Date(instantMs)),
      reviewCount: 0,
      realReview: false,
      proven: false,
      everQualified: false,
    };
  try {
    cache.states.set(ev.concept, stepConcept(state, ev, instantMs, false));
    cache.lastKeys.set(ev.concept, key);
    cache.lastInstants.set(ev.concept, instantMs);
    bumpDerivationRevision();
  } catch {
    invalidate();
  }
}

/**
 * Retract awareness: a report_retract
 * cancels every report_error for the same concept+lang that PRECEDES it in
 * (ts, id) replay order — a new report filed after the retract re-hides
 * normally because it follows the retract in that order. Returns, per
 * concept, the (ts, id) of that concept's LATEST retract for `lang`; a
 * report is cancelled iff it sorts before that marker. Loaded fresh inside
 * each reported-cache build, so invalidate (which clears those caches)
 * also picks up new retracts.
 */
async function latestRetracts(
  lang: string
): Promise<Map<string, { ts: string; id: string }>> {
  const retracts = await loadReportRetracts();
  const latest = new Map<string, { ts: string; id: string }>();
  for (const ev of retracts) {
    if (eventLang(ev) !== lang) continue;
    // loadReportRetracts is (ts,id)-ordered, so later entries always win.
    latest.set(ev.concept, { ts: ev.ts, id: ev.id });
  }
  return latest;
}

/** True if this report_error is cancelled by a later retract (same
 *  concept+lang, report before retract in (ts, id) order). */
function isRetracted(
  ev: { concept: string; ts: string; id: string },
  retracts: Map<string, { ts: string; id: string }>
): boolean {
  const r = retracts.get(ev.concept);
  if (!r) return false;
  if (ev.ts !== r.ts) return ev.ts < r.ts;
  return ev.id < r.id;
}

async function getReported(
  lang: string = getEventLanguage()
): Promise<Map<string, Set<string>>> {
  const cached = reportedCacheByLang.get(lang);
  if (cached) return cached;
  let promise = reportedPromiseByLang.get(lang);
  if (!promise) {
    promise = Promise.all([loadReportErrors(), latestRetracts(lang)])
      .then(([events, retracts]) => {
        const map = new Map<string, Set<string>>();
        for (const ev of events) {
          if (eventLang(ev) !== lang) continue;
          if (isRetracted(ev, retracts)) continue; // unreported — card is back
          // Only a vocabulary-card report (or an older one) hides the card;
          // a report about a sentence, the Reader, grammar or the app never does.
          if (!reportHidesCard(ev)) continue;
          // ONE shape per report: full (en|target|syns) when the report
          // carried the English side — so an en-only fix un-hides — or
          // legacy (target|syns) for pre-en reports, which keep hiding
          // until target/syns change. The shapes can't collide (pipe count
          // differs), so filterReported can probe both safely.
          const fp = ev.card.en !== undefined
            ? memberFingerprint(ev.card)
            : legacyFingerprint(ev.card);
          const set = map.get(ev.concept) ?? new Set<string>();
          set.add(fp);
          map.set(ev.concept, set);
        }
        if (reportedPromiseByLang.get(lang) === promise) reportedCacheByLang.set(lang, map);
        return map;
      })
      .catch((err) => {
        if (reportedPromiseByLang.get(lang) === promise) reportedPromiseByLang.delete(lang);
        throw err;
      });
    reportedPromiseByLang.set(lang, promise);
  }
  return promise;
}

/** Hash-form twin of getReported for the index/lite path: nid -> the set
 *  of fingerprint HASHES a report could correspond to. Per reported card we
 *  store BOTH possible hashes (plan step 1b):
 *  - the full-shape hash cardHash(en, target, syns) when the report carried
 *    the English side — this equals the index triple's h exactly, so stats
 *    keep exact fingerprint semantics (revision 5);
 *  - the legacy-shape hash cardHash("", target, syns) — mirrors the
 *    pre-en report shape. A legacy report's true en is unknowable, so its
 *    hash can only match a member whose en is empty; those reports may
 *    under-hide in STATS until a session (which filters exactly on full
 *    members via filterReported). Accepted, documented drift.
 */
async function getReportedHashes(
  lang: string = getEventLanguage()
): Promise<Map<string, Set<string>>> {
  const cached = reportedHashCacheByLang.get(lang);
  if (cached) return cached;
  let promise = reportedHashPromiseByLang.get(lang);
  if (!promise) {
    promise = Promise.all([loadReportErrors(), latestRetracts(lang)])
      .then(([events, retracts]) => {
        const map = new Map<string, Set<string>>();
        for (const ev of events) {
          if (eventLang(ev) !== lang) continue;
          if (isRetracted(ev, retracts)) continue; // unreported — card is back
          // Only a vocabulary-card report (or an older one) hides the card;
          // a report about a sentence, the Reader, grammar or the app never does.
          if (!reportHidesCard(ev)) continue;
          const set = map.get(ev.concept) ?? new Set<string>();
          set.add(
            cardHash(
              ev.card.en ?? "",
              ev.card.target,
              ev.card.syns,
              ev.card.def ?? "",
              ev.card.teaching_cue_en ?? ""
            )
          );
          set.add(
            cardHash(
              ev.card.en ?? "",
              ev.card.target,
              ev.card.syns,
              ev.card.def ?? ""
            )
          );
          set.add(cardHash(ev.card.en ?? "", ev.card.target, ev.card.syns));
          set.add(cardHash("", ev.card.target, ev.card.syns));
          map.set(ev.concept, set);
        }
        if (reportedHashPromiseByLang.get(lang) === promise) reportedHashCacheByLang.set(lang, map);
        return map;
      })
      .catch((err) => {
        if (reportedHashPromiseByLang.get(lang) === promise) reportedHashPromiseByLang.delete(lang);
        throw err;
      });
    reportedHashPromiseByLang.set(lang, promise);
  }
  return promise;
}

/** Read-only fingerprint snapshot for the sentence worker; no scheduler replay mutation. */
export async function sentenceReportedHashes(language: string): Promise<[string, string[]][]> {
  return [...await getReportedHashes(language)].map(([id, hashes]) => [id, [...hashes]]);
}

/** Pure core of filterReportedLite, for either member format. */
export function filterTriplesByReportedHashes(
  triples: MemberTriple[],
  reported: ReadonlyMap<string, ReadonlySet<string>>,
  cardHashes: ReadonlyMap<string, readonly string[]> | null
): MemberTriple[] {
  return triples.filter((t) => {
    const hashes = reported.get(t[0]);
    if (!hashes) return true;
    const hash = memberCardHash(t, cardHashes);
    // An unresolvable variant of a reported nid stays hidden: the report is
    // honoured rather than silently dropped.
    return hash !== undefined && !hashes.has(hash);
  });
}

/** Lite (index-path) reported filter: drops m-triples whose fingerprint
 *  HASH matches a reported card's stored hash. Used by Path/Library/Home
 *  stats loops, which only have [nid, lemma, hash] triples — sessions keep
 *  the exact full-member path (filterReported below). */
export async function filterReportedLite(
  triples: MemberTriple[],
  lang: string = getEventLanguage()
): Promise<MemberTriple[]> {
  const reported = await getReportedHashes(lang);
  if (reported.size === 0) return triples;
  // Variant-format triples resolve their hash only now, and only for
  // reported nids; learners without reports never load card hashes.
  const needsHashes = triples.some((t) => typeof t[2] === "number" && reported.has(t[0]));
  const cardHashes = needsHashes ? await loadCardHashes(lang as LanguageCode) : null;
  return filterTriplesByReportedHashes(triples, reported, cardHashes);
}

/** Drop members whose CURRENT card matches a reported-error fingerprint —
 *  "reporting an error removes the note from the system until resolved."
 *  A shipped content fix changes the fingerprint and restores the term. */
export async function filterReported<T extends LessonMember>(
  members: T[],
  lang: string = getEventLanguage()
): Promise<T[]> {
  const reported = await getReported(lang);
  if (reported.size === 0) return members;
  return members.filter((m) => {
    const fps = reported.get(m.nid);
    if (!fps) return true;
    // Hidden if EITHER shape matches: a legacy report (no en) must keep
    // hiding the card until target/syns change; a full report un-hides on
    // any change including the English side.
    return !fps.has(memberFingerprint(m)) && !fps.has(legacyFingerprint(m));
  });
}

async function getReplayCache(
  lang: string = getEventLanguage()
): Promise<ReplayCache> {
  const drop = retiredLegacyKeys(lang);
  const memoKey = replayCacheKey(lang, drop);
  const cached = cacheByLang.get(memoKey);
  if (cached) return cached;
  let promise = cachePromiseByLang.get(memoKey);
  if (!promise) {
    const alreadyKnownScheduling = getStoredAlreadyKnownScheduling();
    promise = Promise.all([
      loadAll(),
      loadMarkKnown(),
      loadMarkUnknown(),
      progressEpoch(),
    ])
      .then(([events, knowns, unknowns, epoch]) => {
        const cache = replayScheduler(
          events,
          knowns,
          unknowns,
          lang,
          epoch,
          alreadyKnownScheduling,
          drop
        );
        if (cachePromiseByLang.get(memoKey) === promise) cacheByLang.set(memoKey, cache);
        return cache;
      })
      .catch((err) => {
        // Never leave a rejected promise memoized: a transient failure
        // (IndexedDB not ready yet, a one-off read error) would otherwise
        // permanently break every stats read for the rest of the session —
        // see the module-doc note above on the dashboard-population bug.
        if (cachePromiseByLang.get(memoKey) === promise) cachePromiseByLang.delete(memoKey);
        throw err;
      });
    cachePromiseByLang.set(memoKey, promise);
  }
  return promise;
}

async function getStates(
  lang: string = getEventLanguage()
): Promise<Map<string, ConceptState>> {
  return (await getReplayCache(lang)).states;
}

export async function fsrsCardIds(lang: string = getEventLanguage()): Promise<Set<string>> {
  const replay = await getReplayCache(lang);
  return new Set(replay.states.keys());
}

/**
 * Cards that unlock cloze sentences: a word counts
 * as soon as it has been learned in a lesson (its graduation step), not only
 * after its first FSRS review; "Already knew" words count at once as before.
 */
export async function clozeCardIds(lang: string = getEventLanguage()): Promise<Set<string>> {
  const replay = await getReplayCache(lang);
  return new Set([...replay.states.keys(), ...replay.learningSteps.keys()]);
}

async function getMarkKnown(
  lang: string = getEventLanguage()
): Promise<Set<string>> {
  // Q9a (A9b-2): the memo key carries the course format, as the replay
  // cache does, so a v2 read after a legacy warm read rebuilds instead of reusing it.
  const drop = retiredLegacyKeys(lang);
  const memoKey = replayCacheKey(lang, drop);
  const cached = markKnownCacheByLang.get(memoKey);
  if (cached) return cached;
  let promise = markKnownPromiseByLang.get(memoKey);
  if (!promise) {
    // Bundle B Known reversibility: the effective known set is the merge of
    // mark_known and mark_unknown, replayed last-writer-wins per concept in
    // (ts, id) order — a mark_unknown after a mark_known un-knows it, a later
    // mark_known re-knows it. Pre-Bundle-B logs have no mark_unknown events,
    // so this reduces to the old "every mark_known" behavior.
    promise = Promise.all([loadMarkKnown(), loadMarkUnknown(), progressEpoch()])
      .then(([knowns, unknowns, epoch]) => {
        const merged = [...knowns, ...unknowns]
          .filter((ev) => eventLang(ev) === lang && !beforeEpoch(ev, epoch) && !retiredLegacyMark(ev, drop))
          .sort((a, b) => {
            if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
          });
        const known = new Set<string>();
        for (const ev of merged) {
          if (ev.type === "mark_known") known.add(ev.concept);
          else known.delete(ev.concept);
        }
        if (markKnownPromiseByLang.get(memoKey) === promise) markKnownCacheByLang.set(memoKey, known);
        return known;
      })
      .catch((err) => {
        if (markKnownPromiseByLang.get(memoKey) === promise) markKnownPromiseByLang.delete(memoKey);
        throw err;
      });
    markKnownPromiseByLang.set(memoKey, promise);
  }
  return promise;
}

/** Effective Already-knew nids after mark_known/mark_unknown replay. They count
 *  as known in stats and also receive the configured synthetic FSRS seed. */
export async function knownMarkedSet(): Promise<Set<string>> {
  return getMarkKnown();
}

/**
 * Counts of local de/ru events keyed by a retired legacy notion id, for a
 *  language whose course is v2. Zeros for every other course.
 */
export async function countRetiredLegacyEvents(
  lang: string
): Promise<{ reviews: number; markKnown: number; markUnknown: number }> {
  const counts = { reviews: 0, markKnown: 0, markUnknown: 0 };
  if (!retiredLegacyKeys(lang)) return counts;
  const [reviews, knowns, unknowns] = await Promise.all([
    loadAll(),
    loadMarkKnown(),
    loadMarkUnknown(),
  ]);
  for (const ev of reviews) {
    if (eventLang(ev) === lang && isLegacyNotionKey(ev.concept) && isReplayableEvent(ev)) {
      counts.reviews++;
    }
  }
  for (const ev of knowns) {
    if (eventLang(ev) === lang && isLegacyNotionKey(ev.concept)) counts.markKnown++;
  }
  for (const ev of unknowns) {
    if (eventLang(ev) === lang && isLegacyNotionKey(ev.concept)) counts.markUnknown++;
  }
  return counts;
}

/** True if this concept has no replayed review or Already-knew seed. */
export async function isNew(nid: string): Promise<boolean> {
  const replay = await getReplayCache();
  return !replay.states.has(nid) && !replay.learningSteps.has(nid);
}

/** Current replayed state for a concept, or null if never scheduled. */
export async function getState(nid: string): Promise<ConceptState | null> {
  const states = await getStates();
  return states.get(nid) ?? null;
}

/** Current replayed state for one cloze-lane item, or null if never reviewed.
 *  Reads only the cloze lane; a flashcard nid of the same shape is never
 *  consulted, and vice versa. */
export async function getClozeState(
  clozeItemKey: string,
  lang: string = getEventLanguage()
): Promise<ConceptState | null> {
  const replay = await getReplayCache(lang);
  return replay.clozeStates.get(clozeItemKey) ?? null;
}

/** Every scheduled cloze key with its due instant (ISO), sorted by key, plus
 *  the selection instant those dues are compared against. The sentence
 *  storage engine treats a key at or before `now` as due (ranking it first,
 *  earliest due first) and excludes a later one until its due time. */
export async function clozeDueSnapshot(
  lang: string = getEventLanguage()
): Promise<{ due: [string, string][]; now: string }> {
  const replay = await getReplayCache(lang);
  const due: [string, string][] = [...replay.clozeStates.entries()]
    .map(
      ([key, state]) =>
        [key, state.card.due.toISOString()] as [string, string]
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { due, now: schedulingToday().toISOString() };
}

/** Exported debug read for the cloze lane (spec acceptance 6): every
 *  scheduled occurrence key with its replayed FSRS state and due instant. */
export async function clozeLaneSnapshot(
  lang: string = getEventLanguage()
): Promise<
  {
    key: string;
    due: string;
    state: number;
    scheduledDays: number;
    reviewsCompleted: number;
  }[]
> {
  const replay = await getReplayCache(lang);
  return [...replay.clozeStates.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, state]) => ({
      key,
      due: state.card.due.toISOString(),
      state: state.card.state,
      scheduledDays: state.card.scheduled_days,
      reviewsCompleted: state.reviewCount,
    }));
}

/** All nids among `candidates` whose replayed FSRS due date is <= now.
 *  Never-scheduled nids are not due; Already-knew seeds participate normally. */
export async function dueNids(
  candidates: string[],
  now: Date = schedulingToday()
): Promise<string[]> {
  const replay = await getReplayCache();
  return candidates.filter((nid) => {
    const state = replay.states.get(nid);
    const learningStep = replay.learningSteps.get(nid);
    const dueAt = state?.card.due.getTime() ?? learningStep?.dueAt;
    return dueAt !== undefined && dueAt <= now.getTime();
  });
}

/** Pending evidence-only / first-FSRS phase for each requested concept. */
export async function learningStepByNid(
  candidates: readonly string[],
  lang: string = getEventLanguage()
): Promise<Map<string, PendingLearningStep>> {
  const replay = await getReplayCache(lang);
  const result = new Map<string, PendingLearningStep>();
  for (const nid of candidates) {
    const step = replay.learningSteps.get(nid);
    if (step) result.set(nid, step);
  }
  return result;
}

/** Preview the resulting card for each possible rating, without recording anything. */
export async function nextStates(
  nid: string,
  now: Date = schedulingToday()
): Promise<Record<Grade, Card>> {
  const states = await getStates();
  const existing = states.get(nid);
  const current: Card = existing ? existing.card : createEmptyCard(now);
  const record = f.repeat(current, now);
  return {
    1: record[1].card,
    2: record[2].card,
    3: record[3].card,
    4: record[4].card,
  } as Record<Grade, Card>;
}

/** Compute the next card state for a single rating, without recording anything. */
export async function nextState(
  nid: string,
  rating: Grade,
  now: Date = schedulingToday()
): Promise<Card> {
  const states = await getStates();
  const existing = states.get(nid);
  const current: Card = existing ? existing.card : createEmptyCard(now);
  return f.next(current, now, rating).card;
}

/**
 * Humanize the gap between `now` and a future `due` date for display under
 * a grade button (Task 19 "interval previews"). Buckets per the task spec:
 * <1h -> minutes, <1d -> hours, <30d -> days, else -> months (30-day months,
 * matching FSRS's own day-granularity scheduling — good enough for a caption,
 * not meant to be calendar-exact).
 */
export function humanizeInterval(now: Date, due: Date): string {
  const ms = Math.max(0, due.getTime() - now.getTime());
  const minutes = ms / 60000;
  const hours = minutes / 60;
  const days = hours / 24;
  if (hours < 1) return `${Math.max(1, Math.round(minutes))}m`;
  if (days < 1) return `${Math.round(hours)}h`;
  if (days < 30) return `${Math.round(days)}d`;
  return `${Math.round(days / 30)} mo`;
}

/**
 * Preview the two pre-FSRS step positions from their canonical scheduler
 * ladders. This is separate from previewIntervals: step evidence is not
 * recorded into the live FSRS card, so live-card previews would be false.
 */
export function previewLearningStepIntervals(
  phase: PendingLearningPhase,
  now: Date = schedulingToday()
): Record<Grade, string> {
  const stepScheduler =
    phase === "immediate_review" ? buildScheduler(PRE_FSRS_LEARNING_STEPS) : f;
  const outcomes = stepScheduler.repeat(createEmptyCard(now), now);
  return {
    1: humanizeInterval(now, outcomes[1].card.due),
    2: humanizeInterval(now, outcomes[2].card.due),
    3: humanizeInterval(now, outcomes[3].card.due),
    4: humanizeInterval(now, outcomes[4].card.due),
  } as Record<Grade, string>;
}

/** Preview the humanized interval each grade would schedule for this card
 *  right now, without recording anything (Task 19 "interval previews on
 *  grade buttons"). */
export async function previewIntervals(
  nid: string,
  now: Date = schedulingToday()
): Promise<Record<Grade, string>> {
  const states = await nextStates(nid, now);
  return {
    1: humanizeInterval(now, states[1].due),
    2: humanizeInterval(now, states[2].due),
    3: humanizeInterval(now, states[3].due),
    4: humanizeInterval(now, states[4].due),
  } as Record<Grade, string>;
}

/** Whether a concept has ever been reviewed (used for completion and lesson filtering). */
export async function hasAnyReview(nid: string): Promise<boolean> {
  return !(await isNew(nid));
}

/** Bulk membership check — more efficient than calling hasAnyReview per nid.
 *  Includes both FSRS-reviewed concepts and mark_known concepts (Task 19):
 *  both count as "known" for stats/lesson-filtering purposes, even though
 *  only the former has FSRS card state. */
export async function knownSet(candidates: string[]): Promise<Set<string>> {
  const replay = await getReplayCache();
  const knownMarked = await getMarkKnown();
  const known = new Set<string>();
  for (const nid of candidates) {
    if (
      replay.states.has(nid) ||
      replay.learningSteps.has(nid) ||
      knownMarked.has(nid)
    ) {
      known.add(nid);
    }
  }
  return known;
}


/**
 * Per-nid four-way progress label. The Library and Home both call
 * the same pure derivation, so per-note labels sum to the aggregate.
 */
export async function stateByNid(
  candidates: string[]
): Promise<Map<string, ProgressLabel>> {
  const replay = await getReplayCache();
  const knownMarked = await getMarkKnown();
  const result = new Map<string, ProgressLabel>();
  for (const nid of candidates) {
    const concept = replay.states.get(nid);
    const learningStepActive = replay.learningSteps.has(nid);
    const markedKnown = knownMarked.has(nid);
    result.set(nid, deriveProgressLabel({
      fsrsState: concept?.card.state ?? null,
      activeLearning: learningStepActive,
      proven: concept?.proven ?? false,
      everQualified: concept?.everQualified ?? false,
      markedKnown,
      reviewCount: concept?.reviewCount ?? 0,
    }));
  }
  return result;
}

/**
 * Bulk scheduler snapshot for course aggregation. This is deliberately one
 * scheduler read: courseState owns lesson membership/counting, while this
 * module owns effective Already knew state, FSRS presentation, and due time.
 */
export async function schedulerStateByNid(
  candidates: readonly string[],
  now: Date = schedulingToday(),
  lang: string = getEventLanguage()
): Promise<Map<string, SchedulerCardSnapshot>> {
  const [replay, knownMarked] = await Promise.all([
    getReplayCache(lang),
    getMarkKnown(lang),
  ]);
  const nowMs = now.getTime();
  const result = new Map<string, SchedulerCardSnapshot>();

  for (const nid of candidates) {
    if (result.has(nid)) continue;
    const concept = replay.states.get(nid);
    const learningStep = replay.learningSteps.get(nid);
    const learningStepActive = replay.learningSteps.has(nid);
    const markedKnown = knownMarked.has(nid);
    const dueAt = concept?.card.due.getTime() ?? learningStep?.dueAt ?? null;
    result.set(nid, {
      progressState: deriveProgressState({
        markedKnown,
        fsrsState: learningStep ? State.Learning : concept?.card.state ?? null,
        scheduledDays: concept?.card.scheduled_days ?? 0,
        reviewCount: concept?.reviewCount ?? 0,
      }),
      label: deriveProgressLabel({
        fsrsState: concept?.card.state ?? null,
        activeLearning: learningStepActive,
        proven: concept?.proven ?? false,
        everQualified: concept?.everQualified ?? false,
        markedKnown,
        reviewCount: concept?.reviewCount ?? 0,
      }),
      realReview: concept?.realReview ?? false,
      proven: concept?.proven ?? false,
      everQualified: concept?.everQualified ?? false,
      learningStepActive,
      markedKnown,
      due: dueAt !== null && dueAt <= nowMs,
      dueAt,
      reviewsCompleted: Math.max(0, (concept?.reviewCount ?? 0) - 1),
      scheduledDays: concept?.card.scheduled_days ?? 0,
    });
  }

  return result;
}
