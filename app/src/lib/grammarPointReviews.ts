/**
 * Reviews of grammar points. Each point the learner has learned has its own
 * schedule, worked out from the event log alone: nothing is stored. A point comes back more often than a word, by one
 * setting (`GRAMMAR_FORGETTING_SHARE`). Its examples have no schedule.
 *
 * The events are `grammar_concept_review_completed` with their own policy id, so the Grammar page's concept schedule
 * (grammarScheduler.ts) and older app versions keep them and don't apply them.
 */

import { createEmptyCard, Rating, State, type Card, type Grade } from "ts-fsrs";
import { DAY_MS, schedulingNow, schedulingToday } from "./clock";
import { cachedContentIndex } from "./content";
import {
  appendGrammarConceptReviewCompleted, refreshEventLog,
  type AnyEvent, type EventLogSnapshot, type GrammarConceptReviewCompletedEvent,
} from "./events";
import { GRAMMAR_SCHEDULER_VERSION, REVIEW_MUCH_LATER_INTERVAL_DAYS, type GrammarRating } from "./grammarContracts";
import { planReviewMuchLater } from "./grammarScheduler";
import { FI964, privateFiBlock } from "./guidedCheckedCard";
import { guidedBuildEnabled } from "./guidedFlag";
import { GUIDED_LANGUAGES, guidedPackForCourse, loadGuidedCoursePack } from "./guidedLessons";
import type { GuidedLesson, GuidedPItem } from "./guidedPack";
import { FIRST_FSRS_REVIEW_DELAY_MS } from "./learningSteps";
import { getActiveAccountId } from "./localNamespace";
import { progressSince, resetEpochFor } from "./progressBoundary";
import { humanizeInterval } from "./scheduler";
import { buildScheduler, monotonicInstant } from "./schedulerEngine";
import { getStoredRetention } from "./settings";
import { svAccess, SV_TARGET } from "./sv955Gate";
import { completedPieces } from "./wovenLesson";

/** A grammar point may be forgotten this much as often as a word. */
export const GRAMMAR_FORGETTING_SHARE = 0.5;
/** Points learned before `GRAMMAR_REVIEWS_SINCE` start their reviews at this many a day. Nothing else limits what is due. */
export const OLD_POINTS_PER_DAY = 5;
export const GRAMMAR_POINT_POLICY_ID = "grammar-point-fsrs-v1";
/** Midnight (UTC) of the day the release candidate is built. Set again when the release is made. */
export const GRAMMAR_REVIEWS_SINCE = Date.UTC(2026, 11, 23);

export const GRADE_BY_NAME: Readonly<Record<GrammarRating, Grade>> = {
  Again: Rating.Again,
  Hard: Rating.Hard,
  Good: Rating.Good,
  Easy: Rating.Easy,
};

const NAME_BY_GRADE: Readonly<Record<Grade, GrammarRating>> = { 1: "Again", 2: "Hard", 3: "Good", 4: "Easy" };

export function grammarRetention(word: number): number {
  return 1 - GRAMMAR_FORGETTING_SHARE * (1 - word);
}

export function grammarPointConceptId(language: string, pointId: string): string {
  return `${language}-point-${pointId}`;
}

/** The point of a concept id made by `grammarPointConceptId`; null for any other id. */
export function pointIdOf(conceptId: string, language: string): string | null {
  const prefix = `${language}-point-`;
  return typeof conceptId === "string" && conceptId.startsWith(prefix) && conceptId.length > prefix.length
    ? conceptId.slice(prefix.length)
    : null;
}

export interface GrammarPointState {
  readonly learnedAt: number;
  readonly card: Card | null;
  readonly reviewCount: number;
  readonly firstReviewAt: number | null;
  /** Infinity for a point that has no date: learned long ago, never reviewed, and not in the course now. */
  readonly dueAt: number;
}

/** The points that can be played now: A3's map, or any set of their ids. */
export type PlayablePoints = Pick<ReadonlySet<string>, "has">;
type LogPart = Pick<EventLogSnapshot, "all" | "progressResets">;

function pointScheduler() {
  return buildScheduler(undefined, grammarRetention(getStoredRetention()));
}

