import type { ReactNode } from "react";
import type { LearnerMode, LearningModeRecord, SelfDirectedControl } from "@/lib/learningChoices";

/**
 * the Guided or Self-directed choice, at first run and
 * in Settings, and Self-directed's three controls. Plain words; every string
 * is listed for Copy (COPY-STEP1-STRINGS) and may change there.
 */
// TODO(copy): "How do you want to learn?"
// TODO(copy): "Guided"
// TODO(copy): "Follow the course: words and grammar in a recommended order."
// TODO(copy): "Self-directed"
// TODO(copy): "Choose what you learn and how you practise."
// TODO(copy): "You can change this later in Settings."
// TODO(copy): "Learning mode"
// TODO(copy): "Grammar Patterns in lessons" (the existing Settings label, kept)
// TODO(copy): "Off: Patterns are played in Grammar instead."
// TODO(copy): "Sentence practice on Home"
// TODO(copy): "Off: Home offers cards only."
// TODO(copy): "Mixed review"
// TODO(copy): "Review cards, sentences and grammar together, once mixed review is available."
export const MODE_COPY = {
  question: "How do you want to learn?",
  guided: "Guided",
  guidedDetail: "Follow the course: words and grammar in a recommended order.",
  selfDirected: "Self-directed",
  selfDirectedDetail: "Choose what you learn and how you practise.",
  changeLater: "You can change this later in Settings.",
  settingsTitle: "Learning mode",
} as const;

export const SELF_DIRECTED_ROWS: readonly { readonly control: SelfDirectedControl; readonly label: string; readonly detail: string }[] = [
  { control: "patternsInLessons", label: "Grammar Patterns in lessons", detail: "Off: Patterns are played in Grammar instead." },
  { control: "sentencePractice", label: "Sentence practice on Home", detail: "Off: Home offers cards only." },
  { control: "mixedReview", label: "Mixed review", detail: "Review cards, sentences and grammar together, once mixed review is available." },
];

const MODES: readonly LearnerMode[] = ["guided", "self_directed"];

/** The two choices; `mode` null (Settings, not chosen yet) presses neither. */
export function LearningModeFork({ mode, onMode, groupClass, optionClass }: {
  mode: LearnerMode | null;
  onMode: (mode: LearnerMode) => void;
  groupClass?: string;
  optionClass?: string;
}) {
  return (
    <div className={groupClass} role="group" aria-label={MODE_COPY.question} data-learning-mode={mode ?? "none"}>
      {MODES.map((value) => (
        <button key={value} type="button" className={optionClass} aria-pressed={mode === value} onClick={() => onMode(value)}>
          <b>{value === "guided" ? MODE_COPY.guided : MODE_COPY.selfDirected}</b>
          <small>{value === "guided" ? MODE_COPY.guidedDetail : MODE_COPY.selfDirectedDetail}</small>
        </button>
      ))}
    </div>
  );
}

/**
 * Settings: the fork, and in Self-directed the three controls. Each look draws
 * its own rows and switches (`row`), so both looks keep their existing parts.
 */
export function LearningModeSettings({ record, onMode, onControl, controls = SELF_DIRECTED_ROWS, row }: {
  record: LearningModeRecord | null;
  onMode: (mode: LearnerMode) => void;
  onControl: (control: SelfDirectedControl, value: boolean) => void;
  controls?: readonly (typeof SELF_DIRECTED_ROWS)[number][];
  row: (props: { control: SelfDirectedControl; label: string; detail: string; checked: boolean; onChange: (value: boolean) => void }) => ReactNode;
}) {
  return (
    <div data-learning-mode-settings="">
      <LearningModeFork mode={record?.mode ?? null} onMode={onMode} />
      {record?.mode === "self_directed" && (
        <div data-self-directed-controls="">
          {controls.map(({ control, label, detail }) => (
            <div key={control} data-self-directed-control={control}>
              {row({ control, label, detail, checked: record[control], onChange: (value) => onControl(control, value) })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
