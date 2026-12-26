import { getEventLanguage } from "@/lib/events";
import { LANGUAGE_NAMES } from "@/lib/productConfig";
import type { FragmentPrompt } from "./FragmentLine";

/**
 * The learner-facing words of the fragment step.
 */
export const FRAGMENT_COPY = {
  /** Every typed step's instruction; typedStepCopy adds the language. */
  typeInstruction: "Type it",
  typeRetry: "Type it again",
  /** The visible instruction of a choice fragment step. */
  chooseInstruction: "Choose the missing part",
  /** The typed field's accessible name. */
  field: "Missing part",
  /** What a screen reader hears for the gap in the line. */
  blank: "blank",
  /** The step meter's label for a choice step (the typed step keeps "Type it"). */
  chooseStepLabel: "Choose it",
} as const;

/**
 * Every typed step says the same: "Type it in Finnish", and "Type it again" for the retry. The language is the one
 * the typed step itself reads (TypedExercise). A line with a blank keeps its field's own name.
 */
export function typedStepCopy(prompt?: Pick<FragmentPrompt, "instruction" | "field">, _standaloneFragment = false) {
  const lang = getEventLanguage();
  const instruction = lang in LANGUAGE_NAMES
    ? `${FRAGMENT_COPY.typeInstruction} in ${LANGUAGE_NAMES[lang as keyof typeof LANGUAGE_NAMES]}`
    : FRAGMENT_COPY.typeInstruction;
  return { instruction, field: prompt?.field ?? instruction, retryLabel: FRAGMENT_COPY.typeRetry };
}
