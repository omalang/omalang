/**
 * What a Guided lesson loads before its first screen.
 *
 * After this returns, the session asks for nothing more: card steps, new-word
 * screens and meaning-on-tap all read the cards loaded here, so a lesson that
 * has started plays on without a network (sound the learner taps aside).
 *
 * The loaders are the Learn session's own (content index, the lesson's chunk,
 * card hydration, the scoped choice pool, the event log, the scheduler's
 * learned set); tests pass fakes.
 */

import { loadChunk, loadIndex, resolveSessionLesson, type ContentIndex, type LanguageCode, type Lesson, type LessonMember } from "./content";
import { hydrateNids } from "./customLesson";
import { buildScopedMcPool, type McPoolEntry } from "./distractors";
import { loadEventLog } from "./events";
import { guidedCardOnlyFaces } from "./guidedCardOnly";
import { GuidedCardFaceError, loadGuidedCardFaces, resolveGuidedCardFaces, type GuidedCardFaceTable, type GuidedLessonFaces } from "./guidedCardFace";
import type { GuidedLesson } from "./guidedPack";
import { guidedLessonIsFixed } from "./guidedSequence";
import { guidedCardsToLoad } from "./guidedSession";
import { knownSet } from "./scheduler";
import { completedPieces, grammarPointsMet, type GrammarProgressEvent } from "./wovenLesson";

export interface GuidedLessonData {
  /** The live course version (the content index's). */
  contentVersion: string;
  /** The Foundations lesson as the Learn session has it (its theme sets the card steps' choices). */
  courseLesson: Lesson;
  /** Every card on the lesson's preload and gloss lists that could be loaded, by card id. */
  cards: ReadonlyMap<string, LessonMember>;
  /** The choices of the card steps: the Learn session's pool for this lesson. */
  mcPool: McPoolEntry[];
  learnedCards: ReadonlySet<string>;
  /** Points whose first fragment the learner has finished, in either style (`grammarPointsMet`). */
  metPoints: ReadonlySet<string>;
  /** Points the learner has learned, in either style (`completedPieces`). */
  learnedPoints: ReadonlySet<string>;
  /** The lesson's card faces (docs/guided-card-face.v0.md): the render helpers read the token rows here. Absent when the lesson has no row. */
  faces?: GuidedLessonFaces;
}

export interface GuidedLessonLoaders {
  loadIndex(language: LanguageCode): Promise<ContentIndex>;
  resolveLesson(index: ContentIndex, lessonId: string): Promise<Lesson | undefined>;
  /** `notions` (card id to notion id) picks the pinned notion of a card, as `hydrateNids` does; it is passed only when a row pins one. */
  hydrate(index: ContentIndex, cardIds: readonly string[], notions?: ReadonlyMap<string, string>): Promise<LessonMember[]>;
  mcPool(index: ContentIndex, lessonId: string): Promise<McPoolEntry[]>;
  events(): Promise<readonly GrammarProgressEvent[]>;
  learned(cardIds: string[]): Promise<Set<string>>;
  /** The language's card-face table, or null (optional: a loader set without it means no table). */
  faces?(language: LanguageCode): Promise<GuidedCardFaceTable | null>;
}

export const defaultGuidedLessonLoaders: GuidedLessonLoaders = {
  loadIndex: (language) => loadIndex(language),
  resolveLesson: (index, lessonId) => resolveSessionLesson(index, lessonId),
  hydrate: (index, cardIds, notions) => hydrateNids(index, cardIds, undefined, notions),
  mcPool: (index, lessonId) => buildScopedMcPool(index, lessonId, (subunit) => loadChunk(index.language as LanguageCode, subunit)),
  events: async () => (await loadEventLog()).all as readonly GrammarProgressEvent[],
  learned: (cardIds) => knownSet(cardIds),
  faces: (language) => loadGuidedCardFaces(language),
};

/**
 * The warning for a lesson that is refused. A lesson with a play order (a v1 lesson) never plays as the Learn
 * session; the chooser answers `unavailable` for it (guidedLessonChoice.ts, spec FOUNDATIONS-REBUILD 3.8, FR-S1).
 * A v0 lesson keeps its text.
 */
