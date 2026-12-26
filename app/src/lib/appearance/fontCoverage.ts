/**
 * Coverage, as data: one list of letters, digits and
 * punctuation per language. A bundled face may be offered for text in a
 * course language only if its files hold that language's whole list, and for
 * meanings only if they hold the list of every meaning language. The check
 * that proves it from the font files is fontCoverage.test.ts.
 *
 * The lists are the alphabets as schools teach them, with the letters of
 * loanwords that the course content uses, and the punctuation the language
 * writes with. A language's list is added here before a course in it ships.
 */

import { DEFAULT_FONTS, FONT_KINDS, type FontKind, type LookFamily } from "./ids.ts";
import { OMITTED_COURSE_FONTS, offeredCourseFonts } from "./courseFonts.mjs";

export { KNOWN_COVERAGE_GAPS, familyCovers, offeredCourseFonts, offeredCourseFontFamilies } from "./courseFonts.mjs";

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
  ru: CYRILLIC_SHARED + "ёЁыЫэЭъЪ" + "«»„“№\u0301",
  uk: CYRILLIC_SHARED + "ґҐєЄіІїЇ" + "«»„“№ʼ\u0301",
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

export type CourseFontSubstitutions = Readonly<Partial<Record<string,
  Readonly<Record<LookFamily, Readonly<Partial<Record<FontKind, FontKind>>>>>
>>>;

/** Give an omitted choice the first offered face in the look's regular pair, then its other choices. */
export const COURSE_FONT_SUBSTITUTIONS: CourseFontSubstitutions = Object.fromEntries(
  Object.keys(OMITTED_COURSE_FONTS).map((language) => {
    const offered = offeredCourseFonts(language);
    const looks = (Object.keys(DEFAULT_FONTS) as LookFamily[]).map((look) => {
      const { target, meaning } = DEFAULT_FONTS[look];
      const fallback = [target, meaning, ...FONT_KINDS].find((kind) => offered.includes(kind));
      if (!fallback) throw new Error("Every course language must offer a text font.");
      const substitutions = FONT_KINDS.filter((kind) => !offered.includes(kind)).map((kind) => [kind, fallback]);
      return [look, Object.fromEntries(substitutions)];
    });
    return [language, Object.fromEntries(looks)];
  })
);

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
