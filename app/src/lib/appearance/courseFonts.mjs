// @ts-check
// Both the app and Node's release scripts use these rules. Keep this ESM module
// free of runtime TypeScript imports so neither needs a special loader.
/** @typedef {import("./fontCoverage").CoverageLanguage} CoverageLanguage */

export const FONT_KINDS = /** @type {const} */ (["serif", "sans", "mono"]);
/** @typedef {typeof FONT_KINDS[number]} FontKind */

/**
 * Letters a bundled family lacks, by language. The check proves this list is
 * exact: no gap that is not here, and none here that is not real. A language
 * with a gap in a family may not ship as a course while that family is
 * offered for its text.
 *
 * Manrope lacks U+02BC, the apostrophe of Ukrainian spelling, and U+0301,
 * the stress mark that Russian and Ukrainian words can carry.
 * @type {Readonly<Record<string, Partial<Record<CoverageLanguage, string>>>>}
 */
export const KNOWN_COVERAGE_GAPS = {
  manrope: { ru: "\u0301", uk: "ʼ\u0301" },
};

/** Whether a bundled family covers the required characters of a language.
 * @param {string} family
 * @param {CoverageLanguage} language
 */
export function familyCovers(family, language) {
  return !KNOWN_COVERAGE_GAPS[family]?.[language];
}

/** @type {Readonly<Record<FontKind, string>>} */
const FAMILIES = {
  serif: "source-serif-4",
  sans: "manrope",
  mono: "jetbrains-mono",
};

/** Deliberate restrictions on course text. Newly recorded gaps still require an admission decision.
 * @type {Readonly<Partial<Record<string, readonly FontKind[]>>>}
 */
export const OMITTED_COURSE_FONTS = {
  ru: ["sans"],
  uk: ["sans"],
};

/**
 * @param {string} [language]
 * @returns {readonly FontKind[]}
 */
export function offeredCourseFonts(language) {
  if (!language || !Object.prototype.hasOwnProperty.call(OMITTED_COURSE_FONTS, language)) return FONT_KINDS;
  return FONT_KINDS.filter((kind) => !OMITTED_COURSE_FONTS[language]?.includes(kind));
}

/**
 * @param {CoverageLanguage} language
 * @returns {readonly string[]}
 */
export function offeredCourseFontFamilies(language) {
  return offeredCourseFonts(language).map((kind) => FAMILIES[kind]);
}