interface PointReview {
  readonly instant: number;
  readonly id: string;
  readonly session: string;
  readonly grade: Grade | null;
  readonly targetDue: number;
}

/** A review of a point as the schedule takes it, or null for an event it doesn't take. */
function readReview(event: AnyEvent, language: string): { pointId: string; review: PointReview } | null {
  if (event.type !== "grammar_concept_review_completed" || event.lang !== language) return null;
  if (event.policy_id !== GRAMMAR_POINT_POLICY_ID) return null;
  const pointId = pointIdOf(event.concept_id, language);
  if (pointId === null) return null;
  const batch = event.source === "batch";
  if (!batch && event.source !== "learner_action") return null;
  const instant = Date.parse((batch ? event.completed_at : event.action_at) ?? "");
  if (Number.isNaN(instant)) return null;
  let grade: Grade | null = null;
  if (batch) {
    const name = event.applied_rating;
    if (name === undefined || name === null || !Object.hasOwn(GRADE_BY_NAME, name)) return null;
    grade = GRADE_BY_NAME[name];
  }
  return {
    pointId,
    review: {
      instant,
      id: event.id,
      session: (batch ? event.session_id : event.action_session_id) ?? event.id,
      grade,
      targetDue: Date.parse(event.target_due ?? ""),
    },
  };
}

/** Every review the schedule takes, per point, in order, the first of each session only. */
function pointReviews(events: readonly AnyEvent[], language: string): Map<string, PointReview[]> {
  const byPoint = new Map<string, PointReview[]>();
  for (const event of events) {
    const read = readReview(event, language);
    if (!read) continue;
    const list = byPoint.get(read.pointId);
    if (list) list.push(read.review);
    else byPoint.set(read.pointId, [read.review]);
  }
  for (const [pointId, list] of byPoint) {
    list.sort((a, b) => a.instant - b.instant || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const sessions = new Set<string>();
    byPoint.set(pointId, list.filter(({ session }) => !sessions.has(session) && sessions.add(session)));
  }
  return byPoint;
}

/** The ids of the points with a review the schedule takes that was written (`ts`) at or after `sinceMs`. */
export function pointsReviewedSince(log: LogPart, language: string, sinceMs: number): Set<string> {
  const events = progressSince(log.all, resetEpochFor(log.progressResets, language));
  return new Set(events.flatMap((event) => {
    const read = Date.parse(event.ts) >= sinceMs ? readReview(event, language) : null;
    return read ? [read.pointId] : [];
  }));
}

/** When each point was first learned: the events `completedPieces` counts. */
function learnedPoints(events: readonly AnyEvent[], language: string): Map<string, number> {
  const learned = new Map<string, number>();
  for (const event of events) {
    if (!event.type.startsWith("grammar_")) continue;
    const at = Date.parse(event.ts);
    if (Number.isNaN(at)) continue;
    for (const pointId of completedPieces([event], language)) {
      const before = learned.get(pointId);
      if (before === undefined || at < before) learned.set(pointId, at);
    }
  }
  return learned;
}

/** True when the log holds a learned point or a review: without either no point can be due, and no pack need be read. */
export function hasGrammarPoints(log: LogPart, language: string): boolean {
  const events = progressSince(log.all, resetEpochFor(log.progressResets, language));
  return learnedPoints(events, language).size > 0 || pointReviews(events, language).size > 0;
}

/** Midnight, on the learner's clock, at the start of the day `days` after the day of `ms`. */
function localMidnight(ms: number, days: number): number {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() + days);
  return day.getTime();
}