function refusal(lesson: GuidedLesson, reason: string): string {
  return `Guided lesson ${lesson.foundationsLessonId} ${guidedLessonIsFixed(lesson) ? "cannot play" : "plays as the Learn session"}: ${reason}`;
}

/**
 * Load everything the lesson needs, or null when its Foundations lesson is not
 * in the course. A card that cannot be loaded is left out of `cards`: its
 * screens show their fallback line and the session still plays.
 */
export async function loadGuidedLessonData(
  language: LanguageCode,
  lesson: GuidedLesson,
  loaders: GuidedLessonLoaders = defaultGuidedLessonLoaders
): Promise<GuidedLessonData | null> {
  const index = await loaders.loadIndex(language);
  const courseLesson = await loaders.resolveLesson(index, lesson.foundationsLessonId);
  if (!courseLesson) return null;
  const cardIds = guidedCardsToLoad(lesson);
  const table = (await loaders.faces?.(language)) ?? null;
  const resolved = resolveGuidedCardFaces(lesson.cardsOnly === true || lesson.patternOnly !== undefined ? guidedCardOnlyFaces(table, cardIds) : table, {
    language,
    lesson,
    contentVersion: index.version,
    cardIds,
  });
  if (!resolved.ok) {
    console.warn(refusal(lesson, `${resolved.reason}.`));
    return null;
  }
  const faces = resolved.faces;
  const notions = guidedLessonNotions(lesson, faces.notions);
  if (notions === null) {
    console.warn(refusal(lesson, "its card-face table pins another sense than its play order."));
    return null;
  }
  const [members, mcPool, events, learnedCards] = await Promise.all([
    notions.size > 0 ? loaders.hydrate(index, cardIds, notions) : loaders.hydrate(index, cardIds),
    loaders.mcPool(index, lesson.foundationsLessonId),
    loaders.events(),
    loaders.learned([...new Set([...lesson.cardIds, ...cardIds])]),
  ]);
  const wanted = new Set(cardIds);
  let cards: Map<string, LessonMember>;
  try {
    cards = new Map(members.filter((member) => wanted.has(member.nid)).map((member) => [member.nid, faces.member(member)] as const));
  } catch (error) {
    if (!(error instanceof GuidedCardFaceError)) throw error;
    console.warn(refusal(lesson, `${error.message}.`));
    return null;
  }
  return {
    contentVersion: index.version,
    courseLesson,
    cards,
    mcPool: faces.empty ? mcPool : mcPool.map((entry) => faces.poolEntry(entry)),
    learnedCards,
    metPoints: grammarPointsMet(events, language),
    learnedPoints: completedPieces(events, language),
    ...(faces.empty ? {} : { faces }),
  };
}

/**
 * The sense each card shows: a v1 lesson's card nodes pin their notion (one
 * realization can carry several senses), merged with the card-face rows; null
 * when a row pins another notion than the play order (spec FOUNDATIONS-REBUILD 3.8).
 */
export function guidedLessonNotions(lesson: GuidedLesson, faceNotions: ReadonlyMap<string, string>): ReadonlyMap<string, string> | null {
  if (!lesson.nodes) return faceNotions;
  const notions = new Map(faceNotions);
  for (const node of lesson.nodes) {
    if (node.type !== "card") continue;
    const pinned = notions.get(node.cardId);
    if (pinned !== undefined && pinned !== node.notionId) return null;
    notions.set(node.cardId, node.notionId);
  }
  return notions;
}

/**
 * Whether the lesson can play: every card that gets a new-word screen or card
 * steps (the preload list) loaded. A gloss card that did not load only loses
 * its meaning on tap, so it does not stop the lesson.
 */
export function guidedLessonPlayable(lesson: GuidedLesson, data: Pick<GuidedLessonData, "cards">): boolean {
  return lesson.preloadCardIds.every((cardId) => data.cards.has(cardId));
}
