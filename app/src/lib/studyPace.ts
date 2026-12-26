import type { LocalPreferenceStore } from "./reviewExplainer";
import { ANNOUNCE_DELAY_MS } from "./announce";

export const STUDY_PACES = ["default", "fast", "veryfast", "slow"] as const;
export type StudyPace = (typeof STUDY_PACES)[number];
export const PACE_LABELS = {
  default: "Default",
  fast: "Fast",
  veryfast: "Very fast",
  slow: "Manual",
} satisfies Record<StudyPace, string>;
export type AnswerOutcome = "correct" | "wrong";
export const DEFAULT_STUDY_PACE: StudyPace = "default";
export const STUDY_PACE_STORAGE_KEY = "polku-study-pace";
/** Without a browser nothing moves by itself (server render, unit tests). */
export const SERVER_STUDY_PACE: StudyPace = "slow";
export const PACE_TIMINGS: Readonly<Record<StudyPace, { correctMs: number | null; wrongMs: number | null }>> = {
  default: { correctMs: 800, wrongMs: null },
  fast: { correctMs: 500, wrongMs: 1500 },
  veryfast: { correctMs: 300, wrongMs: 1000 },
  slow: { correctMs: null, wrongMs: null },
};
export const WRONG_WORD_FREE = 4;
export const WRONG_MS_PER_WORD: Readonly<Record<"fast" | "veryfast", number>> = {
  fast: 250,
  veryfast: 200,
};
export const WRONG_CAP_MS: Readonly<Record<"fast" | "veryfast", number>> = {
  fast: 4000,
  veryfast: 3000,
};
export const READING_FREE_CHARS = 20, READING_MS_PER_CHAR = 25, READING_CAP_MS = 1500;
export const SPEECH_MS_PER_CHAR = 55, SPEECH_CAP_MS = 4000;
export const WRONG_VERDICT = "Not quite.";
/** The two "by length" rules for new text: base + per letter over 20, up to cap. */
export type NewTextKind = "wordCard" | "grammarExplanation";
export const NEW_TEXT_TIMINGS: Readonly<Record<NewTextKind, Readonly<Record<"fast" | "veryfast", { baseMs: number; perCharMs: number; capMs: number }>>>> = {
  wordCard: {
    fast: { baseMs: 2000, perCharMs: 40, capMs: 8000 },
    veryfast: { baseMs: 1200, perCharMs: 25, capMs: 5000 },
  },
  grammarExplanation: {
    fast: { baseMs: 4000, perCharMs: 50, capMs: 30000 },
    veryfast: { baseMs: 2500, perCharMs: 35, capMs: 20000 },
  },
};
export const CLOSING_ROUND_PAUSE_MS: Readonly<Record<"fast" | "veryfast", number>> = {
  fast: 2500,
  veryfast: 1500,
};
export const AGAIN_PAUSE_MS: Readonly<Record<"fast" | "veryfast", number>> = {
  fast: 1500,
  veryfast: 1000,
};
function fastOnly(pace: StudyPace): pace is "fast" | "veryfast" {
  return pace === "fast" || pace === "veryfast";
}
/** Letters = the visible text that just appeared, spaces collapsed. Null for Default and Manual. */
export function newTextPauseMs(pace: StudyPace, kind: NewTextKind, text: string): number | null {
  if (!fastOnly(pace)) return null;
  const letters = text.replace(/\s+/g, " ").trim().length;
  const timing = NEW_TEXT_TIMINGS[kind][pace];
  return Math.min(timing.capMs, timing.baseMs + Math.max(0, letters - READING_FREE_CHARS) * timing.perCharMs);
}
export function closingRoundPauseMs(pace: StudyPace): number | null {
  return fastOnly(pace) ? CLOSING_ROUND_PAUSE_MS[pace] : null;
}
export function againPauseMs(pace: StudyPace): number | null {
  return fastOnly(pace) ? AGAIN_PAUSE_MS[pace] : null;
}
/** Grammar answers and the old checked card move on only in Fast and Very fast; Default and Manual wait as today. */
export function grammarAnswerPauseMs(
  pace: StudyPace,
  outcome: AnswerOutcome,
  { correctText = "", announcement = "", nonPointer = false }: { correctText?: string; announcement?: string; nonPointer?: boolean } = {},
): number | null {
  if (!fastOnly(pace)) return null;
  return answerPauseMs(pace, outcome, { correctText, announcement, nonPointer });
}

