"use client";

import controls from "@/components/LakelandControls.module.css";
import { useLakelandSteps } from "@/components/LakelandSessionViews";
import { useStoredStudyPace } from "@/hooks/useStudyPace";
import { autoAdvanceAvailable, setStoredStudyPace, type StudyPace } from "@/lib/studyPace";

export const PACE_LABELS = {
  default: "Default",
  fast: "Fast",
  veryfast: "Very fast",
  slow: "Manual",
} satisfies Record<StudyPace, string>;

const MOVES_ON = "Answers move on by themselves. Mistakes stay up longer.";

export const PACE_HELP = {
  default: "Right answers move on by themselves. Mistakes wait for Continue.",
  fast: MOVES_ON,
  veryfast: MOVES_ON,
  slow: "Every answer waits for Continue.",
} satisfies Record<StudyPace, string>;

export const PACE_HOLD_NOTE = "Tap to hold an answer. Enter or Space moves on.";

export const PACE_QUICK_NOTE = "Quick review overrides Pace in reviews.";

const PACE_OPTIONS: readonly StudyPace[] = ["default", "fast", "veryfast", "slow"];

const SEGMENT_WRAP = "min-h-[44px] whitespace-normal";

function segmentClass(lakeland: boolean, selected: boolean): string {
  if (lakeland) return `${controls.segment} ${SEGMENT_WRAP}`;
  return [
    SEGMENT_WRAP,
    "rounded-lg border px-2 py-2 text-sm font-semibold",
    selected
      ? "border-(--color-moss) bg-(--color-surface-elevated) text-(--color-text)"
      : "border-(--color-border-hairline) text-(--color-text-dim)",
  ].join(" ");
}

function PaceCheck() {
  return (
    <svg className={controls.check} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.5 8.2 6.4 11.1 12.5 4.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PacePicker({
  compact = false,
  helpClassName,
  className,
  look,
}: {
  compact?: boolean;
  helpClassName?: string;
  className?: string;
  look?: "lakeland" | "off";
}) {
  const steps = useLakelandSteps();
  const pace = useStoredStudyPace();
  if (!autoAdvanceAvailable()) return null;

  const resolvedLook = look ?? (steps.views ? "lakeland" : "off");
  const lakeland = resolvedLook === "lakeland";

  return (
    <div className={className}>
      <div
        role="radiogroup"
        aria-label="Pace"
        className={lakeland ? controls.segmented : "grid grid-cols-4 gap-2"}
        style={lakeland ? { flexWrap: "nowrap" } : undefined}
      >
        {PACE_OPTIONS.map((option) => {
          const selected = pace === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              data-pace-option={option}
              onClick={() => setStoredStudyPace(option)}
              className={segmentClass(lakeland, selected)}
              style={lakeland ? { flexWrap: "wrap", gap: "4px", padding: "2px 4px" } : undefined}
            >
              {lakeland && selected ? <PaceCheck /> : null}
              <span className="block min-w-0 max-w-full [overflow-wrap:anywhere]">
                {PACE_LABELS[option]}
              </span>
              {!lakeland && selected ? <span aria-hidden="true">✓</span> : null}
            </button>
          );
        })}
      </div>
      {compact ? null : (
        <>
          <p className={helpClassName}>{PACE_HELP[pace]}</p>
          {pace === "slow" ? null : <p className={helpClassName}>{PACE_HOLD_NOTE}</p>}
          <p className={helpClassName}>{PACE_QUICK_NOTE}</p>
        </>
      )}
    </div>
  );
}
