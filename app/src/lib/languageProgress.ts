export interface LanguageProgress {
  /** Known label count over the language's distinct words, from the course-state selector. */
  readonly known: number;
  readonly total?: number;
  readonly lessonsDone?: number;
}

/** Known-word cue. Ignores `total` and `lessonsDone`. */
export function languageProgressLabel(p: LanguageProgress): string {
  const count = p.known.toLocaleString("en-US");
  const unit = p.known === 1 ? "word" : "words";
  return `${count} ${unit} known`;
}
