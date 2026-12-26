import type { ProgressState } from "./progressPresentation";

/** Initial calibration constants. Keep them here so previews and launches agree. */
export const REVIEW_SECONDS_PER_CARD = 30;
export const LEARNING_SECONDS_PER_TERM = 90;

export interface DailyCandidate {
  nid: string;
  lessonId: string;
  lessonOrder: number;
  memberOrder: number;
  unit: number;
  state: ProgressState;
  /** Due time for cards due in this snapshot; null for future/unscheduled cards. */
  dueAt: number | null;
  newEligible: boolean;
  optionalContent: boolean;
}

export interface DailySessionLimits {
  // Home offers a subset of the counts in ./content. Settings also offers 40 and "all".
  reviewCount: 5 | 10 | 15 | 20 | 40 | "all";
  learnCount: 5 | 10 | 15 | 20;
  /** Persisted source lesson for this selection event. */
  learnLessonId: string;
  seed: string;
}

/** The daily URL additionally permits zero to suppress either segment. */
export interface DailySessionRequestLimits {
  /** URL values are validated elsewhere; internal round-up may add 1 or 2. */
  reviewCount: number | "all";
  /** URL values are validated elsewhere; internal round-up may add 1 or 2. */
  learnCount: number;
  learnLessonId: string;
  seed: string;
}

export interface DailySessionPlan {
  review: readonly DailyCandidate[];
  learn: readonly DailyCandidate[];
  remainingDue: number;
  remainingNew: number;
  /** New cards left inside the selected lesson only (the hard boundary). */
  remainingInLearnLesson: number;
  nextLessonId: string | null;
  estimatedMinutes: number;
}

export interface DailySessionCounts {
  /** = plan.review.length + plan.remainingDue, for any review cap. */
  totalDue: number;
  /** = plan.learn.length + plan.remainingNew. */
  totalNew: number;
  /** = plan.learn.length: the selected lesson's sitting. */
  learnSize: number;
}

interface PositionedCandidate {
  readonly candidate: DailyCandidate;
  readonly inputOrder: number;
}

interface DueLesson {
  readonly lessonId: string;
  readonly cards: DailyCandidate[];
  index: number;
}

function lexicalCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Small deterministic FNV-1a variant; deliberately depends on no platform API. */
function seededRank(seed: string, key: string): number {
  const value = `${seed}\u0000${key}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function candidateKey(candidate: DailyCandidate): string {
  return `${candidate.lessonId}\u0000${candidate.nid}`;
}

function comparePathPosition(
  left: PositionedCandidate,
  right: PositionedCandidate,
  seed: string
): number {
  return (
    left.candidate.lessonOrder - right.candidate.lessonOrder ||
    left.candidate.memberOrder - right.candidate.memberOrder ||
    Number(left.candidate.optionalContent) - Number(right.candidate.optionalContent) ||
    seededRank(seed, candidateKey(left.candidate)) -
      seededRank(seed, candidateKey(right.candidate)) ||
    lexicalCompare(candidateKey(left.candidate), candidateKey(right.candidate)) ||
    left.inputOrder - right.inputOrder
  );
}

function deduplicate(
  candidates: readonly DailyCandidate[],
  seed: string
): DailyCandidate[] {
  const positioned = candidates.map((candidate, inputOrder) => ({
    candidate,
    inputOrder,
  }));
  positioned.sort((left, right) => comparePathPosition(left, right, seed));

  const seen = new Set<string>();
  const unique: DailyCandidate[] = [];
  for (const { candidate } of positioned) {
    if (seen.has(candidate.nid)) continue;
    seen.add(candidate.nid);
    unique.push(candidate);
  }
  return unique;
}

function compareDueCards(
  left: DailyCandidate,
  right: DailyCandidate,
  seed: string
): number {
  return (
    (left.dueAt ?? Number.POSITIVE_INFINITY) -
      (right.dueAt ?? Number.POSITIVE_INFINITY) ||
    left.memberOrder - right.memberOrder ||
    seededRank(seed, candidateKey(left)) - seededRank(seed, candidateKey(right)) ||
    lexicalCompare(candidateKey(left), candidateKey(right))
  );
}

function dueRoundRobin(
  due: readonly DailyCandidate[],
  requested: number | "all",
  seed: string
): DailyCandidate[] {
  const byLesson = new Map<string, DailyCandidate[]>();
  for (const candidate of due) {
    const lesson = byLesson.get(candidate.lessonId);
    if (lesson) lesson.push(candidate);
    else byLesson.set(candidate.lessonId, [candidate]);
  }

  const lessons: DueLesson[] = [...byLesson].map(([lessonId, cards]) => ({
    lessonId,
    cards: [...cards].sort((left, right) => compareDueCards(left, right, seed)),
    index: 0,
  }));
  const cap = requested === "all"
    ? due.length
    : Math.min(due.length, Math.max(0, Math.floor(requested)));
  const selected: DailyCandidate[] = [];

  while (selected.length < cap) {
    const active = lessons
      .filter((lesson) => lesson.index < lesson.cards.length)
      .sort((left, right) => {
        const leftCard = left.cards[left.index];
        const rightCard = right.cards[right.index];
        return (
          compareDueCards(leftCard, rightCard, seed) ||
          seededRank(seed, left.lessonId) - seededRank(seed, right.lessonId) ||
          lexicalCompare(left.lessonId, right.lessonId)
        );
      });
    if (active.length === 0) break;

    for (const lesson of active) {
      if (selected.length >= cap) break;
      selected.push(lesson.cards[lesson.index]);
      lesson.index++;
    }
  }
  return selected;
}

/** A card Home counts as due and the launch can draw. */
export function isDueState(state: ProgressState, dueAt: number | null): boolean {
  return dueAt !== null && state !== "new";
}
/** A word Home counts as new and the launch can introduce. */
export function isNewState(optionalContent: boolean, newEligible: boolean, state: ProgressState, dueAt: number | null): boolean {
  return !optionalContent && newEligible && state === "new" && dueAt === null;
}
export function isDueCandidate(candidate: DailyCandidate): boolean {
  return isDueState(candidate.state, candidate.dueAt);
}
export function isNewCandidate(candidate: DailyCandidate): boolean {
  return isNewState(candidate.optionalContent, candidate.newEligible, candidate.state, candidate.dueAt);
}

function orderedNewCandidates(
  unique: readonly DailyCandidate[],
  seed: string
): DailyCandidate[] {
  return unique
    .filter(isNewCandidate)
    .sort(
      (left, right) =>
        left.lessonOrder - right.lessonOrder ||
        left.memberOrder - right.memberOrder ||
        seededRank(seed, candidateKey(left)) - seededRank(seed, candidateKey(right)) ||
        lexicalCompare(candidateKey(left), candidateKey(right))
    );
}

/** Initialize the deterministic shuffle stream from the session snapshot. */
function seededRandom(seed: string): () => number {
  let state = seededRank(seed, "lesson-new");
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Deterministically shuffle a fresh copy with the session snapshot seed. */
function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const shuffled = [...items];
  const random = seededRandom(seed);
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [
      shuffled[swapIndex],
      shuffled[index],
    ];
  }
  return shuffled;
}

export function buildDailySession(
  candidates: readonly DailyCandidate[],
  limits: DailySessionLimits
): DailySessionPlan;
export function buildDailySession(
  candidates: readonly DailyCandidate[],
  limits: DailySessionRequestLimits
): DailySessionPlan;
export function buildDailySession(
  candidates: readonly DailyCandidate[],
  limits: DailySessionRequestLimits
): DailySessionPlan {
  const unique = deduplicate(candidates, limits.seed);
  const due = unique.filter(isDueCandidate);
  const review = dueRoundRobin(due, limits.reviewCount, limits.seed);

  const availableNew = orderedNewCandidates(unique, limits.seed);
  // The selected lesson draws every one of its own still-new words. Deduping
  // assigns a word shared by several lessons to the earliest in course-file
  // order, which is not the learner's path order (Foundations Essentials sit
  // first on the path but not in the file), so a shared word would otherwise
  // never be drawn from the selected lesson while that lesson still counts it
  // as unlearned: Home then offered the same exhausted lesson forever.
  const lessonNew = orderedNewCandidates(
    deduplicate(
      candidates.filter((candidate) => candidate.lessonId === limits.learnLessonId),
      limits.seed
    ),
    limits.seed
  );
  const learnCap = Math.min(
    lessonNew.length,
    Math.max(0, Math.floor(limits.learnCount))
  );
  const learn = seededShuffle(lessonNew, limits.seed).slice(0, learnCap);
  const selectedNew = new Set(learn.map((candidate) => candidate.nid));
  const nextLessonId =
    availableNew.find((candidate) => !selectedNew.has(candidate.nid))?.lessonId ??
    null;
  const estimatedSeconds =
    review.length * REVIEW_SECONDS_PER_CARD +
    learn.length * LEARNING_SECONDS_PER_TERM;

  return {
    review,
    learn,
    remainingDue: due.length - review.length,
    remainingNew: availableNew.length - learn.length,
    remainingInLearnLesson: lessonNew.length - learn.length,
    nextLessonId,
    estimatedMinutes:
      estimatedSeconds === 0 ? 0 : Math.ceil(estimatedSeconds / 60),
  };
}
