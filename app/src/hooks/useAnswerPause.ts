"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { usePace } from "@/components/Pace";
import { useStudyPace } from "@/hooks/useStudyPace";
import { announce } from "@/lib/announce";
import { beginAnswerPause, type AnswerPauseRun, type PauseView } from "@/lib/answerPauseRuntime";
import type { AnswerModality } from "@/lib/inputModality";
import { MARK_INPUT_GUARD_MS } from "@/lib/markBeat";
import { QUICK_REVIEW_DWELL_MS } from "@/lib/sessionFeedback";
import { answerPauseMs } from "@/lib/studyPace";
import { noteAnswerSubmitted } from "@/lib/toast";

export interface AnswerPauseOptions {
  outcome: "correct" | "wrong" | null;
  restored: boolean;
  /** §4.2 canonical correctText ("" for a right answer). */
  correctText: string;
  /** §4.2 canonical announcement, built by the caller with T1's functions. */
  announcement: string;
  /** Captured in the answer's event handler (captureAnswerModality), carried with the answer. */
  modality: AnswerModality;
  onAdvance: () => void;
  /** false: Pace never moves this answer on; Quick review still does (ReviewCard's resting grade). */
  paceAutoAdvance?: boolean;
  /** false: Quick review has no say in this answer; Pace alone decides, through paceAutoAdvance (sentence steps). */
  quickAutoAdvance?: boolean;
  /** The step shows its own save error (cloze only, §4.7). */
  blocked?: boolean;
  /** Start the Pace dwell after the mark has settled. Quick review keeps its own dwell. */
  settleMs?: number;
  /** Space never advances a typing step, including native Continue activation. */
  typing?: boolean;
  /** A correct answer shown with its spelling: time it as a wrong answer (Fast/Very fast only). */
  spellingShown?: boolean;
}

export interface AnswerPause {
  phase: "none" | "pausing" | "held" | "waiting" | "resolved";
  mode: "pace" | "quick";
  /** Continue is visible; activation is ignored during the input guard. */
  showContinue: boolean;
  /** Continue is in the DOM while a Quick answer is held, waiting, or blocked. */
  renderContinue: boolean;
  continueRef: RefObject<HTMLButtonElement | null>;
  resolve: () => void;
  /** Holds the pause for good (only Continue then goes on). */
  hold?: () => void;
  attrs: Record<string, string>;
}

function markPace(
  name: "polku-pace-start" | "polku-pace-advance" | "polku-pace-hold",
  detail: object,
): void {
  try {
    performance.mark(name, { detail });
  } catch {
    // User Timing is optional; a failed mark must not stop the pause.
  }
}

function clearPaceMarks(): void {
  try {
    performance.clearMarks("polku-pace-start");
    performance.clearMarks("polku-pace-advance");
    performance.clearMarks("polku-pace-hold");
  } catch {
    // User Timing is optional.
  }
}

