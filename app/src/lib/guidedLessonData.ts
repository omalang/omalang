/**
 * Load every card on the lesson's preload and gloss lists before the first screen.
 *
 * After this returns, the session asks for nothing more: card steps, new-word
 * screens and meaning-on-tap all read the cards loaded here, so a lesson that
 * has started plays on without a network (sound the learner taps aside).
 *
 * The loaders are the Learn session's own (content index, the lesson's chunk,
 * card hydration, the scoped choice pool, the event log, the scheduler's
 * learned set); tests pass fakes.
 */

import { progressSince, resetEpochFor } from "@/lib/progressBoundary";
import { loadChunk, loadIndex, resolveSessionLesson, type ContentIndex, type LanguageCode, type Lesson, type LessonMember } from "./content";
import { teachingKey } from "./teaching";
import { hydrateNids } from "./customLesson";
import { buildScopedMcPool, type McPoolEntry } from "./distractors";
import { loadEventLog, type AnyEvent } from "./events";
import { loadGrammarCatalog, type GrammarCatalog } from "./grammarCatalog";
import { svAccess, SV_TARGET, type SvAccess } from "./sv955Gate";
import { guidedCardOnlyFaces } from "./guidedCardOnly";
import {
  GuidedCardFaceError,
  guidedCardFaceFailureReason,
  loadGuidedCardFaces,
  resolveGuidedCardFaces,
  type GuidedCardFaceFailureReason,
  type GuidedCardFaceTable,
  type GuidedFaceRefusal,
  type GuidedLessonFaces,
} from "./guidedCardFace";
import { checkedCardCompleted, checkedCardOwner, FI18_CHECK, FI964, fi964Block, type CheckedCardProgressEvent, type Fi964Block } from "./guidedCheckedCard";
import type { GuidedLesson, GuidedPack } from "./guidedPack";
import { guidedLessonIsFixed } from "./guidedSequence";
import { guidedCardsToLoad } from "./guidedSession";
import { knownSet } from "./scheduler";
import { completedPieces, grammarPointsMet } from "./wovenLesson";

export interface GuidedLessonData {
  /** The live course version (the content index's). */
  contentVersion: string;
  /** The Foundations lesson as the Learn session has it (its theme sets the card steps' choices). */
  courseLesson: Lesson;
  /** Every card on the lesson's preload and gloss lists that could be loaded, by card id. */
  cards: ReadonlyMap<string, LessonMember>;
  /** The choices of the card steps: the Learn session's pool for this lesson. */
  mcPool: McPoolEntry[];
  progressKeys?: ReadonlyMap<string,string>;
  learnedCards: ReadonlySet<string>;
  /** Points whose first fragment the learner has finished, in either style (`grammarPointsMet`). */
  metPoints: ReadonlySet<string>;
  /** Points the learner has learned, in either style (`completedPieces`). */
  learnedPoints: ReadonlySet<string>;
  completedChecks?: ReadonlySet<string>;
  fi18Checked?: boolean;
  svAccess?: SvAccess;
  /** The lesson's card faces: the render helpers read the token rows here. Absent when the lesson has no row. */
  faces?: GuidedLessonFaces;
}

export interface GuidedLessonLoaders {
  loadIndex(language: LanguageCode): Promise<ContentIndex>;
  resolveLesson(index: ContentIndex, lessonId: string): Promise<Lesson | undefined>;
  /** `notions` (card id to notion id) picks the pinned notion of a card, as `hydrateNids` does; it is passed only when a row pins one. */
  hydrate(index: ContentIndex, cardIds: readonly string[], notions?: ReadonlyMap<string, string>): Promise<LessonMember[]>;
  mcPool(index: ContentIndex, lessonId: string): Promise<McPoolEntry[]>;
  catalogue?(language: LanguageCode): Promise<GrammarCatalog | null>;
  assessmentEvents?(): Promise<readonly AnyEvent[]>;
  events(language: string): Promise<readonly CheckedCardProgressEvent[]>;
  learned(cardIds: string[]): Promise<Set<string>>;
  /** The language's card-face table, or null (optional: a loader set without it means no table). */
  faces?(language: LanguageCode): Promise<GuidedCardFaceTable | null>;
}

