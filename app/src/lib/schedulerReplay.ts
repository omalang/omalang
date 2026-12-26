import { createEmptyCard, type Grade } from "ts-fsrs";
import { isClozeReviewEvent, type MarkKnownEvent, type MarkUnknownEvent, type ReviewEvent } from "./events";
import type { AlreadyKnownScheduling } from "./settings";
import { deriveLearningSteps, learningStepPresence, type PendingLearningStep } from "./learningSteps";
import {
  effectiveInstantMs, f, monotonicInstant, seedAlreadyKnownCard, stepConcept,
  type ConceptState, type FlashcardConceptState,
} from "./schedulerEngine";

/**
 * Language partitioning (multi-language era, ru enablement): nids are
 * language-agnostic notion ids, so every replayed FSRS state and mark_known
 * signal is scoped to a target language — knowing Swedish "sex" is not
 * knowing Russian "шесть". Events carry `lang`.
 *
 * Legacy events without a language stay in the log but never enter replay.
 */
export function eventLang(ev: { lang?: string }): string | null {
  return ev.lang ?? null;
}

export function beforeEpoch(ev: { ts: string }, epoch: string): boolean {
  return ev.ts < epoch; // ISO-8601 UTC strings compare lexically
}

const VALID_GRADES = new Set([1, 2, 3, 4]);

/** Re-exported so callers that think in scheduler terms can gate the cloze
 *  lane without importing events.ts directly. */
export { isClozeReviewEvent };

/** Well-formedness gate for the cloze lane, the exact twin of
 *  isReplayableEvent for flashcard reviews. */
export function isReplayableClozeEvent(ev: ReviewEvent): boolean {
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

export interface ReplayCache {
  states: Map<string, FlashcardConceptState>;
  learningSteps: Map<string, PendingLearningStep>;
  lastKeys: Map<string, EventKey>;
  /** Last effective FSRS instant applied per concept, so an incremental
   *  patch (applyLocalReview) can keep the chain non-decreasing exactly as a
   *  full replay would. */
  lastInstants: Map<string, number>;
  /** Cloze lane (occurrence-keyed FSRS): one state per cloze_item_key.
   *  Deliberately separate from the flashcard maps above — the cloze lane
   *  never reads or perturbs flashcard state, and
   *  flashcard replay never reads these. No learning steps and no
   *  mark_known seeding exist here. */
  clozeStates: Map<string, ConceptState>;
  clozeLastKeys: Map<string, EventKey>;
  clozeLastInstants: Map<string, number>;
  epoch: string;
}

export interface ReplayInputs {
  readonly epoch: string;
  readonly dropLegacyKeys: boolean;
  readonly alreadyKnownScheduling: AlreadyKnownScheduling;
}

export function keyAfter(a: EventKey, b: EventKey): boolean {
  return a.ts > b.ts || (a.ts === b.ts && a.id > b.id);
}

const LEGACY_NOTION_KEY = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** A retired de/ru legacy card key, a notion ULID (26 uppercase Crockford
 *  base-32 characters). v2 keys are digit realization ids; cloze item keys are `clz_…`. */
export function isLegacyNotionKey(concept: string): boolean {
  return concept.length === 26 && LEGACY_NOTION_KEY.test(concept);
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
  // With v2 loaded, notion-id keys are dropped before grouping,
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

  // Only the concept ORDER is needed here; each concept's reviews are
  // stepped while walking its sorted evidence below.
  const replayConcepts = new Set<string>();
  for (const ev of dedupedEvents) {
    if (!isReplayableEvent(ev)) continue;
    if (eventLang(ev) !== lang) continue;
    if (beforeEpoch(ev, epoch)) continue;
    replayConcepts.add(ev.concept);
  }
  for (const concept of activeKnownByConcept.keys()) replayConcepts.add(concept);

  const states = new Map<string, FlashcardConceptState>();
  const lastKeys = new Map<string, EventKey>();
  const lastInstants = new Map<string, number>();
  for (const concept of replayConcepts) {
    const seed = activeKnownByConcept.get(concept);
    const seedKey = seed ? { ts: seed.ts, id: seed.id } : null;

    // Ordering is (ts, id) — real causal order. The FSRS instant is the
    // effective (fast-forward-aware) one, clamped non-decreasing.
    let instantMs: number | null = null;
    let state: FlashcardConceptState | null = null;
    if (seed) {
      state = {
        card: seedAlreadyKnownCard(seed, alreadyKnownScheduling),
        reviewCount: 0,
        realReview: false,
        proven: false,
        everQualified: false,
      };
      instantMs = effectiveInstantMs(seed);
    }
    if (seedKey) lastKeys.set(concept, seedKey);

    // Walk this concept's evidence once, in (ts, id) order. Every
    // replayable review is in it, in the same order, so when a review is
    // reached, the events already fed to `presence` are exactly the evidence
    // strictly before it (what the old per-review filter selected).
    const presence = learningStepPresence();
    for (const ev of evidenceByConcept.get(concept) ?? []) {
      if (
        isReplayableEvent(ev) &&
        eventLang(ev) === lang &&
        (!seedKey || keyAfter(ev, seedKey))
      ) {
        if (state === null) {
          // The first review below sets the real starting point.
          state = {
            card: createEmptyCard(new Date(effectiveInstantMs(ev))),
            reviewCount: 0,
            realReview: false,
            proven: false,
            everQualified: false,
          };
        }
        const nextMs = monotonicInstant(instantMs, effectiveInstantMs(ev));
        const stepActive = presence.active();
        try {
          state = stepConcept(state, ev, nextMs, stepActive);
          instantMs = nextMs;
          lastKeys.set(concept, { ts: ev.ts, id: ev.id });
        } catch {
          // A malformed legacy review must not poison the rest of replay.
        }
      }
      presence.add(ev);
    }
    if (state === null) continue;
    if (instantMs !== null) lastInstants.set(concept, instantMs);
    states.set(concept, state);
  }

  // CLOZE LANE. Same epoch/lang partition, ordering and monotonic-instant
  // rules as flashcard replay, but grouped by cloze_item_key and kept in its
  // own maps. No mark_known seeding and no pre-FSRS learning steps.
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
