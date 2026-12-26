/**
 * Progress rules for grammar in Foundations lessons.
 *
 * - A Foundations lesson can host grammar bites (the weave file,
 *   `foundations-weave.<lang>.json`).
 * - A grammar point is learned when its piece is completed. It adds the
 *   learner's grammar weight (3, 5 or 10; 5 by default) to the progress
 *   figures and to the lesson's progress bar. It never completes a lesson:
 *   n and the lakes count words only (lakeState.ts does not read this file).
 * - A lesson with an unfinished bite is still to do for Home's next-lesson
 *   rule, even when all its words are learned (dailyLessonSelection.ts).
 * - A card that a finished chunk's new-word screen showed starts the word
 *   session past its two flip steps (gauntlet.ts, `initQueue`).
 *
 * Which points are learned is derived from the grammar events the app already
 * writes (`grammar_step_completed`, `grammar_lesson_completed`,
 * `grammar_lesson_completed_v2`); no new event type is needed. Any of them
 * gives the credit, whenever it was written.
 *
 * What a bite introduced needs more than a completion: grammar finished before
 * the woven lessons existed showed no new-word screen. So a chunk counts as
 * having shown its cards only when its `grammar_step_completed` event carries
 * the optional key `woven_host_lesson_id`, that lesson is still the piece's host
 * in this weave, and the event's `lesson_revision` is the revision of the piece
 * whose new-word cards are being read. Credit and introduction are separate:
 * an old completion keeps its point and introduces nothing.
 */

// ---------------------------------------------------------------------------
// Grammar weight
// ---------------------------------------------------------------------------

export const GRAMMAR_WEIGHTS = [3, 5, 10] as const;
export type GrammarWeight = (typeof GRAMMAR_WEIGHTS)[number];
export const DEFAULT_GRAMMAR_WEIGHT: GrammarWeight = 5;

/** The stored setting as a weight; anything else is the default. */
export function parseGrammarWeight(value: unknown): GrammarWeight {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return GRAMMAR_WEIGHTS.includes(number as GrammarWeight)
    ? (number as GrammarWeight)
    : DEFAULT_GRAMMAR_WEIGHT;
}

// ---------------------------------------------------------------------------
// The weave file
// ---------------------------------------------------------------------------

export interface WeaveEarlyCard {
  readonly cardId: string;
  /** The Foundations lesson number the card belongs to (after the host). */
  readonly lesson: number;
}

export interface WeavePiece {
  readonly pieceId: string;
  readonly order: number;
  readonly earlyCards: readonly WeaveEarlyCard[];
}

export interface WeaveLesson {
  /** 1-based Foundations lesson number. */
  readonly lesson: number;
  readonly lessonId: string;
  /** In grammar order. */
  readonly pieces: readonly WeavePiece[];
}