export const defaultGuidedLessonLoaders: GuidedLessonLoaders = {
  loadIndex: (language) => loadIndex(language),
  resolveLesson: (index, lessonId) => resolveSessionLesson(index, lessonId),
  hydrate: (index, cardIds, notions) => hydrateNids(index, cardIds, undefined, notions),
  mcPool: (index, lessonId) => buildScopedMcPool(index, lessonId, (subunit) => loadChunk(index.language as LanguageCode, subunit)),
  catalogue: language => loadGrammarCatalog(language),
  assessmentEvents: async () => {
    const log = await loadEventLog();
    return progressSince(log.all, resetEpochFor(log.progressResets, "sv"));
  },
  events: async (language) => {
    const log = await loadEventLog();
    return progressSince(log.all, resetEpochFor(log.progressResets, language));
  },
  learned: (cardIds) => knownSet(cardIds),
  faces: (language) => loadGuidedCardFaces(language),
};

/**
 * The warning for a lesson that is refused. A lesson with a play order (a v1 lesson) never plays as the Learn
 * session; the chooser answers `unavailable` for it (guidedLessonChoice.ts).
 * A v0 lesson falls back to the Learn session.
 */
function refusal(
  lesson: GuidedLesson,
  reason: GuidedFaceRefusal | GuidedCardFaceFailureReason | "its card-face table pins another sense than its play order"
): string {
  const prefix = guidedLessonIsFixed(lesson) ? "Guided lesson cannot play:" : "Guided lesson plays as the Learn session:";
  return `${prefix} ${reason}.`;
}

/**
 * Load everything the lesson needs, or null when its Foundations lesson is not
 * in the course. A card that cannot be loaded is left out of `cards`: its
 * screens show their fallback line and the session still plays.
 */