export function useAnswerPause({
  outcome,
  restored,
  correctText,
  announcement,
  modality,
  onAdvance,
  paceAutoAdvance,
  quickAutoAdvance,
  blocked,
  settleMs = 0,
  typing = false,
  spellingShown = false,
}: AnswerPauseOptions): AnswerPause {
  const pace = useStudyPace();
  const quick = usePace().quick;

  const [answer, setAnswer] = useState<{ id: number; open: boolean; paceMs: number | null }>({
    id: 0,
    open: false,
    paceMs: null,
  });
  // Freeze this answer's Pace duration here. React retries the render before commit.
  if (outcome !== null && !answer.open) {
    const timedOutcome = outcome === "correct" && spellingShown ? "wrong" : outcome;
    setAnswer({
      id: answer.id + 1,
      open: true,
      paceMs:
        restored || paceAutoAdvance === false
          ? null
          : answerPauseMs(pace, timedOutcome, {
              correctText,
              announcement,
              nonPointer: modality === "nonPointer",
            }),
    });
  } else if (outcome === null && answer.open) {
    setAnswer({ id: answer.id, open: false, paceMs: null });
  }
  const quickPacedWrong =
    quick && !restored && quickAutoAdvance !== false && outcome === "wrong" && answer.paceMs !== null;
  const mode =
    quick && !restored && quickAutoAdvance !== false &&
    !(spellingShown && outcome === "correct") && !quickPacedWrong
      ? "quick"
      : "pace";

  const runInfoRef = useRef<{ answerId: number; mode: "pace" | "quick"; leftQuick: boolean }>({
    answerId: 0,
    mode: "pace",
    leftQuick: false,
  });
  // Read only. The answer effect is what writes this, so leaving Quick review sticks for the answer.
  const leftQuick =
    runInfoRef.current.answerId === answer.id &&
    (runInfoRef.current.leftQuick || (runInfoRef.current.mode === "quick" && mode === "pace"));
  const duration: number | null =
    mode === "quick"
      ? outcome === "correct"
        ? QUICK_REVIEW_DWELL_MS
        : null
      : leftQuick
        ? null
        : answer.paceMs;

  const [view, setView] = useState<{ key: string } & PauseView>({
    key: "",
    phase: "waiting",
    suppressed: false,
  });
  const runKey = `${answer.id}:${mode}`;
  const phase: AnswerPause["phase"] =
    view.key === runKey
      ? view.phase
      : outcome === null
        ? "none"
        : duration === null
          ? "waiting"
          : "pausing";

  const continueRef = useRef<HTMLButtonElement | null>(null);
  const runRef = useRef<AnswerPauseRun | null>(null);
  const onAdvanceRef = useRef(onAdvance);
  const blockedRef = useRef(blocked);
  const arrivalRef = useRef<{ answerId: number; at: number }>({ answerId: 0, at: 0 });

  useLayoutEffect(() => {
    onAdvanceRef.current = onAdvance;
    blockedRef.current = blocked;
    if (outcome !== null && arrivalRef.current.answerId !== answer.id) {
      arrivalRef.current = { answerId: answer.id, at: Date.now() };
      if (!restored) noteAnswerSubmitted();
    }
  });

  useEffect(() => {
    if (outcome === null) return;
    runInfoRef.current = { answerId: answer.id, mode, leftQuick };
    const requestAnimationFrame = window.requestAnimationFrame;
    const cancelAnimationFrame = window.cancelAnimationFrame;
    const arrivedAt = arrivalRef.current.at;
    const run = beginAnswerPause({
      env: {
        win: window,
        doc: document,
        ...(typeof requestAnimationFrame === "function"
          ? {
              requestFrame: (fn: () => void): number => requestAnimationFrame(() => fn()),
            }
          : {}),
        ...(typeof cancelAnimationFrame === "function"
          ? {
              cancelFrame: (handle: unknown): void => {
                cancelAnimationFrame(handle as number);
              },
            }
          : {}),
        timers: {
          setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
          clearTimeout: (handle: unknown) => {
            globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
          },
        },
        announce,
        mark: markPace,
        clearMarks: clearPaceMarks,
      },
      ms: duration,
      mode,
      announcement,
      settleMs: Math.max(0, arrivedAt + settleMs - Date.now()),
      inputGuardUntil: arrivedAt + MARK_INPUT_GUARD_MS,
      typing,
      wheelHold: pace === "fast" || pace === "veryfast",
      isContinueTarget: (target: EventTarget | null): boolean =>
        target !== null &&
        (target === continueRef.current ||
          (target instanceof Node && continueRef.current?.contains(target) === true)),
      getOnAdvance: () => onAdvanceRef.current,
      onView: (next: PauseView) => {
        setView({ key: runKey, ...next });
      },
      focusContinue: () => continueRef.current?.focus({ preventScroll: true }),
    });
    runRef.current = run;
    if (blockedRef.current) run.block();
    return () => {
      run.dispose();
      if (runRef.current === run) runRef.current = null;
    };
  }, [outcome, restored, mode, answer.id]);

  useEffect(() => {
    if (blocked) runRef.current?.block();
  }, [blocked]);

  const showContinue =
    blocked === true ||
    phase === "waiting" ||
    (mode === "pace" && phase === "pausing") ||
    (phase === "held" && !view.suppressed);
  const renderContinue =
    outcome !== null && (showContinue || !(mode === "quick" && outcome === "correct"));
  const resolve = (): void => {
    runRef.current?.resolve();
  };
  const hold = (): void => {
    runRef.current?.block();
  };
  const attrs: Record<string, string> = {};
  if (outcome !== null) {
    attrs["data-lk-pause"] = phase;
    attrs["data-lk-pause-mode"] = mode;
    if (duration !== null) attrs["data-lk-pause-ms"] = String(duration);
  }

  return {
    phase,
    mode,
    showContinue,
    renderContinue,
    continueRef,
    resolve,
    hold,
    attrs,
  };
}
