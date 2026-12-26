/**
 * What the end of a set shows: its heading, what was learned in it, and how far the lesson is. Pure:
 * it reads the open session and the lesson's loaded cards, and stores nothing.
 */
import { asStored, plainSenses, plainYou } from "@/lib/displayGloss";
import { shownQuestion, type LessonMember } from "@/lib/content";
import type { GuidedLessonData } from "@/lib/guidedLessonData";
import type { GuidedLesson } from "@/lib/guidedPack";
import type { GuidedItem, GuidedSessionState } from "@/lib/guidedSession";
import { selectGuidedSitting, type GuidedSitting } from "@/lib/guidedSitting";
import { recapGloss, recapGlosses, MEANING_UNAVAILABLE } from "@/lib/learnerGloss";
import { playOrderUnitKey } from "@/lib/playOrderSession";
import { countCopy, sessionEndHeading } from "@/lib/sessionEndLakes";

export interface SetEndRow {
  readonly key: string;
  readonly target: string;
  readonly meaning: string;
  /** A grammar card. A phrase is a word: it is one of the lesson's cards. */
  readonly grammar: boolean;
}

/** New words and grammar points, counted apart. */
export interface SetCounts {
  readonly words: number;
  readonly grammar: number;
}

export interface SetEnd {
  /** The lesson's name. */
  readonly title: string;
  readonly heading: string;
  /** What was learned in this set, in its order; a word marked "I already know this word" is not in it. */
  readonly learned: readonly SetEndRow[];
  /** The lesson's cards that were started, before or in this visit, out of all of them. */
  readonly introduced: number;
  readonly total: number;
}

/** Why a card left the session, from the card's own two callbacks: "I already know this word", or a report that removes it. */
export type CardMark = "known" | "reported";
export type CardMarks = ReadonlyMap<string, CardMark>;

type Played = Pick<GuidedSessionState, "played" | "queue" | "graduatedCards" | "learnedPoints">;
type LessonCards = Pick<GuidedLessonData, "cards" | "courseLesson" | "learnedCards">;

const CARD = "card:";
const ITEM = "item:";
const idOf = (key: string) => key.slice(key.indexOf(":") + 1);

/**
 * How many of these words the learner said they already know, in this open visit. A word that left for another reason, or
 * for one nobody knows any more (after a reload), is not one of them.
 */
export function knewCount(words: readonly { nid: string }[], graduatedCards: readonly string[], marks: CardMarks): number {
  return words.filter(({ nid }) => marks.get(nid) === "known" && !graduatedCards.includes(nid)).length;
}

/** The heading of what was learned, counted from the list, so that the two add up; null when no grammar is in it. */
function grammarHeading({ words, grammar }: SetCounts): string | null {
  if (grammar === 0) return null;
  const points = `${countCopy(grammar, words === 0)} grammar ${grammar === 1 ? "point" : "points"}`;
  return words === 0 ? points : `${countCopy(words, true)} new ${words === 1 ? "word" : "words"}, ${points}`;
}

export function setEnd(sitting: GuidedSitting, session: Played, lesson: GuidedLesson, data: LessonCards, marks: CardMarks, language?: string): SetEnd {
  const graduated = new Set(session.graduatedCards);
  const words = sitting.itemKeys.flatMap((key) => (key.startsWith(CARD) ? data.cards.get(idOf(key)) ?? [] : []));
  const learnedWords = words.filter(({ nid }) => graduated.has(nid));
  const glosses = asStored(() => recapGlosses(learnedWords));
  const lang = language ?? (lesson.foundationsLessonId.includes(":") ? lesson.foundationsLessonId.split(":").pop() : undefined);
  const asked = (id: string, bare: string, text = bare, line?: number) => shownQuestion(text, { language: lang, id, bare, line });
  const known = (member: LessonMember) => {
    const id = member.nid;
    const bare = member.target;
    const meaning = plainSenses(glosses.get(member.nid) ?? recapGloss(member));
    return {
      target: asked(id, bare, member.target),
      meaning: meaning === MEANING_UNAVAILABLE ? meaning : asked(id, bare, meaning, 1),
    };
  };
  const learned = sitting.itemKeys.flatMap((key): SetEndRow[] => {
    const id = idOf(key);
    // An item missed to the end is not learned: it comes again.
    if (!graduated.has(id) && !(key.startsWith(ITEM) && session.learnedPoints.includes(id))) return [];
    if (key.startsWith(CARD)) {
      const member = data.cards.get(id);
      if (!member) return [];
      const { target, meaning } = known(member);
      return [{ key, target, meaning, grammar: false }];
    }
    const item = lesson.items?.find((entry) => entry.itemId === id);
    return item ? [{
      key,
      target: asked(item.itemId, item.front.text, item.front.text),
      meaning: asked(item.itemId, item.front.text, plainYou(item.back), 1),
      grammar: item.kind === "pattern",
    }] : [];
  });
  const grammar = learned.filter((row) => row.grammar).length;
  const counts = { words: learned.length - grammar, grammar };
  const finished = new Set([...sitting.priorKeys, ...sitting.itemKeys]);
  return {
    title: data.courseLesson.title,
    heading: grammarHeading(counts) ?? sessionEndHeading({ learned: counts.words, knew: knewCount(words, session.graduatedCards, marks), reviewed: 0, practice: false, set: true }),
    learned,
    introduced: lesson.cardIds.filter((id) => data.learnedCards.has(id) || finished.has(CARD + id) || finished.has(ITEM + id)).length,
    total: lesson.cardIds.length,
  };
}

/**
 * What the next set of `size` holds; null when it holds nothing, a checked card or a card that is not loaded. Selected
 * as `nextSitting` does.
 */
export function nextSetCounts(
  rest: readonly GuidedItem[],
  sitting: GuidedSitting,
  session: Pick<GuidedSessionState, "played">,
  lesson: GuidedLesson,
  data: Pick<LessonCards, "cards" | "learnedCards">,
  size: number,
): SetCounts | null {
  const seen = new Set(session.played.flatMap((item) => playOrderUnitKey(item) ?? []));
  const prior = [...sitting.priorKeys, ...sitting.itemKeys, ...Object.keys(sitting.attach)];
  const { itemKeys } = selectGuidedSitting(rest, lesson, size, seen, prior, data.learnedCards);
  const checked = new Set(lesson.checkedCards?.map(({ itemId }) => itemId));
  const kinds = itemKeys.map((key) => {
    const id = idOf(key);
    if (key.startsWith(CARD)) return data.cards.has(id) && !checked.has(id) ? "word" : null;
    return lesson.items?.find((entry) => entry.itemId === id)?.kind ?? null;
  });
  if (kinds.length === 0 || kinds.includes(null)) return null;
  const grammar = kinds.filter((kind) => kind === "pattern").length;
  return { words: kinds.length - grammar, grammar };
}
