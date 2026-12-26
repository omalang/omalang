import { alreadyKnewPart } from "./lakeTrail";

export interface LanguageProgress {
  /** Known label count over the language's distinct words, from the course-state selector. */
  readonly known: number;
  readonly learning?: number;
  /** Words the learner marked: shown beside the others, never added to known. */
  readonly alreadyKnew?: number;
  readonly total?: number;
  readonly lessonsDone?: number;
}

/** Known-word cue: known (else learning) words, then the marked ones. "0 words known" only when all are zero. Ignores `total` and `lessonsDone`. */
export function languageProgressLabel(p: LanguageProgress): string {
  const count = p.known.toLocaleString("en-US");
  const unit = p.known === 1 ? "word" : "words";
  const learning = p.learning ?? 0;
  const marked = alreadyKnewPart(p.alreadyKnew ?? 0);
  const lead = p.known === 0 && learning > 0 ? [`${learning.toLocaleString("en-US")} learning`]
    : p.known === 0 && marked.length > 0 ? []
    : [`${count} ${unit} known`];
  return [...lead, ...marked].join(" · ");
}
