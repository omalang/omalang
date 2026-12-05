export const AUDIO_OFF_STORAGE_KEY = "polku-audio-off";
export const AUDIO_PREVIEW_STORAGE_KEY = "polku-audio-preview";

export function speechBuildEnabled(): boolean {
  return process.env.NEXT_PUBLIC_POLKU_AUDIO !== "0";
}

export function applyAudioParam(
  search: string,
  storage: Pick<Storage, "setItem" | "removeItem">
): void {
  const audio = new URLSearchParams(search).get("audio");

  if (audio === "off") {
    try {
      storage.setItem(AUDIO_OFF_STORAGE_KEY, "1");
    } catch {
      // Storage may be blocked on this device.
    }
    try {
      storage.removeItem(AUDIO_PREVIEW_STORAGE_KEY);
    } catch {
      // Still attempt preview cleanup when storing the opt-out fails.
    }
  } else if (audio === "preview") {
    try {
      storage.setItem(AUDIO_PREVIEW_STORAGE_KEY, "1");
    } catch {
      // Storage may be blocked on this device.
    }
  } else if (audio === "on") {
    try {
      storage.removeItem(AUDIO_OFF_STORAGE_KEY);
    } catch {
      // Storage may be blocked on this device.
    }
  }
}

export function speechOffOnDevice(
  storage: Pick<Storage, "getItem">
): boolean {
  try {
    return storage.getItem(AUDIO_OFF_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function pickVoice(
  voices: readonly SpeechSynthesisVoice[],
  lang: string
): SpeechSynthesisVoice | null {
  const language = lang.toLowerCase();
  if (language !== "fi" && language !== "sv") return null;

  const preferred = language === "fi" ? "fi-fi" : "sv-se";
  const matches = voices.filter((voice: SpeechSynthesisVoice) => {
    const tag = voice.lang.toLowerCase().replace(/_/g, "-");
    return tag === language || tag.startsWith(language + "-");
  });

  return (
    matches.find(
      (voice: SpeechSynthesisVoice) =>
        voice.lang.toLowerCase().replace(/_/g, "-") === preferred
    ) ??
    matches.find((voice: SpeechSynthesisVoice) => voice.localService) ??
    matches[0] ??
    null
  );
}

export function speakWord<
  U extends Pick<SpeechSynthesisUtterance, "text" | "lang" | "voice" | "rate">
>(
  text: string,
  voice: SpeechSynthesisVoice,
  synth: { cancel(): void; speak(utterance: U): void },
  Utterance: new () => U
): void {
  try {
    synth.cancel();
    const utterance = new Utterance();
    utterance.text = text;
    utterance.lang = voice.lang;
    utterance.voice = voice;
    utterance.rate = 1;
    synth.speak(utterance);
  } catch {
    // Speech failures leave the flashcard usable.
  }
}
