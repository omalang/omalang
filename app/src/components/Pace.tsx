"use client";

import { createContext, useContext } from "react";
import type { StudyPace } from "@/lib/studyPace";

const StudyPaceContext = createContext<StudyPace | null>(null);

/** Tests and the dev probe pin a pace; the app reads the stored one. */
export const StudyPaceProvider = StudyPaceContext.Provider;

export function useStudyPaceOverride(): StudyPace | null { return useContext(StudyPaceContext); }

/**
 * How answers move on.
 * - Calm, everywhere by default: every answer rests until the learner
 *  continues. A matching typed answer is accepted as it is typed, in both
 *  paces, and then rests like any other.
 * - Quick review, opt-in inside review sessions: a correct answer moves on
 *  after a short beat. Wrong answers always wait.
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
  on,
  onChange,
  classNames,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  /** The next build's own look (its classes key on aria-checked). */
  classNames?: { button: string; track: string; thumb: string };
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-describedby="quick-review-hint"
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
      <span id="quick-review-hint" className="sr-only">
        Correct answers move on by themselves. Wrong answers always wait.
      </span>
    </button>
  );
}
