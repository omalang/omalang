"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useStudyPace } from "@/hooks/useStudyPace";
import { audioOffOnDevice } from "@/lib/audio/armed";
import { getStoredAudioAutoplay } from "@/lib/audio/autoplayPreference";
import { speechBuildEnabled } from "@/lib/audio/browserSpeech";
import { wordSoundPlaying } from "@/lib/audio/playing";
import { beginAnswerPause, type AnswerPauseRun, type PauseView } from "@/lib/answerPauseRuntime";
import { captureAnswerModality, installInputModality } from "@/lib/inputModality";
import { speechFloorMs } from "@/lib/studyPace";

export interface ReadingPauseOptions {
  /** The fixed time for this text (null waits for Continue). */
  ms: number | null;
  /** The text has appeared and the screen is ready for its time to run. */
  ready: boolean;
  /** The step the screen's own button calls. */
  onAdvance: () => void;
  /** The visible text that just appeared (empty for a fixed time with no speech floor). */
  text?: string;
  /** The screen has the word's own sound (rows 1-3, 5, 11). */
  sound?: boolean;
  /** Ignore taps before this instant (an existing input guard after a reveal). */
  guardUntil?: number;
}

export interface ReadingPause {
  phase: "none" | "pausing" | "held" | "waiting" | "resolved";
  showContinue: true;
  held: boolean;
  continueRef: RefObject<HTMLButtonElement | null>;
  resolve: () => void;
  attrs: Record<string, string>;
}

const SOUND_WAIT_CAP_MS = 5000;
const SOUND_POLL_MS = 100;

/**
 * The one pause for new text. All timing, holds and the
 * single advance come from beginAnswerPause. The pause starts at once; when
 * the time is up by itself and the word's sound still plays, short 100 ms
 * runs keep every hold working until the sound ends (at most 5 s after the
 * time was up). A tap or Continue never waits for the sound.
 */
export function useReadingPause({
  ms,
  ready,
  onAdvance,
  text = "",
  sound = false,
  guardUntil = 0,
}: ReadingPauseOptions): ReadingPause {
  const pace = useStudyPace();
  const frozenRef = useRef<{ id: number; open: boolean; ms: number | null }>({
    id: 0,
    open: false,
    ms: null,
  });
  if (ready && !frozenRef.current.open) {
    let value = ms;
    if (value !== null && pace !== "fast" && pace !== "veryfast") value = null;
    if (value !== null && text !== "" && captureAnswerModality() === "nonPointer") {
      value = Math.max(value, speechFloorMs(text));
    }
    frozenRef.current = { id: frozenRef.current.id + 1, open: true, ms: value };
  } else if (!ready && frozenRef.current.open) {
    frozenRef.current = { id: frozenRef.current.id, open: false, ms: null };
  }
  const frozen = frozenRef.current;

  const [view, setView] = useState<{ key: string } & PauseView>({
    key: "",
    phase: "waiting",
    suppressed: false,
  });
  const continueRef = useRef<HTMLButtonElement | null>(null);
  const runRef = useRef<AnswerPauseRun | null>(null);
  const onAdvanceRef = useRef(onAdvance);
  const firedRef = useRef(false);

  useLayoutEffect(() => {
    onAdvanceRef.current = onAdvance;
  });
  useLayoutEffect(() => {
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      installInputModality(document);
    }
  }, []);

  useEffect(() => {
    if (!frozen.open || frozen.ms === null) return;
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const key = String(frozen.id);
    firedRef.current = false;
    let disposed = false;
    let run: AnswerPauseRun | null = null;
    let soundDeadline: number | null = null;
    const wantsSound =
      sound &&
      speechBuildEnabled() &&
      !audioOffOnDevice() &&
      getStoredAudioAutoplay();

    const advanceNow = (): void => {
      if (disposed || firedRef.current) return;
      firedRef.current = true;
      onAdvanceRef.current();
    };

    const startRun = (ms: number): void => {
      if (disposed || firedRef.current) return;
      const next = beginAnswerPause({
        env: {
          win: window,
          doc: document,
          timers: {
            setTimeout: (fn: () => void, delay: number) => globalThis.setTimeout(fn, delay),
            clearTimeout: (handle: unknown) => {
              globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
            },
          },
          announce: () => undefined,
          mark: () => undefined,
          clearMarks: () => undefined,
        },
        ms,
        mode: "pace",
        announcement: "",
        settleMs: 0,
        inputGuardUntil: guardUntil,
        wheelHold: pace === "fast" || pace === "veryfast",
        isContinueTarget: (target: EventTarget | null): boolean =>
          target !== null &&
          (target === continueRef.current ||
            (typeof Node !== "undefined" && target instanceof Node && continueRef.current?.contains(target) === true)),
        getOnAdvance: () => (source?: "tap" | "timeout") => {
          if (disposed || firedRef.current) return;
          if (source === "timeout" && wantsSound && wordSoundPlaying()) {
            const now = Date.now();
            if (soundDeadline === null) soundDeadline = now + SOUND_WAIT_CAP_MS;
            if (now < soundDeadline) {
              const previous = run;
              run = null;
              if (runRef.current === previous) runRef.current = null;
              previous?.dispose();
              startRun(SOUND_POLL_MS);
              return;
            }
          }
          advanceNow();
        },
        onView: (nextView: PauseView) => {
          if (!disposed) setView({ key, ...nextView });
        },
        focusContinue: () => undefined,
      });
      run = next;
      runRef.current = next;
    };

    startRun(frozen.ms);

    return () => {
      disposed = true;
      run?.dispose();
      if (runRef.current === run) runRef.current = null;
    };
  }, [frozen.open, frozen.ms, frozen.id, sound, guardUntil]);

  const key = frozen.open && frozen.ms !== null ? String(frozen.id) : "";
  const phase: ReadingPause["phase"] = !frozen.open
    ? "none"
    : frozen.ms === null
      ? "waiting"
      : view.key === key
        ? view.phase
        : "pausing";
  const resolve = (): void => {
    if (runRef.current !== null) {
      runRef.current.resolve();
      return;
    }
    if (frozen.open && frozen.ms !== null) return;
    onAdvanceRef.current();
  };
  const attrs: Record<string, string> = {};
  if (frozen.open && frozen.ms !== null) {
    attrs["data-lk-pause"] = phase;
    attrs["data-lk-pause-ms"] = String(frozen.ms);
    if (phase === "held" && view.key === key && view.reason) attrs["data-lk-pause-held"] = view.reason;
  }
  return {
    phase,
    showContinue: true,
    held: phase === "held",
    continueRef,
    resolve,
    attrs,
  };
}
