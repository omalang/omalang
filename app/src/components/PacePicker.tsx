"use client";

import { useId } from "react";
import controls from "@/components/LakelandControls.module.css";
import { useLakelandSteps } from "@/components/LakelandSessionViews";
import { useStoredStudyPace } from "@/hooks/useStudyPace";
import { choosePace } from "@/lib/reviewTiming";
import { autoAdvanceAvailable, PACE_LABELS, type StudyPace } from "@/lib/studyPace";

export { PACE_LABELS } from "@/lib/studyPace";

export const PACE_HELP = {
  default: "Right answers move on by themselves. Mistakes wait for Continue.",
  fast: "Everything moves on by itself. Mistakes stay up longer.",
  veryfast: "Everything moves on almost at once. Mistakes stay up a little longer.",
  slow: "Every answer waits for Continue.",
} satisfies Record<StudyPace, string>;

export const PACE_HOLD_NOTE = "Tap to hold a card. Enter or Space moves on.";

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
  const notesId = useId();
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
              aria-describedby={compact ? undefined : `${notesId}-${option}`}
              onClick={() => choosePace(option)}
              className={segmentClass(lakeland, selected)}
              style={lakeland ? { flexWrap: "wrap", gap: "4px", minWidth: "min-content", padding: "2px 4px" } : undefined}
            >
              {lakeland && selected ? <PaceCheck /> : null}
              {/* Lakeland: the button is as wide as its longest word, and 44 px at least (36 px and its padding). */}
              <span className={lakeland ? "block min-w-9 [overflow-wrap:break-word]" : "block min-w-0 max-w-full [overflow-wrap:anywhere]"}>
                {PACE_LABELS[option]}
              </span>
              {!lakeland && selected ? <span aria-hidden="true">✓</span> : null}
            </button>
          );
        })}
      </div>
      {compact ? null : (
        <>
          <ul className={[helpClassName, "m-0 grid list-none gap-1 p-0"].filter(Boolean).join(" ")} data-pace-notes="">
            {PACE_OPTIONS.map(option => (
              <li key={option} id={`${notesId}-${option}`}><b>{PACE_LABELS[option]}</b>: {PACE_HELP[option]}</li>
            ))}
          </ul>
          {pace === "slow" ? null : <p className={helpClassName}>{PACE_HOLD_NOTE}</p>}
        </>
      )}
    </div>
  );
}
