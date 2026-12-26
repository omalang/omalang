/** The praise on a finished lesson's end page, in the language being learned. */
const PRAISE: ReadonlyMap<string, string> = new Map([
  ["fi", "Hienoa!"],
  ["sv", "Snyggt!"],
]);

/** Null for a language without a word yet: the page then shows no praise line. */
export function sessionPraise(lang: string): string | null {
  return PRAISE.get(lang) ?? null;
}
