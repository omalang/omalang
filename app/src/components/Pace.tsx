"use client";

import { createContext, useContext, useId, useSyncExternalStore, type Ref } from "react";
import { effectiveStudyPace, getStoredStudyPace, SERVER_STUDY_PACE, subscribeStudyPace, type StudyPace } from "@/lib/studyPace";

const StudyPaceContext = createContext<StudyPace | null>(null);

/** Tests and the dev probe pin a pace; the app reads the stored one. */
export const StudyPaceProvider = StudyPaceContext.Provider;

export function useStudyPaceOverride(): StudyPace | null { return useContext(StudyPaceContext); }

/**
 * How answers move on.
 * - Calm, everywhere by default: every answer rests until the learner
 *   continues. A matching typed answer is accepted as it is typed, in both
 *   paces, and then rests like any other.
 * - Quick review, opt-in inside review sessions: a correct answer moves on
 *   after a short beat. Wrong answers always wait.
 */
export interface Pace {
  readonly quick: boolean;
}

const PaceContext = createContext<Pace>({ quick: false });

export const PaceProvider = PaceContext.Provider;

export function usePace(): Pace {
  return useContext(PaceContext);
}

/** The review session's Quick review switch: visible while practising, so it is as easy to turn off as on. */
export function QuickReviewSwitch({
  buttonRef,
  on,
  onChange,
  hint,
  classNames,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  hint?: string;
  on: boolean;
  onChange: (on: boolean) => void;
  /** The next build's own look (its classes key on aria-checked). */
  classNames?: { button: string; track: string; thumb: string };
}) {
  const hintId = useId();
  const pinned = useStudyPaceOverride();
  const stored = useSyncExternalStore(subscribeStudyPace, getStoredStudyPace, () => SERVER_STUDY_PACE);
  const pace = effectiveStudyPace(pinned ?? stored);
  const shownHint = hint ?? (pace === "fast" || pace === "veryfast"
    ? "Correct answers move on by themselves."
    : "Correct answers move on by themselves. Wrong answers always wait.");
  return (
    <button
      type="button"
      ref={buttonRef}
      role="switch"
      aria-checked={on}
      aria-describedby={hintId}
      onClick={() => onChange(!on)}
      className={classNames?.button ?? "inline-flex min-h-[40px] items-center gap-2 self-end rounded-full px-3 text-xs font-bold text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised)"}
    >
      <span
        aria-hidden="true"
        className={classNames?.track ?? `relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border transition-colors ${
          on
            ? "border-(--color-moss) bg-(--color-moss)"
            : "border-(--color-border-hairline) bg-(--color-surface-elevated)"
        }`}
      >
        <span
          className={classNames?.thumb ?? `absolute h-3 w-3 rounded-full transition-[left,background-color] duration-150 ${
            on ? "left-[14px] bg-(--color-on-accent)" : "left-[3px] bg-(--color-text-dim)"
          }`}
        />
      </span>
      Quick review
      <span id={hintId} className="sr-only">{shownHint}</span>
    </button>
  );
}
