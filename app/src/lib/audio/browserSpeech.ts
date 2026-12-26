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

export const swedishTag = "sv-FI";

export function preferredSwedishVoice<T extends { lang: string }>(voices: readonly T[]) {
  for (const tag of [swedishTag, "sv-SE", "sv"]) {
    const match = voices.find((voice) => voice.lang.replace(/_/g, "-").toLowerCase() === tag.toLowerCase());
    if (match) return match;
  }
}

export function pickVoice(
  voices: readonly SpeechSynthesisVoice[],
  lang: string,
  options?: { localOnly?: boolean },
): SpeechSynthesisVoice | null {
  const language = lang.toLowerCase();
  if (language !== "fi" && language !== "sv" && language !== "ru") return null;

  const matches = voices.filter((voice: SpeechSynthesisVoice) => {
    if (options?.localOnly && voice.localService !== true) return false;
    const tag = voice.lang.toLowerCase().replace(/_/g, "-");
    return tag === language || tag.startsWith(language + "-");
  });

  const exactTag = language === "ru" ? "ru-ru" : "fi-fi";
  return (
    (language === "sv"
      ? preferredSwedishVoice(matches)
      : matches.find((voice) => voice.lang.toLowerCase().replace(/_/g, "-") === exactTag)) ??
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

export function browserSpeech(): SpeechSynthesis | null {
  try {
    return typeof window.speechSynthesis === "undefined"
      ? null
      : window.speechSynthesis;
  } catch {
    return null;
  }
}

export const cleanSpeechText = (text: string): string => text.split(/\s+/).filter(Boolean).join(" ");

export function speakBrowser(text: string, voice: SpeechSynthesisVoice | string): void {
  const synth = browserSpeech();
  if (synth === null) return;
  try {
    const selected = typeof voice === "string" ? pickVoice(synth.getVoices(), voice) : voice;
    if (selected) speakWord(cleanSpeechText(text), selected, synth, window.SpeechSynthesisUtterance);
  } catch {
    // A missing voice or utterance constructor leaves the card usable.
  }
}

export function observeBrowserVoice(
  lang: string,
  onVoice: (voice: SpeechSynthesisVoice | null) => void,
  options?: { localOnly?: boolean },
): (() => void) | undefined {
  const synth = browserSpeech();
  if (synth === null) return;
  let active = true;
  const update = (): void => {
    if (!active) return;
    try {
      onVoice(pickVoice(synth.getVoices(), lang, options));
    } catch {
      onVoice(null);
    }
  };
  try {
    const voices = synth.getVoices();
    onVoice(pickVoice(voices, lang, options));
    if (!options?.localOnly && voices.length > 0) return;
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
