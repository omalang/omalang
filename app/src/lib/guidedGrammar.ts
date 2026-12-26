import { courseRow } from "./courseLanguages.mjs";
import { keepsGrammarSeparate } from "./grammarSeparate";
import { grammarInLessons } from "./lakePromises";
import { getStoredLearningMode } from "./learningChoices";

/**
 * Guided: grammar is taught inside the lessons, so Home and the lake moment offer no way into Grammar of their own.
 * Self-directed, grammar kept apart and a language without grammar in lessons see Grammar as before.
 */
export function guidedGrammar(lang: string): boolean {
  return grammarInLessons(lang) && getStoredLearningMode(lang)?.mode !== "self_directed" && !keepsGrammarSeparate(lang);
}

/** A course without a Grammar page offers the row only where its table says so and grammar is kept apart. */
function patternsOnlyInGrammar(lang: string): boolean {
  const row = courseRow(lang);
  return row?.grammarPage === false && row.grammarRowWithoutPage === true &&
    grammarInLessons(lang) && keepsGrammarSeparate(lang);
}

/**
 * The one condition for Home's Grammar row, the checkpoint card and its notice:
 * a course without a Grammar page follows its table setting; every other course
 * hides the row until a topic is published.
 */
export function offersGrammar(lang: string, topics: number | null): boolean {
  return courseRow(lang)?.grammarPage === false ? patternsOnlyInGrammar(lang) : topics !== 0;
}
