/**
 * FRAGMENT-TYPING: the learner-facing words of the fragment step.
 *
 * TODO(copy): every string here is PROPOSED and not approved. Tests name these constants and never pin their text;
 * the exact strings are pinned only after copy approval (B7).
 */
export const FRAGMENT_COPY = {
  /** TODO(copy): the visible instruction of a typed fragment step (replaces "Type the word" there only). */
  typeInstruction: "Type the missing part",
  /** TODO(copy): the visible instruction of a choice fragment step. */
  chooseInstruction: "Choose the missing part",
  /** TODO(copy): the typed field's accessible name. */
  field: "Missing part",
  /** TODO(copy): what a screen reader hears for the gap in the line. */
  blank: "blank",
  /** TODO(copy): the step meter's label for a choice step (the typed step keeps "Type it"). */
  chooseStepLabel: "Choose it",
} as const;