export async function loadGuidedLessonData(
  language: LanguageCode,
  lesson: GuidedLesson,
  loaders: GuidedLessonLoaders = defaultGuidedLessonLoaders,
  pack?: GuidedPack,
): Promise<GuidedLessonData | null> {
  const index = await loaders.loadIndex(language);
  const courseLesson = await loaders.resolveLesson(index, lesson.foundationsLessonId);
  if (!courseLesson) return null;
  const cardIds = guidedCardsToLoad(lesson);
  const staticCards = index.library_tree?.schema_version === 3;
  const table = (await loaders.faces?.(language)) ?? null;
  const resolved = resolveGuidedCardFaces(lesson.cardsOnly === true || lesson.patternOnly !== undefined ? guidedCardOnlyFaces(table, cardIds) : table, {
    language,
    lesson,
    contentVersion: index.version,
    cardIds,
    staticCards,
  });
  if (!resolved.ok) {
    console.warn(refusal(lesson, resolved.reason));
    return null;
  }
  const faces = resolved.faces;
  const notions = guidedLessonNotions(lesson, faces.notions, staticCards);
  if (notions === null) {
    console.warn(refusal(lesson, "its card-face table pins another sense than its play order"));
    return null;
  }
  const host=index.lessons?.find(row=>row.id===courseLesson.id);
  const keys=new Map<string,string>();
  if (host?.teaching) {
    for(const [i,t] of host.teaching.entries()) {
      const triple=host.m[i];
      if (notions.has(triple[0]) && notions.get(triple[0])!==t.meaning) return null;
      keys.set(triple[0],teachingKey(index,triple));
    }
  }
  const requested=[...new Set([...lesson.cardIds,...cardIds])];
  const [members, mcPool, events, known] = await Promise.all([
    notions.size > 0 ? loaders.hydrate(index, cardIds, notions) : loaders.hydrate(index, cardIds),
    loaders.mcPool(index, lesson.foundationsLessonId),
    loaders.events(language),
    loaders.learned(requested.map(id=>keys.get(id)??id)),
  ]);
  const learnedCards=keys.size ? new Set(requested.filter(id=>known.has(keys.get(id)??id))) : known;
  if (host?.teaching?.some((t,i)=>t.review_of && lesson.preloadCardIds.includes(host.m[i][0]) && !learnedCards.has(host.m[i][0]))) return null;
  const wanted = new Set(cardIds);
  let cards: Map<string, LessonMember>;
  try {
    cards = new Map(members.filter((member) => wanted.has(member.nid)).map((member) => [member.nid, faces.member(member)] as const));
  } catch (error) {
    if (!(error instanceof GuidedCardFaceError)) throw error;
    console.warn(refusal(lesson, guidedCardFaceFailureReason(error)));
    return null;
  }
  const access = language === "sv" && pack && pack.courseVersion === index.version &&
    lesson.items?.some(i => i.itemId === SV_TARGET)
    ? await svAccess(pack, await loaders.catalogue?.("sv").catch(() => null), await loaders.assessmentEvents?.())
    : undefined;
  return {
    ...(access && { svAccess: access }),
    contentVersion: index.version,
    courseLesson,
    ...(keys.size && {progressKeys:keys}),
    cards,
    mcPool: faces.empty ? mcPool : mcPool.map((entry) => faces.poolEntry(entry)),
    learnedCards,
    metPoints: grammarPointsMet(events, language),
    learnedPoints: completedPieces(events, language),
    ...(language === "fi" && lesson.items?.some((item) => item.kind === "pattern" && item.itemId === FI964) ? { fi18Checked: checkedCardCompleted(events, language, FI18_CHECK) } : {}),
    ...(lesson.checkedCards?.length ? {
      completedChecks: completedChecksOf(events, language, lesson),
    } : {}),
    ...(faces.empty ? {} : { faces }),
  };
}

function completedChecksOf(events: readonly CheckedCardProgressEvent[], language: LanguageCode, lesson: GuidedLesson): ReadonlySet<string> {
  return new Set((lesson.checkedCards ?? []).flatMap((card) => {
    const owner = checkedCardOwner(lesson, card);
    return owner && checkedCardCompleted(events, language, owner) ? [card.itemId] : [];
  }));
}

/** The lesson's checks that are in the event log now. The player opens a lesson again within one visit, so its launch data can be old. */
export async function currentCompletedChecks(language: LanguageCode, lesson: GuidedLesson): Promise<ReadonlySet<string>> {
  return completedChecksOf(await defaultGuidedLessonLoaders.events(language), language, lesson);
}

/** The gated Pattern's gate in ordinary play, from the event log now. The private build has its own check (`privateFiBlock`). A failed read stays closed. */
export async function ordinaryFiBlock(pack: GuidedPack): Promise<Fi964Block | null> {
  try {
    const events = await defaultGuidedLessonLoaders.events("fi");
    return fi964Block(pack, checkedCardCompleted(events, "fi", FI18_CHECK), completedPieces(events, "fi"));
  } catch {
    return "not-emitted";
  }
}

/**
 * The sense each card shows: a v1 lesson's card nodes pin their notion (one
 * realization can carry several senses), merged with the card-face rows; null
 * when a row pins another notion than the play order.
 * With `staticCards` (library tree 3) a card is the same everywhere, so two pins never conflict.
 */
export function guidedLessonNotions(
  lesson: GuidedLesson,
  faceNotions: ReadonlyMap<string, string>,
  staticCards = false
): ReadonlyMap<string, string> | null {
  if (!lesson.nodes) return faceNotions;
  const notions = new Map(faceNotions);
  for (const node of lesson.nodes) {
    if (node.type !== "card") continue;
    const pinned = notions.get(node.cardId);
    if (!staticCards && pinned !== undefined && pinned !== node.notionId) return null;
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
