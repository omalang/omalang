import { CARD_STYLES, cardStyleOf, exerciseTypesForCardStyle, type CardStyle } from "@/lib/cardStyle";
import type { ExerciseTypeSelection } from "@/lib/exerciseTypes";

/**
 * Choose the default card style in Settings. It updates the same selection as the individual
 * exercise-type controls.
 */
// TODO(copy): "Card style"
// TODO(copy): "Questions"
// TODO(copy): "Choose or type the answer."
// TODO(copy): "Reveal and rate"
// TODO(copy): "See the answer, then rate how well you knew it."
// TODO(copy): "Custom: your own mix of the exercise types below."
export const CARD_STYLE_COPY = {
  title: "Card style",
  questions: "Questions",
  questionsDetail: "Choose or type the answer.",
  reveal: "Reveal and rate",
  revealDetail: "See the answer, then rate how well you knew it.",
  custom: "Custom: your own mix of the exercise types below.",
} as const;

const LABEL: Readonly<Record<CardStyle, readonly [string, string]>> = {
  questions: [CARD_STYLE_COPY.questions, CARD_STYLE_COPY.questionsDetail],
  reveal: [CARD_STYLE_COPY.reveal, CARD_STYLE_COPY.revealDetail],
};

export function CardStyleChoice({ value, typingAvailable, onChange, groupClass, optionClass, noteClass }: {
  value: ExerciseTypeSelection;
  typingAvailable: boolean;
  onChange: (next: ExerciseTypeSelection) => void;
  groupClass?: string;
  optionClass?: string;
  noteClass?: string;
}) {
  const current = cardStyleOf(value, typingAvailable);
  return (
    <>
      <div className={groupClass} role="group" aria-label={CARD_STYLE_COPY.title} data-card-style={current}>
        {CARD_STYLES.map((style) => (
          <button key={style} type="button" className={optionClass} aria-pressed={current === style} onClick={() => onChange(exerciseTypesForCardStyle(style, typingAvailable))}>
            <b>{LABEL[style][0]}</b>
            <small>{LABEL[style][1]}</small>
          </button>
        ))}
      </div>
      {current === "custom" && <p className={noteClass}>{CARD_STYLE_COPY.custom}</p>}
    </>
  );
}
