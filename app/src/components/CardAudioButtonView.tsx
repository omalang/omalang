"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";
import { audioBuildEnabled } from "@/lib/audio/flags";
import {
  audioOffOnDevice,
  getCardAudioState,
  playArmed,
  type CardAudioState,
} from "@/lib/audio/armed";
import {
  pickVoice,
  speakWord,
  speechBuildEnabled,
} from "@/lib/audio/browserSpeech";
import { getStoredAudioAutoplay } from "@/lib/audio/autoplayPreference";
import { answerRestored } from "@/lib/audio/restoredAnswer";
import type { LessonMember } from "@/lib/content";
import type { CardAudioButtonProps } from "./CardAudioButton";

const CLASSIC_CLASS =
  "absolute left-3 top-3 z-10 flex h-[44px] w-[44px] items-center justify-center rounded-xl text-(--color-text-faint) hover:text-(--color-text)";

type AutoplayEngine = typeof import("@/lib/audio/autoplay");

export interface AutoplaySlot {
  firedFor: string | null;
  cancel: (() => void) | null;
}

function deviceSpeech(): SpeechSynthesis | null {
  if (
    !speechBuildEnabled() ||
    typeof window === "undefined" ||
    audioOffOnDevice()
  ) {
    return null;
  }
  try {
    return typeof window.speechSynthesis === "undefined"
      ? null
      : window.speechSynthesis;
  } catch {
    return null;
  }
}

/** Speaks card text with the device voice; a missing voice or synth stays silent. */
export function speakCard(text: string, voice: SpeechSynthesisVoice | null): void {
  const synth = deviceSpeech();
  if (voice === null || synth === null) return;
  try {
    speakWord(
      text.split(/\s+/).filter(Boolean).join(" "),
      voice,
      synth,
      window.SpeechSynthesisUtterance,
    );
  } catch {
    // An unavailable utterance constructor leaves the card usable.
  }
}

/** Voice discovery runs after mount, never during the initial render. */
export function observeCardAudioVoice(
  lang: string,
  onVoice: (voice: SpeechSynthesisVoice | null) => void,
): (() => void) | undefined {
  const synth = deviceSpeech();
  if (synth === null) return;
  let active = true;
  const update = (): void => {
    if (!active) return;
    try {
      onVoice(pickVoice(synth.getVoices(), lang));
    } catch {
      onVoice(null);
    }
  };
  try {
    const voices = synth.getVoices();
    onVoice(pickVoice(voices, lang));
    if (voices.length > 0) return;
    synth.addEventListener("voiceschanged", update);
  } catch {
    onVoice(null);
    return;
  }
  return (): void => {
    active = false;
    try {
      synth.removeEventListener("voiceschanged", update);
    } catch {
      // Voice cleanup must not interrupt the lesson.
    }
  };
}

/** Shared render and click path, exposed for the node markup tests. */
export function renderAudioControl(
  props: CardAudioButtonProps,
  state: CardAudioState,
  voice: SpeechSynthesisVoice | null,
  onPress?: () => void,
): ReactElement<{ onClick: () => void }> | null {
  if (
    !speechBuildEnabled() ||
    audioOffOnDevice() ||
    !(props.targetFirst || (props.answered ?? state.answered))
  ) {
    return null;
  }
  const clip = audioBuildEnabled() && state.armed && state.key !== null;
  if (!clip && (voice === null || deviceSpeech() === null)) return null;

  return (
    <button
      type="button"
      data-polku-audio=""
      aria-label="Listen"
      title="Listen"
      className={props.className ?? CLASSIC_CLASS}
      data-lk-restored={props.restored ? "" : undefined}
      onClick={() => {
        onPress?.();
        if (!speechBuildEnabled() || audioOffOnDevice()) return;
        // Re-read at the press so a newly armed clip immediately wins.
        const current = getCardAudioState(props.member);
        if (audioBuildEnabled() && current.armed && current.key !== null) {
          playArmed(current.key);
          return;
        }
        speakCard(props.text, voice);
      }}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M11 5 6 9H3v6h3l5 4V5Z" />
        <path d="M15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14" />
      </svg>
    </button>
  );
}

