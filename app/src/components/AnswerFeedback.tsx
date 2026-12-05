"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useAnswerPause } from "../hooks/useAnswerPause";
import { MARK_EASE_MS, MARK_EASE_VAR } from "../lib/markBeat";
import type { AnswerModality } from "../lib/inputModality";
import {
  affirmationForIndex,
  type SessionFeedbackOutcome,
} from "../lib/sessionFeedback";
import { correctionAnnouncement } from "../lib/studyPace";

export function AnswerFeedback({
  outcome,
  correctResponse,
  submittedResponse,
  onAdvance,
  correctText = "",
  modality = "pointer",
  paceAutoAdvance = true,
  quickAutoAdvance,
  blocked,
  affirmationIndex = 0,
  restored = false,
  settleMs,
  typing = false,
}: {
  outcome: SessionFeedbackOutcome;
  correctResponse?: ReactNode;
  submittedResponse?: ReactNode;
  onAdvance: () => void;
  correctText?: string;
  modality?: AnswerModality;
  paceAutoAdvance?: boolean;
  quickAutoAdvance?: boolean;
  blocked?: boolean;
  affirmationIndex?: number;
  restored?: boolean;
  settleMs?: number;
  typing?: boolean;
}) {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const animate = !restored && !reduced;
  const markStyle = {
    [MARK_EASE_VAR]: MARK_EASE_MS + "ms",
    animation: animate ? "answer-mark-in var(--lk-mark-ease) ease-out both" : "none",
  } as CSSProperties;
  const correct = (correctText ?? "").trim();
  const announcement =
    outcome === "correct"
      ? affirmationForIndex(affirmationIndex)
      : correctionAnnouncement(correct);
  const pause = useAnswerPause({
    outcome,
    restored,
    correctText: outcome === "wrong" ? correct : "",
    announcement,
    modality,
    onAdvance,
    paceAutoAdvance,
    quickAutoAdvance,
    blocked,
    settleMs: restored || reduced || paceAutoAdvance === false ? 0 : settleMs ?? MARK_EASE_MS,
    typing,
  });
  const right = outcome === "correct";
  return (
    <section
      {...pause.attrs}
      style={markStyle}
      className={`${animate ? "answer-mark-in " : ""}flex w-full flex-col gap-3 overflow-hidden rounded-2xl border px-4 py-3 ${
        right
          ? "answer-feedback-celebrate border-(--color-moss)/45 bg-(--color-grade-good-bg)"
          : "border-(--color-grade-again)/25 bg-(--color-grade-again-bg)"
      }`}
    >
      <style>{`
        @keyframes answer-mark-in {
          from { opacity: 0; transform: translateY(4px); }
          to { opacity: 1; transform: none; }
        }
        @media (prefers-reduced-motion: reduce) {
          .answer-mark-in { animation: none !important; }
        }
      `}</style>
      <div
        className={`flex items-center gap-2 text-sm font-extrabold ${
          right
            ? "text-(--color-moss)"
            : "text-(--color-grade-again)"
        }`}
      >
        <span
          aria-hidden="true"
          className={`flex h-7 w-7 items-center justify-center rounded-full border text-base leading-none ${
            right
              ? "border-(--color-moss) bg-(--color-moss) text-(--color-on-accent) shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-moss)_14%,transparent)]"
              : "border-current"
          }`}
        >
          {right ? "✓" : "×"}
        </span>
        <span className={right ? "text-base tracking-tight" : undefined}>
          {right ? affirmationForIndex(affirmationIndex) : "Not quite"}
        </span>
      </div>
      {restored && (
        <p className="text-sm text-(--color-text-dim)">
          Answer restored.
        </p>
      )}
      {!right && submittedResponse !== undefined && (
        <div className="rounded-xl bg-(--color-surface-elevated) px-3 py-2.5">
          <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-(--color-text-faint)">
            Your answer
          </p>
          <div className="mt-1 whitespace-pre-wrap break-words font-semibold text-(--color-text)">
            {submittedResponse}
          </div>
        </div>
      )}
      {!right && (
        <div className="rounded-xl bg-(--color-surface-elevated) px-3 py-2.5">
          <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-(--color-text-faint)">
            Correct response
          </p>
          <div className="mt-1 font-extrabold text-(--color-text)">
            {correctResponse}
          </div>
        </div>
      )}
      {pause.renderContinue && (
        <button
          ref={pause.continueRef}
          type="button"
          onClick={pause.resolve}
          className="chunky-card min-h-[44px] rounded-xl px-4 py-2 text-sm font-extrabold text-(--color-text) transition-colors hover:bg-(--color-surface-raised)"
          {...(pause.showContinue
            ? {}
            : {
                "aria-hidden": "true" as const,
                inert: true,
                tabIndex: -1,
                style: { visibility: "hidden" as const },
              })}
        >
          Continue
        </button>
      )}
    </section>
  );
}
