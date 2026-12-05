/**
 * Coverage, as data (plan 11 2.7): one list of letters, digits and
 * punctuation per language. A bundled face may be offered for text in a
 * course language only if its files hold that language's whole list, and for
 * meanings only if they hold the list of every meaning language. The check
 * that proves it from the font files is fontCoverage.test.ts.
 *
 * The lists are the alphabets as schools teach them, with the letters of
 * loanwords that the course content uses, and the punctuation the language
 * writes with. A language's list is added here before a course in it ships.
 */

const LATIN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const CYRILLIC_SHARED = "абвгдежзийклмнопрстуфхцчшщьюяАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЬЮЯ";

/** Written by every language here: digits, spacing and the common marks. */
export const COMMON_CHARACTERS = "0123456789 .,;:!?'\"()[]-–—…/&%+=@#*°€‘’“”";

const both = (lower: string) => lower + lower.toUpperCase();

export const LANGUAGE_CHARACTERS = {
  en: LATIN,
  fi: LATIN + both("åäöšž") + "”»",
  sv: LATIN + both("åäöé") + "”»",
  de: LATIN + both("äöü") + "ß„“‚‘»«",
  es: LATIN + both("áéíóúüñ") + "¿¡«»",
  fr: LATIN + both("àâæçéèêëîïôœùûüÿ") + "«»",
  it: LATIN + both("àèéìíîòóùú") + "«»",
  ru: CYRILLIC_SHARED + "ёЁыЫэЭъЪ" + "«»„“№",
  uk: CYRILLIC_SHARED + "ґҐєЄіІїЇ" + "«»„“№ʼ",
} as const satisfies Record<string, string>;

export type CoverageLanguage = keyof typeof LANGUAGE_CHARACTERS;

/** The script a language is written in: the unit a bundled default pair is kept for. */
export const LANGUAGE_SCRIPT: Readonly<Record<CoverageLanguage, "latin" | "cyrillic">> = {
  en: "latin",
  fi: "latin",
  sv: "latin",
  de: "latin",
  es: "latin",
  fr: "latin",
  it: "latin",
  ru: "cyrillic",
  uk: "cyrillic",
};

/**
 * Letters a bundled family lacks, by language. The check proves this list is
 * exact: no gap that is not here, and none here that is not real. A language
 * with a gap in a family may not ship as a course while that family is
 * offered for its text.
 *
 * Manrope has no U+02BC, the apostrophe of Ukrainian spelling. Ukrainian is
 * not a course yet. Before it is one: write the apostrophe as U+2019 in the
 * course content (Manrope has it), or do not offer the sans face for
 * Ukrainian text.
 */
export const KNOWN_COVERAGE_GAPS: Readonly<Record<string, Partial<Record<CoverageLanguage, string>>>> = {
  manrope: { uk: "ʼ" },
};

/** Whether a bundled family may be offered for text in a language. */
export function familyCovers(family: string, language: CoverageLanguage): boolean {
  return !KNOWN_COVERAGE_GAPS[family]?.[language];
}

/** Every code point a language's text needs: its own list and the common marks. */
export function requiredCodePoints(language: CoverageLanguage): number[] {
  const all = new Set<number>();
  for (const char of COMMON_CHARACTERS + LANGUAGE_CHARACTERS[language]) all.add(char.codePointAt(0)!);
  return [...all].sort((a, b) => a - b);
}

/** The code points of `language` that `covered` lacks; empty when the face holds the whole list. */
export function missingCodePoints(language: CoverageLanguage, covered: ReadonlySet<number>): number[] {
  return requiredCodePoints(language).filter((codePoint) => !covered.has(codePoint));
}
