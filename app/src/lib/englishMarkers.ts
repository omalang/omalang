/**
 * The small English marks of a card side: its article ("a child", "an apple") and the "to" of a verb ("to eat").
 *
 * The article list names one course version and applies to no other, like the card faces. A damaged, missing or
 * outdated list, or a card that was never read, gives no article; it never stops the app. The "to" is read from the
 * ragged verb data: the cards the data labels as something else stand in VERB_CARDS, the rest by their line or card
 * part of speech.
 */
import { senseLines, shownQuestion, type LessonMember } from "./content";
import { displayGloss } from "./displayGloss";
import { cardCourse } from "./displayOverrides";
// With the extension: the scripts that load this folder (app-ts-hooks.mjs) take ".sv" for one.
import sv from "./englishArticles.sv.ts";

export type ArticleList = {
  language: string;
  course_version: string;
  articles: Readonly<Record<string, readonly (readonly [number, string, "a" | "an"])[]>>;
};
export type EnglishMarks = { article: "a" | "an" | null; to: boolean; question?: boolean; mark?: string };
type MarkedCard = Pick<LessonMember, "en"> & Partial<LessonMember>;

const SHIPPED: readonly ArticleList[] = [sv];
let lists: readonly unknown[] = SHIPPED;

/** Both lists, for the dev release check. */
export function articleLists(): readonly ArticleList[] {
  return lists as readonly ArticleList[];
}

/** Test hook: other lists, damaged ones too; null gives the app's own back. */
export function setArticleListsForTests(next: readonly unknown[] | null): void {
  lists = next ?? SHIPPED;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

// For verbs with a different part of speech in the data, our own list isn't in this repository.
export const VERB_CARDS: ReadonlySet<string> = new Set<string>();

/** Whether a sense begins with the English infinitive "to" (not "to pieces", "together", "to-do"). */
export function startsWithTo(sense: string): boolean {
  return /^to (?=\p{L})/u.test(sense);
}

function articleOf(nid: unknown, index: number, shown: string): "a" | "an" | null {
  if (typeof nid !== "string" || nid === "") return null;
  const course = cardCourse(nid);
  if (!course) return null;
  const list = lists.find((one) => isObject(one) && one.language === course.language);
  if (!isObject(list) || list.course_version !== course.version || !isObject(list.articles) || !Object.hasOwn(list.articles, nid)) {
    return null;
  }
  const rows = list.articles[nid];
  if (!Array.isArray(rows)) return null;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 3 || typeof row[0] !== "number" || typeof row[1] !== "string") return null;
    if (row[2] !== "a" && row[2] !== "an") return null;
  }
  for (const row of rows as readonly (readonly [number, string, "a" | "an"])[]) {
    if (row[0] === index + 1 && displayGloss(row[1]).replace(/\?+$/u, "") === shown.replace(/\?+$/u, "")) return row[2];
  }
  return null;
}

/** The marks of one shown line of a card: its article on the first line when listed, "to" on a verb line, and the
 *  question mark of a listed asking line. */
export function englishMarks(member: MarkedCard, index: number, shown: string, language?: string): EnglishMarks | undefined {
  const article = articleOf(member.nid, index, shown);
  const nid = typeof member.nid === "string" ? member.nid : undefined;
  const lines = member.lines;
  const fitted = Array.isArray(lines) && lines.length > 0 && lines.length === senseLines(member).length;
  const verbLine = (nid !== undefined && VERB_CARDS.has(nid)) ||
    (fitted ? lines[index]?.npos === "verb" : member.npos === "verb" || member.pos === "verb");
  const to = verbLine && shown.split(" · ").some(startsWithTo);
  const asked = typeof member.target === "string" && member.target !== ""
    ? shownQuestion(shown, { language, id: member.nid, bare: member.target, line: index + 1 })
    : shown;
  const mark = asked === shown ? "" : asked.slice(shown.length);
  const question = mark !== "";
  if (article === null && !to && !question) return undefined;
  return { article, to, ...(question ? { question: true, mark } : {}) };
}

export function englishLineMarks(member: MarkedCard, lines: readonly { text: string }[], language?: string): (EnglishMarks | undefined)[] {
  return lines.map((line, index) => englishMarks(member, index, line.text, language));
}

/** A line with its article before it: "a child", "an apple"; and its question mark at the end. */
export function markedText(text: string, marks?: EnglishMarks): string {
  const shown = marks?.mark && !text.endsWith(marks.mark) ? `${text}${marks.mark}` : text;
  return marks?.article ? `${marks.article} ${shown}` : shown;
}
