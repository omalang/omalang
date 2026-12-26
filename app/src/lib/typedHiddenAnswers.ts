import type { LessonMember } from "./content";

// For cards with the same English prompt, our own list isn't in this repository.
const PAIRS: readonly (readonly [language: string, nid: string, word: string, other: string])[] = [];

/** The hidden answers of a typed card. A card outside the table gets its own `hidden_answers` value back. */
export function typedHiddenAnswers(
  member: Pick<LessonMember, "nid" | "target" | "hidden_answers">,
  language: string,
): string[] | undefined {
  const others = PAIRS.filter(([lang, nid, word]) => lang === language && nid === member.nid && word === member.target).map((row) => row[3]);
  return others.length > 0 ? [...(member.hidden_answers ?? []), ...others] : member.hidden_answers;
}