export function grammarPointStates(log: LogPart, language: string, nowMs: number, playable: PlayablePoints): Map<string, GrammarPointState> {
  const events = progressSince(log.all, resetEpochFor(log.progressResets, language));
  const learned = learnedPoints(events, language);
  const reviews = pointReviews(events, language);
  const scheduler = pointScheduler();
  const states = new Map<string, GrammarPointState>();

  for (const pointId of new Set([...learned.keys(), ...reviews.keys()])) {
    let card: Card | null = null;
    let instant: number | null = null;
    let reviewCount = 0;
    const list = reviews.get(pointId) ?? [];
    for (const review of list) {
      instant = monotonicInstant(instant, review.instant);
      const at = new Date(instant);
      if (review.grade !== null) {
        card = scheduler.next(card ?? createEmptyCard(at), at, review.grade).card;
      } else {
        const later: number = instant + REVIEW_MUCH_LATER_INTERVAL_DAYS * DAY_MS;
        const base: Card = card ?? createEmptyCard(at);
        card = {
          ...base,
          state: State.Review,
          learning_steps: 0,
          due: new Date(Number.isNaN(review.targetDue) ? later : Math.max(review.targetDue, later)),
          last_review: at,
          scheduled_days: REVIEW_MUCH_LATER_INTERVAL_DAYS,
          reps: Math.max(1, base.reps),
          difficulty: card ? card.difficulty : 5,
          // With this stability, 180 days is the interval FSRS itself would give.
          stability: REVIEW_MUCH_LATER_INTERVAL_DAYS / scheduler.interval_modifier,
        };
      }
      reviewCount += 1;
    }
    const firstReviewAt = list.length > 0 ? list[0].instant : null;
    // A point whose learned event hasn't arrived from the other device yet counts from its first review.
    const learnedAt = learned.get(pointId) ?? firstReviewAt!;
    states.set(pointId, {
      learnedAt, card, reviewCount, firstReviewAt,
      dueAt: card ? card.due.getTime()
        : learnedAt >= GRAMMAR_REVIEWS_SINCE ? learnedAt + FIRST_FSRS_REVIEW_DELAY_MS : Number.POSITIVE_INFINITY,
    });
  }

  // Points learned before the reviews existed start a few a day, from the day the learner really starts.
  const old = [...states].filter(([, state]) => state.learnedAt < GRAMMAR_REVIEWS_SINCE);
  const start = old.reduce((first, [, state]) => Math.min(first, state.firstReviewAt ?? first), Number.POSITIVE_INFINITY);
  old.filter(([pointId]) => playable.has(pointId))
    .sort(([a, left], [b, right]) => left.learnedAt - right.learnedAt || (a < b ? -1 : 1))
    .forEach(([pointId, state], place) => {
      if (state.card) return;
      const days = Math.floor(place / OLD_POINTS_PER_DAY);
      states.set(pointId, { ...state, dueAt: localMidnight(Number.isFinite(start) ? start : nowMs, days) });
    });
  return states;
}

/** The points due at `nowMs`, earliest first. No limit. */
export function dueGrammarPoints(states: ReadonlyMap<string, GrammarPointState>, nowMs: number, playable: PlayablePoints): string[] {
  return [...states]
    .filter(([pointId, state]) => playable.has(pointId) && state.dueAt <= nowMs)
    .sort(([a, left], [b, right]) => left.dueAt - right.dueAt || (a < b ? -1 : 1))
    .map(([pointId]) => pointId);
}

/** What each grade would give a point now: the texts under the buttons, and the days of Good. */
export function grammarPointIntervals(card: Card | null, now: Date = schedulingToday()): { labels: Record<Grade, string>; goodDays: number } {
  const next = pointScheduler().repeat(card ?? createEmptyCard(now), now);
  const label = (grade: Grade) => humanizeInterval(now, next[grade].card.due);
  return { labels: { 1: label(1), 2: label(2), 3: label(3), 4: label(4) }, goodDays: next[Rating.Good].card.scheduled_days };
}

// ---------------------------------------------------------------------------
// Which points can be played
// ---------------------------------------------------------------------------

export interface PlayableGrammarPoint {
  readonly item: GuidedPItem;
  readonly lesson: GuidedLesson;
}

/**
 * The Patterns of this course that a review can show. A point whose number has left the course isn't here, so it doesn't
 * come; its events stay, and its schedule goes on if the number comes back. Whether the learner keeps grammar separate
 * in lessons isn't asked.
 */
