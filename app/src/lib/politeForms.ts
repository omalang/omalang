import { gradeTypedAnswer, type TypedAnswerGrade } from "./answerCheck";
import table from "./politeForms.v1.json";
import { foldYo } from "./yoFold";

interface PoliteRow { plain: string; polite: string; note: boolean }
const ROWS: Readonly<Record<string, readonly PoliteRow[] | undefined>> = table.languages;

/** The words of a text, without stress marks, and with ё as е, as answers are compared. */
const words = (text: string): string[] =>
  foldYo(text.normalize("NFC").replaceAll("\u0301", "")).match(/[\p{L}\p{M}]+/gu) ?? [];
/** As listed, or with a capital at the start of a sentence. Never the other way: "sie" is not "Sie". */
const sameWord = (word: string, listed: string): boolean =>
  word === listed || word === listed.charAt(0).toLocaleUpperCase() + listed.slice(1);
function contains(text: string, phrase: string): boolean {
  const all = words(text);
  const part = words(phrase);
  return all.some((_, start) => part.every((word, i) => start + i < all.length && sameWord(all[start + i], word)));
}

/** The answer was accepted as the polite form of the card's plain "you". Display only. */
export function isPoliteAnswer({ typed, target, others, grade, caseInsensitive, optionalPrefix, language }: {
  typed: string; target: string; others: readonly string[]; grade: TypedAnswerGrade;
  caseInsensitive: boolean; optionalPrefix?: string | readonly string[] | null; language: string;
}): boolean {
  if (grade === "wrong" || others.length === 0) return false;
  const all = ROWS[language] ?? [];
  const pairs = all.filter((row) => row.note && contains(target, row.plain) && !contains(target, row.polite));
  if (pairs.length === 0) return false;
  // A "no" row wins wherever its word stands in the answer, also when the card leaves its own "you" out.
  const polite = others.filter((form) =>
    pairs.some((row) => contains(form, row.polite) && !contains(form, row.plain)) &&
    !all.some((row) => !row.note && contains(form, row.polite)));
  if (polite.length === 0) return false;
  const options = { optionalPrefix, language };
  if (gradeTypedAnswer(typed, target, [], caseInsensitive, options) === grade) return false;
  return polite.some((form) => gradeTypedAnswer(typed, "", [form], caseInsensitive, options) === grade);
}