let engine: Promise<AutoplayEngine> | null = null;

/** One engine request per page; after a failed request the next caller tries again. */
export function loadAutoplayEngine(
  importer: () => Promise<AutoplayEngine> = () => import("@/lib/audio/autoplay"),
): Promise<AutoplayEngine> {
  if (engine === null) {
    engine = importer().catch((error: unknown) => {
      engine = null;
      throw error;
    });
  }
  return engine;
}

/** Tests only: forget the engine request. */
export function resetAutoplayEngine(): void {
  engine = null;
}

/** Requests the engine on mount when the setting is on, so an answer usually finds it loaded. */
export function preloadAutoplay(enabled: () => boolean, load: () => Promise<unknown>): void {
  try {
    if (enabled()) {
      void load().catch(() => {
        // The load at arm time tries again.
      });
    }
  } catch {
    // Autoplay never interrupts the card.
  }
}

export function autoplayIdentity(member: Pick<LessonMember, "nid">, step: string): string {
  return `${member.nid}\u0000${step}`;
}

/** Arms one autoplay per card display and returns the effect cleanup. */
export function armAutoplay(input: {
  visible: boolean;
  identity: string;
  slot: AutoplaySlot;
  restored(): boolean;
  enabled(): boolean;
  load(): Promise<(speak: () => void) => () => void>;
  speak(): void;
}): (() => void) | undefined {
  const { slot } = input;
  if (!input.visible || slot.firedFor === input.identity) return;
  slot.firedFor = input.identity;
  if (input.restored() || !input.enabled()) return;

  let live = true;
  let started = false;
  let stop: (() => void) | null = null;
  const cancel = (): void => {
    live = false;
    try {
      stop?.();
    } catch {
      // Autoplay never interrupts the card.
    }
    stop = null;
  };
  // A press from this moment cancels, even while load() is pending.
  slot.cancel = cancel;
  void input.load()
    .then((start) => {
      // A classic exercise publishes its restored answer in the same effect flush.
      if (!live || input.restored()) return;
      started = true;
      stop = start(input.speak);
    })
    .catch(() => {
      // Autoplay never interrupts the card.
    });
  return () => {
    const unstarted = live && !started;
    cancel();
    if (slot.cancel === cancel) slot.cancel = null;
    // Not started and not pressed: allow a later run of the same display.
    if (unstarted) slot.firedFor = null;
  };
}

/** Loaded with the registry after arrival and idle (armed.ts loadCardAudio). */
export function CardAudioButtonView(
  props: CardAudioButtonProps & { state: CardAudioState },
): ReactElement | null {
  const { member, lang, state } = props;
  const [selection, setSelection] = useState<{
    lang: string;
    voice: SpeechSynthesisVoice | null;
  } | null>(null);

  useEffect(
    () => observeCardAudioVoice(
      lang,
      (voice: SpeechSynthesisVoice | null): void => setSelection({ lang, voice }),
    ),
    [lang, member.nid],
  );

  const voice = selection?.lang === lang ? selection.voice : null;
  useEffect(() => preloadAutoplay(getStoredAudioAutoplay, loadAutoplayEngine), []);
  const slot = useRef<AutoplaySlot>({ firedFor: null, cancel: null });
  const control = renderAudioControl(props, state, voice, (): void => {
    slot.current.cancel?.();
    slot.current.cancel = null;
  });
  const identity = autoplayIdentity(member, props.step);
  useEffect(
    () => armAutoplay({
      visible: control !== null,
      identity,
      slot: slot.current,
      restored: (): boolean => props.restored === true || answerRestored(member.nid),
      enabled: getStoredAudioAutoplay,
      load: () => loadAutoplayEngine().then(
        (m: AutoplayEngine) => (speak: () => void) =>
          m.startCardAutoplay(member, speak, props.targetFirst ? m.CLIP_WAIT_MS : 0),
      ),
      speak: (): void => speakCard(props.text, voice),
    }),
    // Only a new visibility or a new card display re-arms.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [control !== null, identity],
  );
  return control;
}