/** False under NEXT_PUBLIC_POLKU_AUTO_ADVANCE=0: Pace never moves an answer on. Quick review is exempt (§3.8). */
export function autoAdvanceAvailable(): boolean {
  return process.env.NEXT_PUBLIC_POLKU_AUTO_ADVANCE !== "0";
}
export function parseStudyPace(raw: unknown): StudyPace | null {
  return STUDY_PACES.includes(raw as StudyPace) ? (raw as StudyPace) : null;
}
/** A choice this tab could not store: it holds for the session. */
let memoryPace: StudyPace | null = null;

/** localStorage, or null where even reaching it throws. */
export function paceStore(): LocalPreferenceStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
export function readStudyPace(store: LocalPreferenceStore | null): StudyPace {
  if (memoryPace) return memoryPace;
  if (!store) return DEFAULT_STUDY_PACE;
  try {
    return parseStudyPace(store.getItem(STUDY_PACE_STORAGE_KEY)) ?? DEFAULT_STUDY_PACE;
  } catch {
    return DEFAULT_STUDY_PACE;
  }
}
/** True when stored; false leaves the choice in memory for this session. */
export function writeStudyPace(store: LocalPreferenceStore | null, pace: StudyPace): boolean {
  let stored = false;
  if (store) {
    try {
      store.setItem(STUDY_PACE_STORAGE_KEY, pace);
      stored = true;
    } catch {
      stored = false;
    }
  }
  memoryPace = stored ? null : pace;
  return stored;
}

const listeners = new Set<() => void>();
export function getStoredStudyPace(): StudyPace {
  return readStudyPace(paceStore());
}
export function setStoredStudyPace(pace: StudyPace): void {
  writeStudyPace(paceStore(), pace);
  for (const listener of listeners) listener();
}
export function subscribeStudyPace(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STUDY_PACE_STORAGE_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}
export function effectiveStudyPace(pace: StudyPace): StudyPace {
  return autoAdvanceAvailable() ? pace : "slow";
}

/** §4.2: the canonical strings. */
export function correctionAnnouncement(correctText: string): string {
  const correct = correctText.trim();
  return correct ? `${WRONG_VERDICT} Correct response: ${correct}.` : WRONG_VERDICT;
}
export function clozeCorrectionText(answer: string, heading?: string, detail?: string): string {
  if (!heading) return answer;
  return detail ? `${heading}: ${answer}. ${detail}` : `${heading}: ${answer}.`;
}
export function clozeCorrectionAnnouncement(correctText: string, tiered: boolean): string {
  return tiered ? `${WRONG_VERDICT} ${correctText}` : correctionAnnouncement(correctText);
}

export function readingAllowanceMs(chars: number): number {
  if (!Number.isFinite(chars)) return 0;
  return Math.min(READING_CAP_MS, Math.max(0, (Math.trunc(chars) - READING_FREE_CHARS) * READING_MS_PER_CHAR));
}
export function speechFloorMs(announcement: string): number {
  const length = announcement.replace(/\s+/g, " ").trim().length;
  return Math.min(SPEECH_CAP_MS, ANNOUNCE_DELAY_MS + length * SPEECH_MS_PER_CHAR);
}
export function answerPauseMs(
  pace: StudyPace,
  outcome: AnswerOutcome,
  { correctText = "", announcement = "", nonPointer = false }: { correctText?: string; announcement?: string; nonPointer?: boolean } = {},
): number | null {
  const timing = PACE_TIMINGS[pace];
  const base = outcome === "correct" ? timing.correctMs : timing.wrongMs;
  if (base === null) return null;
  let ms = base;
  if (outcome === "wrong" && (pace === "fast" || pace === "veryfast")) {
    const trimmed = correctText.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    ms = Math.min(WRONG_CAP_MS[pace], base + WRONG_MS_PER_WORD[pace] * Math.max(0, words - WRONG_WORD_FREE));
  }
  return nonPointer ? Math.max(ms, speechFloorMs(announcement)) : ms;
}
/** Tests only. */
export function resetStudyPaceMemory(): void {
  memoryPace = null;
}
