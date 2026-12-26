import { Capacitor, registerPlugin } from "@capacitor/core";
import { audioOffOnDevice } from "./armed";
import { beginWordSound } from "./playing";
import { browserSpeech, cleanSpeechText, observeBrowserVoice, preferredSwedishVoice, speakBrowser, speechBuildEnabled, swedishTag } from "./browserSpeech";

type Voice = Pick<SpeechSynthesisVoice, "name" | "lang">;
const device = registerPlugin<{
  voices(options: { lang: string }): Promise<{ voices: Voice[] }>;
  speak(options: { text: string; lang: string; voiceName: string }): Promise<void>;
  stop(): Promise<void>;
  installVoice(): Promise<{ opened: boolean }>;
  addListener(event: "ready", refresh: () => void): Promise<unknown>;
}>("DeviceSpeech");
const preferredTags: Readonly<Record<string, string>> = {
  fi: "fi-FI", sv: swedishTag, ru: "ru-RU", uk: "uk-UA",
  de: "de-DE", es: "es-ES", fr: "fr-FR", it: "it-IT",
};
export const isAndroidSpeech = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
export const isIosApp = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === "ios";
const enabled = () => speechBuildEnabled() && typeof window !== "undefined" && !audioOffOnDevice();
const unavailable = new Set<string>();
const logged = new Set<string>();
const observers = new Set<(language?: string) => void>();
let nativeRequest = 0;
let nativeEpoch = 0;
let readyListener: Promise<unknown> | undefined;

function languageKey(lang: string): string {
  try { return new Intl.Locale(lang).language; } catch { return lang; }
}
function refreshObservers(): void {
  nativeRequest++;
  nativeEpoch++;
  unavailable.clear();
  observers.forEach((update) => update());
}
function listenForNativeChanges() {
  document.addEventListener("resume", refreshObservers);
  return readyListener ??= device.addListener("ready", refreshObservers).catch(() => undefined);
}

async function findNativeVoice(lang: string): Promise<SpeechSynthesisVoice | null> {
  try {
    const [requested] = Intl.getCanonicalLocales(lang);
    const language = languageKey(requested);
    const { voices } = await device.voices({ lang: language === "sv" ? swedishTag : requested });
    const matching = voices.filter((voice) => languageKey(voice.lang) === language);
    const voice = language === "sv"
      ? preferredSwedishVoice(matching) ?? matching[0]
      : matching.find((v) => v.lang === requested) ?? matching.find((v) => v.lang === preferredTags[language]) ?? matching[0];
    return voice ? { ...voice, voiceURI: voice.name, localService: true, default: false } : null;
  } catch { return null; }
}

export function observeVoice(
  lang: string,
  onVoice: (voice: SpeechSynthesisVoice | null) => void,
  options?: { localOnly?: boolean },
) {
  if (!enabled()) return;
  if (!isAndroidSpeech()) return observeBrowserVoice(lang, onVoice, isIosApp() ? { ...options, localOnly: true } : options);
  return observeAndroidVoice(lang, onVoice, true);
}

export function observeAndroidVoice(lang: string, onVoice: (voice: SpeechSynthesisVoice | null) => void, playback = false) {
  const listening = listenForNativeChanges();
  const language = languageKey(lang);
  let revision = 0;
  const update = (changed?: string): void => {
    if (changed !== undefined && (changed !== language || !playback)) return;
    const request = ++revision;
    const blocked = playback && unavailable.has(language);
    if (playback && (changed === undefined || blocked)) onVoice(null);
    if (!blocked) void listening.then(() => findNativeVoice(lang)).then((voice) => {
      if (request === revision) onVoice(voice);
    });
  };
  observers.add(update);
  update(playback ? language : undefined);
  return () => { revision++; observers.delete(update); };
}

export function canSpeak(voice: SpeechSynthesisVoice | null): boolean {
  return voice !== null && enabled() && (isAndroidSpeech() ? !unavailable.has(languageKey(voice.lang)) : browserSpeech() !== null);
}

export function speak(text: string, voice: SpeechSynthesisVoice | string | null): void | Promise<void> {
  if (!enabled() || voice === null) return;
  if (isAndroidSpeech()) return speakNative(text, voice);
  speakBrowser(text, voice);
}

async function speakNative(text: string, voice: SpeechSynthesisVoice | string): Promise<void> {
  const endSound = beginWordSound();
  const language = languageKey(typeof voice === "string" ? voice : voice.lang);
  if (unavailable.has(language)) {
    endSound();
    return;
  }
  const request = ++nativeRequest;
  const epoch = nativeEpoch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    document.addEventListener("resume", refreshObservers);
    const selected = typeof voice === "string" ? await findNativeVoice(voice) : voice;
    if (!selected || request !== nativeRequest || !enabled()) return;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Native speech timed out")), 5_000);
    });
    await Promise.race([timeout, device.speak({ text: cleanSpeechText(text), lang: selected.lang, voiceName: selected.name })]);
  } catch (error) {
    if (request !== nativeRequest || epoch !== nativeEpoch) return;
    if (error instanceof Error && ["busy", "interrupted"].includes(error.message)) return;
    unavailable.add(language);
    if (!logged.has(language)) {
      logged.add(language);
      console.warn("Android text-to-speech is temporarily unavailable.");
    }
    observers.forEach((update) => update(language));
  } finally {
    clearTimeout(timer);
    endSound();
  }
}
export async function stop(): Promise<void> {
  nativeRequest++;
  nativeEpoch++;
  try {
    if (isAndroidSpeech()) await device.stop();
    else browserSpeech()?.cancel();
  } catch { /* Stopping an unavailable engine is a no-op. */ }
}

/** Only the iPhone app ends a card's word when the card goes; Android and the website let it finish. */
export function stopOnLeaving(): void {
  if (isIosApp()) void stop();
}

export async function installVoice(): Promise<boolean> {
  if (!isAndroidSpeech()) return false;
  try { return (await device.installVoice()).opened; } catch { return false; }
}
