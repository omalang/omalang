import type { LessonMember } from "../content";
import { audioOffOnDevice, getCardAudioState, playArmed, subscribe } from "./armed";
import { speechBuildEnabled } from "./browserSpeech";
import { audioBuildEnabled } from "./flags";
import { audioAutoplayEnabled } from "./autoplayPreference";

export const AUTOPLAY_MARKER = "polku-audio-autoplay-v1";
/** Rule C: the longest an on-show autoplay waits for a recorded clip. */
export const CLIP_WAIT_MS = 600;

export interface AutoplayDeps {
  waitMs: number;
  allowed(): boolean;
  activated(): boolean;
  clipPossible(): boolean;
  armedKey(): string | null;
  subscribe(listener: () => void): () => void;
  playClip(key: string): void;
  speak(): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
}

export type CardAutoplay = (() => void) & { readonly marker: typeof AUTOPLAY_MARKER };

const NOOP = (): void => undefined;

function guarded(fn: () => void): () => void {
  return (): void => {
    try {
      fn();
    } catch {
      // Autoplay never throws into the card.
    }
  };
}

export function runAutoplay(deps: AutoplayDeps): () => void {
  try {
    return start(deps);
  } catch {
    return NOOP;
  }
}

function start(deps: AutoplayDeps): () => void {
  if (!deps.allowed() || !deps.activated()) return NOOP;

  const armed = deps.armedKey();
  if (armed !== null) {
    deps.playClip(armed);
    return NOOP;
  }
  if (deps.waitMs <= 0 || !deps.clipPossible()) {
    deps.speak();
    return NOOP;
  }

  let done = false;
  let unsubscribe: () => void = NOOP;
  let timer: unknown;

  const finish = (): void => {
    if (done) return;
    done = true;
    unsubscribe();
    deps.clearTimer(timer);
  };
  const ready = (): boolean => deps.allowed() && deps.activated();

  const onNotify = guarded((): void => {
    if (done) return;
    const key = deps.armedKey();
    if (key === null) return;
    finish();
    if (ready()) deps.playClip(key);
  });
  const onTimer = guarded((): void => {
    if (done) return;
    finish();
    if (ready()) deps.speak();
  });

  try {
    timer = deps.setTimer(onTimer, deps.waitMs);
    unsubscribe = deps.subscribe(onNotify);
  } catch {
    finish();
    return NOOP;
  }
  return guarded(finish);
}

export function startCardAutoplay(
  member: LessonMember,
  speak: () => void,
  waitMs: number,
): CardAutoplay {
  const cancel = runAutoplay({
    waitMs,
    allowed: (): boolean => {
      try {
        return (
          speechBuildEnabled() &&
          !audioOffOnDevice() &&
          audioAutoplayEnabled(window.localStorage)
        );
      } catch {
        return false;
      }
    },
    activated: (): boolean => {
      try {
        return navigator.userActivation?.hasBeenActive !== false && !document.hidden;
      } catch {
        return true;
      }
    },
    clipPossible: (): boolean => audioBuildEnabled() && !audioOffOnDevice(),
    armedKey: (): string | null => {
      const state = getCardAudioState(member);
      return audioBuildEnabled() && state.armed && state.key !== null ? state.key : null;
    },
    subscribe,
    playClip: playArmed,
    speak,
    setTimer: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
    clearTimer: (id: unknown): void => clearTimeout(id as number),
  });
  return Object.assign(cancel, { marker: AUTOPLAY_MARKER } as const);
}