export interface FoundationsWeave {
  readonly language: string;
  readonly courseVersion: string;
  /** Only lessons that host a piece. */
  readonly lessons: readonly WeaveLesson[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read a `foundations-weave.v1` document. Null when it is not one, when a
 * piece is hosted twice, or when a lesson appears twice: a weave that cannot
 * be trusted hosts nothing.
 */
export function parseFoundationsWeave(value: unknown): FoundationsWeave | null {
  if (!isRecord(value) || value.schema !== "foundations-weave.v1") return null;
  if (typeof value.language !== "string" || typeof value.course_version !== "string") return null;
  if (!Array.isArray(value.lessons)) return null;
  const lessons: WeaveLesson[] = [];
  const seenLessons = new Set<string>();
  const seenPieces = new Set<string>();
  for (const entry of value.lessons) {
    if (!isRecord(entry) || typeof entry.lesson_id !== "string" || !Number.isInteger(entry.lesson)) return null;
    if (!Array.isArray(entry.pieces) || entry.pieces.length === 0) return null;
    if (seenLessons.has(entry.lesson_id)) return null;
    seenLessons.add(entry.lesson_id);
    const pieces: WeavePiece[] = [];
    for (const piece of entry.pieces) {
      if (!isRecord(piece) || typeof piece.piece_id !== "string" || !Number.isInteger(piece.order)) return null;
      if (seenPieces.has(piece.piece_id) || !Array.isArray(piece.early_cards)) return null;
      seenPieces.add(piece.piece_id);
      const earlyCards: WeaveEarlyCard[] = [];
      for (const card of piece.early_cards) {
        if (!isRecord(card) || typeof card.card_id !== "string" || !Number.isInteger(card.lesson)) return null;
        earlyCards.push({ cardId: card.card_id, lesson: card.lesson as number });
      }
      pieces.push({ pieceId: piece.piece_id, order: piece.order as number, earlyCards });
    }
    pieces.sort((left, right) => left.order - right.order);
    lessons.push({ lesson: entry.lesson as number, lessonId: entry.lesson_id, pieces });
  }
  lessons.sort((left, right) => left.lesson - right.lesson);
  return { language: value.language, courseVersion: value.course_version, lessons };
}

/**
 * The weave for this course, or null. A weave built for another language or
 * course version hosts nothing: its lesson ids and card ids may not be this
 * course's.
 */
export function weaveForCourse(
  weave: FoundationsWeave | null,
  language: string,
  contentVersion: string
): FoundationsWeave | null {
  return weave && weave.language === language && weave.courseVersion === contentVersion ? weave : null;
}

/** The grammar bites of a lesson, in order; empty for a lesson that hosts none. */
export function piecesOfLesson(weave: FoundationsWeave | null, lessonId: string): readonly WeavePiece[] {
  return weave?.lessons.find((lesson) => lesson.lessonId === lessonId)?.pieces ?? [];
}

/** The lesson that hosts a piece, or null. */
export function hostLessonOf(weave: FoundationsWeave | null, pieceId: string): WeaveLesson | null {
  return weave?.lessons.find((lesson) => lesson.pieces.some((piece) => piece.pieceId === pieceId)) ?? null;
}

// ---------------------------------------------------------------------------
// What the learner has done, from the grammar events
// ---------------------------------------------------------------------------

/** The fields of the app's grammar events that these rules read. */
export interface GrammarProgressEvent {
  readonly type: string;
  readonly lang?: string;
  readonly lesson_id?: string;
  readonly step_id?: string;
  /** `grammar_step_completed`: the revision of the piece the chunk belonged to. */
  readonly lesson_revision?: string;
  /**
   * `grammar_step_completed`, optional: the Foundations lesson the chunk was
   * done in, written only by the woven lesson flow (the flow that shows the
   * new-word screens). Absent on every event from before it.
   */
  readonly woven_host_lesson_id?: string;
  /** `grammar_point_met` and `grammar_point_learned`: the point, which is its grammar lesson's id. */
  readonly point_id?: string;
}

/**
 * Ids of the grammar points the learner has learned: the pieces they completed
 * as a grammar lesson (either completion event) and the points they learned in
 * a Guided lesson (`grammar_point_learned`). One set by point id, so a point
 * learned both ways counts once.
 */
export function completedPieces(events: Iterable<GrammarProgressEvent>, language: string): Set<string> {
  const done = new Set<string>();
  for (const event of events) {
    if (event.lang !== language) continue;
    if (
      (event.type === "grammar_lesson_completed" || event.type === "grammar_lesson_completed_v2") &&
      typeof event.lesson_id === "string"
    ) {
      done.add(event.lesson_id);
    } else if (event.type === "grammar_point_learned" && typeof event.point_id === "string") {
      done.add(event.point_id);
    }
  }
  return done;
}

/**
 * Ids of the grammar points the learner has met: they
 * finished the point's first fragment in a Guided lesson (`grammar_point_met`),
 * or they learned the point, in a Guided lesson or as a grammar lesson. The
 * record lasts: it is read whatever style the learner is in now.
 */
export function grammarPointsMet(events: Iterable<GrammarProgressEvent>, language: string): Set<string> {
  const all = [...events];
  const met = completedPieces(all, language);
  for (const event of all) {
    if (event.type === "grammar_point_met" && event.lang === language && typeof event.point_id === "string") {
      met.add(event.point_id);
    }
  }
  return met;
}

export function stepKey(pieceId: string, stepId: string): string {
  return `${pieceId}|${stepId}`;
}

/** Keys (`stepKey`) of the chunks the learner has completed. */
export function completedSteps(events: Iterable<GrammarProgressEvent>, language: string): Set<string> {
  const done = new Set<string>();
  for (const event of events) {
    if (
      event.type === "grammar_step_completed" &&
      event.lang === language &&
      typeof event.lesson_id === "string" &&
      typeof event.step_id === "string"
    ) {
      done.add(stepKey(event.lesson_id, event.step_id));
    }
  }
  return done;
}

// ---------------------------------------------------------------------------
// Rule 1: cards a bite introduced
// ---------------------------------------------------------------------------

/**
 * Per piece, the cards each chunk's new-word screens show (from the lesson
 * declaration), and the revision of the piece that list was read from. The
 * woven lesson flow shows a new-word screen for every card listed here that
 * the learner has not learned; a caller whose flow shows fewer lists fewer.
 */
export interface PieceNewWords {
  readonly pieceId: string;
  /** The piece's `lesson_revision`, as the step events record it. */
  readonly revision: string;
  readonly chunks: readonly { readonly stepId: string; readonly cardIds: readonly string[] }[];
}

/** `pieceId|stepId|revision` of a chunk whose new-word screens were shown. */
function shownKey(pieceId: string, stepId: string, revision: string): string {
  return `${stepKey(pieceId, stepId)}|${revision}`;
}

/**
 * The chunks whose new-word screens this learner was shown (keys: piece,
 * chunk, piece revision). A step event is that evidence only when it names
 * the Foundations lesson it was done in (`woven_host_lesson_id`) and that
 * lesson hosts the piece in this weave. A completion of the whole piece is no
 * evidence, and neither is a step event without the key: both were also
 * written before the woven lessons, with no new-word screen.
 */
function shownChunks(
  events: Iterable<GrammarProgressEvent>,
  language: string,
  weave: FoundationsWeave | null
): Set<string> {
  const shown = new Set<string>();
  if (!weave) return shown;
  for (const event of events) {
    if (
      event.type !== "grammar_step_completed" ||
      event.lang !== language ||
      typeof event.lesson_id !== "string" ||
      typeof event.step_id !== "string" ||
      typeof event.lesson_revision !== "string" ||
      typeof event.woven_host_lesson_id !== "string"
    ) {
      continue;
    }
    if (hostLessonOf(weave, event.lesson_id)?.lessonId !== event.woven_host_lesson_id) continue;
    shown.add(shownKey(event.lesson_id, event.step_id, event.lesson_revision));
  }
  return shown;
}

/**
 * The cards that new-word screens have shown this learner: the new-word cards
 * of every chunk they completed inside its woven lesson, at the piece revision
 * given. Grammar completed any other way (before the woven lessons, in another
 * host, at another revision) introduces nothing, so its cards start with their
 * flip steps; it keeps its credit (`completedPieces`, `completedSteps`).
 * A card listed here that the learner has since learned simply is not in the
 * word session, so callers need not filter.
 */
export function introducedCards(
  pieces: Iterable<PieceNewWords>,
  weave: FoundationsWeave | null,
  events: Iterable<GrammarProgressEvent>,
  language: string
): Set<string> {
  const shown = shownChunks(events, language, weave);
  const introduced = new Set<string>();
  if (shown.size === 0) return introduced;
  for (const piece of pieces) {
    for (const chunk of piece.chunks) {
      if (shown.has(shownKey(piece.pieceId, chunk.stepId, piece.revision))) {
        for (const cardId of chunk.cardIds) introduced.add(cardId);
      }
    }
  }
  return introduced;
}

/**
 * Which terms of a word session start past the flip steps: the positions of
 * the session's cards that a bite introduced. Pass the result to
 * `initQueue` and, per term, to `initTermProgress`.
 */
export function introducedTermIndexes(
  sessionCardIds: readonly string[],
  introduced: ReadonlySet<string>
): Set<number> {
  const indexes = new Set<number>();
  sessionCardIds.forEach((cardId, index) => {
    if (introduced.has(cardId)) indexes.add(index);
  });
  return indexes;
}

// ---------------------------------------------------------------------------
// Rule 2: grammar points and the progress figures
// ---------------------------------------------------------------------------

/** How many of the weave's grammar points the learner has learned. */
export function grammarPointsLearned(weave: FoundationsWeave | null, donePieces: ReadonlySet<string>): number {
  if (!weave) return 0;
  let count = 0;
  for (const lesson of weave.lessons) {
    for (const piece of lesson.pieces) {
      if (donePieces.has(piece.pieceId)) count += 1;
    }
  }
  return count;
}

export interface ProgressFigures {
  /** Words learned; the real word count, never weighted. */
  readonly words: number;
  readonly grammarPoints: number;
  /** words + grammarPoints × weight: how far a bar fills. Not a word count. */
  readonly weighted: number;
}

export function progressFigures(words: number, grammarPoints: number, weight: GrammarWeight): ProgressFigures {
  return { words, grammarPoints, weighted: words + grammarPoints * weight };
}

export interface WovenLessonProgress {
  /** New words plus the weight for each grammar piece. */
  readonly size: number;
  readonly done: number;
  /** 0 to 1; 0 for a lesson with nothing in it. */
  readonly fraction: number;
}

/** The progress bar of a woven lesson. With no piece it is the word bar as today. */
export function wovenLessonProgress(input: {
  readonly activeWordCount: number;
  readonly knownCount: number;
  readonly pieceCount: number;
  readonly piecesDone: number;
  readonly weight: GrammarWeight;
}): WovenLessonProgress {
  const words = Math.max(0, input.activeWordCount);
  const known = Math.min(Math.max(0, input.knownCount), words);
  const pieces = Math.max(0, input.pieceCount);
  const piecesDone = Math.min(Math.max(0, input.piecesDone), pieces);
  const size = words + pieces * input.weight;
  const done = known + piecesDone * input.weight;
  return { size, done, fraction: size === 0 ? 0 : done / size };
}

// ---------------------------------------------------------------------------
// Rule 3: lessons with an unfinished bite
// ---------------------------------------------------------------------------

/** The next bite of a lesson the learner has not finished, in grammar order; null when none is left. */
export function nextUnfinishedBite(
  weave: FoundationsWeave | null,
  lessonId: string,
  donePieces: ReadonlySet<string>
): WeavePiece | null {
  return piecesOfLesson(weave, lessonId).find((piece) => !donePieces.has(piece.pieceId)) ?? null;
}

/**
 * Ids of the lessons that host a bite the learner has not finished. Pass to
 * `dailyPathwayCandidates`, so Home still offers a lesson whose words were
 * all learned as early cards.
 */
export function lessonsWithUnfinishedBites(
  weave: FoundationsWeave | null,
  donePieces: ReadonlySet<string>
): Set<string> {
  const pending = new Set<string>();
  for (const lesson of weave?.lessons ?? []) {
    if (lesson.pieces.some((piece) => !donePieces.has(piece.pieceId))) pending.add(lesson.lessonId);
  }
  return pending;
}