export async function playableGrammarPoints(language: string, contentVersion: string): Promise<Map<string, PlayableGrammarPoint>> {
  const points = new Map<string, PlayableGrammarPoint>();
  if (!guidedBuildEnabled() || !GUIDED_LANGUAGES.includes(language)) return points;
  const pack = guidedPackForCourse(await loadGuidedCoursePack(language), language, contentVersion);
  if (!pack || pack.unsignedProductions === true) return points;
  for (const lesson of pack.lessons) {
    for (const item of lesson.items ?? []) {
      if (item.kind === "pattern" && item.examples.length > 0 && !points.has(item.itemId)) points.set(item.itemId, { item, lesson });
    }
  }
  if (points.has(FI964) && (await privateFiBlock(pack)) !== null) points.delete(FI964);
  if (points.has(SV_TARGET) && (await svAccess(pack)).block !== null) points.delete(SV_TARGET);
  return points;
}

// ---------------------------------------------------------------------------
// Writing an answer
// ---------------------------------------------------------------------------

export async function writeGrammarPointReview(input: {
  language: string;
  pointId: string;
  rating: Grade;
  sessionId: string;
  baseRevision: number;
  /** True on a typed or choice card: the app judged the answer. */
  derived: boolean;
}): Promise<GrammarConceptReviewCompletedEvent> {
  const name = NAME_BY_GRADE[input.rating];
  const right = name !== "Again";
  return appendGrammarConceptReviewCompleted({
    lang: input.language,
    concept_id: grammarPointConceptId(input.language, input.pointId),
    source: "batch",
    transition_id: `gpr_${input.sessionId}_${input.pointId}`,
    base_concept_state_revision: input.baseRevision,
    scheduler_version: GRAMMAR_SCHEDULER_VERSION,
    policy_id: GRAMMAR_POINT_POLICY_ID,
    session_id: input.sessionId,
    batch_id: input.sessionId,
    attempt_ids: [],
    derived_rating: name,
    learner_rating: input.derived ? null : name,
    applied_rating: name,
    rating_source: input.derived ? "derived" : "learner",
    override: false,
    item_count: 1,
    correct_first_attempt_count: right ? 1 : 0,
    assisted_count: 0,
    facets_covered: [],
    production_met: input.derived && right,
    completed_at: schedulingToday().toISOString(),
  });
}

/** "Review much later": the point comes back in 180 days. */
export async function writeGrammarPointMuchLater(input: {
  language: string;
  pointId: string;
  sessionId: string;
  baseRevision: number;
}): Promise<GrammarConceptReviewCompletedEvent> {
  const { params } = planReviewMuchLater({
    conceptId: grammarPointConceptId(input.language, input.pointId),
    language: input.language,
    sessionId: input.sessionId,
    actionAt: schedulingToday().toISOString(),
    baseConceptStateRevision: input.baseRevision,
    currentCard: null,
    history: [],
  });
  return appendGrammarConceptReviewCompleted({
    ...params,
    policy_id: GRAMMAR_POINT_POLICY_ID,
    transition_id: `gpl_${input.sessionId}_${input.pointId}`,
  });
}

/** What a Review was built on. An answer is written only while all of it still holds. */
export interface GrammarAnswerBasis {
  readonly language: string;
  readonly sessionId: string;
  readonly account: string;
  readonly epoch: string;
  readonly contentVersion: string;
  readonly playable: PlayablePoints;
}

/**
 * Asked right before each write. "write": write it. "done": this session's answer is in the log already (only the
 * reply to the write was lost). "gone": the point was reviewed elsewhere, the language was reset, or the account or
 * the course is another one: nothing may be written, and the card goes without counting.
 */
export async function grammarAnswerStillWanted(basis: GrammarAnswerBasis, pointId: string): Promise<"write" | "done" | "gone"> {
  const sameOwner = () => getActiveAccountId() === basis.account
    && (cachedContentIndex(basis.language)?.version ?? basis.contentVersion) === basis.contentVersion;
  if (!sameOwner()) return "gone";
  const log = await refreshEventLog();
  if (!sameOwner() || resetEpochFor(log.progressResets, basis.language) !== basis.epoch) return "gone";
  const answered = progressSince(log.all, basis.epoch).some((event) => {
    const read = readReview(event, basis.language);
    return read?.pointId === pointId && read.review.session === basis.sessionId;
  });
  if (answered) return "done";
  const nowMs = schedulingNow();
  const state = grammarPointStates(log, basis.language, nowMs, basis.playable).get(pointId);
  return state && basis.playable.has(pointId) && state.dueAt <= nowMs ? "write" : "gone";
}
