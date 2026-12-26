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
import { acceptedNoteAnnouncement, type AcceptedAnswerNote } from "../lib/typedAnswerNotes";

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
  note,
  noteLang,
  spellingShown = false,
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
  /** Accepted but not written as we teach it: the note and any correct response show, and wait for Continue in Default/Manual. */
  note?: AcceptedAnswerNote;
  noteLang?: string;
  /** The caller shows a spelling note itself (ClozeCard): time it like a wrong answer in Fast/Very fast. */
  spellingShown?: boolean;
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
  const accepted = outcome === "correct" ? note : undefined;
  const spelling = accepted !== undefined || (outcome === "correct" && spellingShown);
  const timedText = accepted?.form ?? correct;
  const announcement =
    outcome === "correct"
      ? accepted ? acceptedNoteAnnouncement(accepted, correct || timedText) : affirmationForIndex(affirmationIndex)
      : correctionAnnouncement(correct);
  const paceAuto = spelling ? true : paceAutoAdvance;
  const pause = useAnswerPause({
    outcome,
    restored,
    correctText: outcome === "wrong" || spelling ? (outcome === "wrong" ? correct : timedText) : "",
    announcement,
    modality,
    onAdvance,
    paceAutoAdvance: paceAuto,
    quickAutoAdvance: spelling ? false : quickAutoAdvance,
    spellingShown: spelling,
    blocked,
    settleMs: restored || reduced || paceAuto === false ? 0 : settleMs ?? MARK_EASE_MS,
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
      {accepted && (
        <p data-accepted-note="" className="text-sm font-semibold text-(--color-text)">
          {accepted.text}{accepted.form !== undefined && <>{" "}<span lang={noteLang} className="font-bold">{accepted.form}</span></>}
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
      {(!right || (accepted && correctResponse !== undefined)) && (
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
