import type { ClozeAnswerMode } from "@/lib/studyPreferences";
import { useNextBuild } from "@/hooks/useNextBuild";
import controls from "./LakelandControls.module.css";

const SENTENCE_PRACTICE_OPTIONS: readonly {
  value: ClozeAnswerMode;
  label: string;
}[] = [
  { value: "typed", label: "Typing" },
  { value: "multiple_choice", label: "Multiple choice" },
];

export function SentencePracticeModePicker({
  value,
  onChange,
}: {
  value: ClozeAnswerMode;
  onChange: (next: ClozeAnswerMode) => void;
}) {
  const nextBuild = useNextBuild();
  // The Lakeland look (next build): a segmented control, the chosen mode in
  // the primary's fill with its check (always drawn, unseen until chosen).
  if (nextBuild) {
    return (
      <div role="radiogroup" aria-label="Sentence practice answers" className={controls.segmented}>
        {SENTENCE_PRACTICE_OPTIONS.map((option) => {
          const selected = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(option.value)}
              className={`${controls.segment} ${controls.segmentWide}`}
            >
              <span data-label={option.label}>{option.label}</span>
              <svg aria-hidden="true" viewBox="0 0 16 16" className={controls.check}>
                <path d="m3 8 3 3 7-7" />
              </svg>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="Sentence practice answers"
      className="grid grid-cols-2 gap-2"
    >
      {SENTENCE_PRACTICE_OPTIONS.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-extrabold transition-colors ${
              selected
                ? "border-(--color-accent-pop)/50 bg-(--color-accent-pop)/12 text-(--color-accent-pop)"
                : "border-(--color-border-hairline) bg-(--color-surface-raised) text-(--color-text-dim)"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
