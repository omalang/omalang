/**
 * Titles in the grammar content quote their Finnish with straight quotes
 * ("Talking about yourself: 'minä' and 'olen'"). Under the next build they
 * display with curly ones, by the rule the lake card uses (startLessonCopy in
 * lakeMomentScreen.ts): an opening quote after the start, a space, "(" or
 * "“" is ‘, every other one is ’. Presentation only: the content keeps its
 * straight quotes.
 */
export function curlyQuotes(text: string): string {
  if (!text.includes("'")) return text;
  return text.replace(/(^|[\s(“])'/g, "$1‘").replace(/'/g, "’");
}
