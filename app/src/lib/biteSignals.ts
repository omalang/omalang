// Sound and haptics of a grammar bite (PLAYER.md section 3, item 11).
//
// The tones are made in code, so the bite fetches no sound file. Each one is
// 150 ms or shorter. Both signals have their own stored switch and both stay
// off while the device asks for reduced motion. A phone's silent switch cannot
// be read from a web page; the browser itself decides whether the tone sounds.

import { getStoredLessonHapticsEnabled, getStoredLessonSoundEnabled } from "./studyPreferences";

export type BiteSignal = "right" | "wrong" | "run" | "end";

export interface BiteNote {
  /** Pitch in hertz. */
  hz: number;
  /** Start, in ms from the start of the tone. */
  at: number;
  /** Length in ms. */
  ms: number;
}

export const BITE_TONE_MAX_MS = 150;

export const BITE_TONES: Record<BiteSignal, readonly BiteNote[]> = {
  right: [{ hz: 660, at: 0, ms: 90 }],
  wrong: [{ hz: 220, at: 0, ms: 120 }],
  run: [
    { hz: 660, at: 0, ms: 60 },
    { hz: 880, at: 60, ms: 80 },
  ],
  end: [
    { hz: 523.25, at: 0, ms: 50 },
    { hz: 659.25, at: 50, ms: 50 },
    { hz: 783.99, at: 100, ms: 50 },
  ],
};

/** One haptic tick per signal, in ms. */
export const BITE_TICKS: Record<BiteSignal, number> = { right: 10, wrong: 20, run: 10, end: 15 };

export function biteToneMs(signal: BiteSignal): number {
  return BITE_TONES[signal].reduce((end, note) => Math.max(end, note.at + note.ms), 0);
}

/** The signal of a graded answer: a miss, a run step (the run reached its next tier) or a right answer. */
export function biteSignalFor(correct: boolean, tierBefore: number, tierAfter: number): BiteSignal {
  if (!correct) return "wrong";
  return tierAfter > tierBefore ? "run" : "right";
}

interface ToneParam {
  setValueAtTime(value: number, time: number): unknown;
  linearRampToValueAtTime(value: number, time: number): unknown;
  exponentialRampToValueAtTime(value: number, time: number): unknown;
}

interface ToneNode {
  connect(target: unknown): unknown;
}

/** The part of AudioContext the tones use. */
export interface BiteAudio {
  readonly currentTime: number;
  readonly state?: string;
  readonly destination: unknown;
  resume?(): unknown;
  createOscillator(): ToneNode & { type: string; frequency: ToneParam; start(time: number): void; stop(time: number): void };
  createGain(): ToneNode & { gain: ToneParam };
}

export interface BiteSignalDevice {
  /** The shared audio context, or null where the browser has none. */
  audio: () => BiteAudio | null;
  vibrate: ((ms: number) => unknown) | null;
  reducedMotion: boolean;
}

const PEAK = 0.08;
let busyUntil = 0;

/** Test hook: forget the end of the last tone. */
export function resetBiteSignals(): void {
  busyUntil = 0;
}

/**
 * Plays one signal on the given device. It never throws: a browser that blocks
 * sound or vibration leaves the bite as it is. A tone that follows another
 * waits for it to end, so two signals never sound together.
 */
export function emitBiteSignal(
  signal: BiteSignal,
  prefs: { sound: boolean; haptics: boolean },
  device: BiteSignalDevice
): void {
  if (device.reducedMotion) return;
  if (prefs.haptics && device.vibrate) {
    try {
      device.vibrate(BITE_TICKS[signal]);
    } catch {
      // Vibration is optional.
    }
  }
  if (!prefs.sound) return;
  try {
    const audio = device.audio();
    if (!audio) return;
    if (audio.state === "suspended") void audio.resume?.();
    const start = Math.max(audio.currentTime, busyUntil);
    for (const note of BITE_TONES[signal]) {
      const from = start + note.at / 1000;
      const to = from + note.ms / 1000;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(note.hz, from);
      gain.gain.setValueAtTime(0.0001, from);
      gain.gain.linearRampToValueAtTime(PEAK, from + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, to);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start(from);
      oscillator.stop(to);
    }
    busyUntil = start + biteToneMs(signal) / 1000;
  } catch {
    // Sound is optional.
  }
}

let shared: BiteAudio | null = null;

function sharedAudio(): BiteAudio | null {
  if (shared) return shared;
  const scope = window as unknown as { AudioContext?: new () => BiteAudio; webkitAudioContext?: new () => BiteAudio };
  const Context = scope.AudioContext ?? scope.webkitAudioContext;
  shared = Context ? new Context() : null;
  return shared;
}

/** Plays one signal with the learner's stored switches, on this device. Call it from the tap that caused it. */
export function playBiteSignal(signal: BiteSignal): void {
  if (typeof window === "undefined") return;
  try {
    emitBiteSignal(
      signal,
      { sound: getStoredLessonSoundEnabled(), haptics: getStoredLessonHapticsEnabled() },
      {
        audio: sharedAudio,
        vibrate:
          typeof navigator !== "undefined" && typeof navigator.vibrate === "function"
            ? (ms) => navigator.vibrate(ms)
            : null,
        reducedMotion:
          typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      }
    );
  } catch {
    // A blocked store or media query leaves the bite silent.
  }
}
