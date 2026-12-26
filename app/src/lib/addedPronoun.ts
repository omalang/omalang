import table from "./addedPronoun.v1.json";

const PERSON_OF = new Map(Object.entries(table.verbs).flatMap(([pronoun, verbs]) => verbs.map((verb) => [verb, pronoun] as const)));
/** The English word that shows the same person: a second check beside the verb list. */
const ENGLISH: Readonly<Record<string, RegExp>> = { "minä": /\bI\b/u, "sinä": /\byou\b/iu, "me": /\bwe\b/iu, "te": /\byou\b/iu };
/** A subject pronoun of the clause, also with an ending such as -kin or -kään ("minäkin"). */
const HAS_SUBJECT = /^(?:minä|sinä|hän|me|te|he)(?:kin|kään|kaan|hän|han|pä|pa|kö|ko|s)*$/u;
const QUESTION = /k[oö]$/u;

/**
 * The accepted answers of a Finnish grammar card's typed step, each once more with the subject pronoun the learner may
 * add.
 */
export function addedPronounAnswers(
  line: { before: string; after: string; back: string },
  accepted: readonly string[],
  language: string | null | undefined,
): string[] {
  if (language !== table.language) return [];
  const known = new Set(accepted.map((answer) => answer.toLocaleLowerCase("fi")));
  const added: string[] = [];
  for (const answer of accepted) {
    const text = line.before + answer + line.after;
    const start = line.before.length;
    const end = start + answer.length;
    for (const clause of text.matchAll(/[^,.;:!?…–—]+/gu)) {
      const words = [...clause[0].matchAll(/[\p{L}\p{M}]+/gu)].map((match) => ({
        text: match[0], low: match[0].toLocaleLowerCase("fi"), at: clause.index + match.index,
      }));
      if (words.some((word) => HAS_SUBJECT.test(word.low))) continue;
      for (const word of words) {
        const question = QUESTION.test(word.low) && PERSON_OF.has(word.low.slice(0, -2));
        const pronoun = PERSON_OF.get(question ? word.low.slice(0, -2) : word.low);
        // Its place: before the verb, or after a question verb. Only a place inside the blank or at its edge counts.
        let at = question ? word.at + word.text.length : word.at;
        if (at < start && text.slice(at, start).trim() === "") at = start;
        if (at > end && text.slice(end, at).trim() === "") at = end;
        if (!pronoun || !ENGLISH[pronoun].test(line.back) || at < start || at > end) continue;
        const left = answer.slice(0, at - start).trimEnd();
        const right = answer.slice(at - start).trimStart();
        const capital = left === "" && right !== "" && right[0] !== right[0].toLocaleLowerCase("fi");
        const variant = [left, capital ? pronoun[0].toLocaleUpperCase("fi") + pronoun.slice(1) : pronoun,
          capital ? right[0].toLocaleLowerCase("fi") + right.slice(1) : right].filter(Boolean).join(" ").replace(/ (?=[,.;:!?])/gu, "");
        const key = variant.toLocaleLowerCase("fi");
        if (!known.has(key)) { known.add(key); added.push(variant); }
      }
    }
  }
  return added;
}
