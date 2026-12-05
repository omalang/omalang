/**
 * FRAGMENT-TYPING: the line of a step that asks for one part of it. The given text stays as it is; the blank is
 * a visible gap that a screen reader reads as the `blank` word. The field or the choice group names this line (and the
 * English cue) in its description, so the line, the cue and the answer control are read together.
 */

/** What a fragment step shows around its answer control, and the step's own words (copy: patternProductionCopy.ts). */
export interface FragmentPrompt {
  before: string;
  after: string;
  /** The visible instruction: it names the step's modality (type or choose). */
  instruction: string;
  /** The typed field's accessible name. */
  field: string;
  /** What a screen reader hears for the gap. */
  blank: string;
}

export function FragmentLine({ prompt, lang, id, className }: { prompt: FragmentPrompt; lang: string; id: string; className?: string }) {
  return (
    <p id={id} lang={lang} className={className} data-fragment-line="">
      {prompt.before}
      <span data-fragment-blank="" aria-hidden="true">
        {"_____"}
      </span>
      <span className="sr-only">{prompt.blank}</span>
      {prompt.after}
    </p>
  );
}
