// @ts-check
// The one list of course languages (courseLanguages.json). The app, the Node release tools and the pack endpoint read it here.
// A row says what the code can build and play. Which courses a release has is the admission's decision, never this file's.
import table from "./courseLanguages.json" with { type: "json" };

/** `grammarRowWithoutPage`: Home, the checkpoint card and its notice offer Grammar while `grammarPage` is false. */
/** @typedef {{ language: string, name: string, pack: number, patternsTo: number, grammarPage: boolean, grammarRowWithoutPage: boolean }} CourseRow */

/** @type {readonly CourseRow[]} */
export const COURSES = table.courses;

/** @param {unknown} language @returns {CourseRow | null} */
export function courseRow(language) {
  return COURSES.find((row) => row.language === language) ?? null;
}

/**
 * An admission such as "fi,sv": at least one course of the list, each once, in the list's order. Anything else is null.
 * @param {unknown} csv @returns {string[] | null}
 */
export function courseList(csv) {
  if (typeof csv !== "string") return null;
  const asked = csv.split(",");
  const languages = COURSES.map((row) => row.language).filter((language) => asked.includes(language));
  return languages.length > 0 && languages.join(",") === csv ? languages : null;
}

/** The lessons of a course that may have a Pattern: the first 20 of 30, or up to the row's `patternsTo` of 100. A phrase has its own rule.
 * @param {string} language @param {number} position @param {number} count */
export function patternLesson(language, position, count) {
  return position <= Math.min(count === 100 ? 100 : 20, courseRow(language)?.patternsTo ?? 0);
}
