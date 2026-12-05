import steps from "./LakelandSteps.module.css";

/** Original lesson card roles, supplied by the existing fenced Steps sheet. */
export const lessonCardStyles = {
  anchor: steps.lessonCardAnchor,
  half: steps.lessonCardHalf,
  answerMain: steps.lessonCardAnswerMain,
  answerMore: steps.lessonCardAnswerMore,
  wordSlot: steps.lessonCardWordSlot,
  word: steps.lessonCardWord,
  wordWrap: steps.lessonCardWordWrap,
  wordBreak: steps.lessonCardWordBreak,
  unit: steps.lessonCardUnit,
  prefix: steps.lessonCardPrefix,
  measureBox: steps.lessonCardMeasureBox,
  measure: steps.lessonCardMeasure,
  meaningLine: steps.lessonCardMeaningLine,
  meaningText: steps.lessonCardMeaningText,
  senseUnit: steps.lessonCardSenseUnit,
  sense: steps.lessonCardSense,
  concealed: steps.lessonCardConcealed,
  register: steps.lessonCardRegister,
  rest: steps.lessonCardRest,
  forms: steps.lessonCardForms,
  form: steps.lessonCardForm,
  formLabel: steps.lessonCardFormLabel,
  formValue: steps.lessonCardFormValue,
  usedAs: steps.lessonCardUsedAs,
  usedAsLabel: steps.lessonCardUsedAsLabel,
  frame: steps.lessonCardFrame,
  frameText: steps.lessonCardFrameText,
  frameExample: steps.lessonCardFrameExample,
  frameEn: steps.lessonCardFrameEn,
  example: steps.lessonCardExample,
  actions: steps.lessonCardActions,
  primary: steps.lessonCardPrimary,
  arrive: steps.lessonCardArrive,
  appear: steps.lessonCardAppear,
} as const;

/**
 * Read retained roles directly: CSS-module proxies need not expose enumerable
 * keys. The intersection preserves both the shell's type and the card roles.
 */
export function combineLessonStyles<T extends Record<string, string>>(
  shellStyles: T,
): T & typeof lessonCardStyles {
  return new Proxy(lessonCardStyles, {
    get(target, property, receiver) {
      return Object.prototype.hasOwnProperty.call(target, property)
        ? Reflect.get(target, property, receiver)
        : Reflect.get(shellStyles, property);
    },
  }) as T & typeof lessonCardStyles;
}
