"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cleanSpeechText } from "@/lib/audio/browserSpeech";
import { canSpeak, observeVoice, speak, stop } from "@/lib/audio/deviceSpeech";
import { isReaderLang } from "@/lib/reader/language";
import type { WordInterpretation, WordPanelModel } from "@/lib/reader/wordPanel";
import { SoundIcon } from "./lakelandIcons";
import { isHearWordKey, TEXT_FIELD_SELECTOR } from "./readerKeyboard";

type Voice = SpeechSynthesisVoice | null;

/** Discovery lives on the reading surface, across lookups of different words. */
export function useLocalReaderVoice(lang: string, active: boolean): Voice {
  const [result, setResult] = useState<{ lang: string; voice: Voice } | null>(null);
  useLayoutEffect(() => {
    setResult(null);
    if (!active || !isReaderLang(lang)) return;
    let current = true;
    const unsubscribe = observeVoice(lang, voice => {
      if (current) setResult({ lang, voice });
    }, { localOnly: true });
    return () => {
      current = false;
      unsubscribe?.();
    };
  }, [lang, active]);
  return active && isReaderLang(lang) && result?.lang === lang ? result.voice : null;
}

function canPlay(lang: string, text: string, voice: Voice): voice is SpeechSynthesisVoice {
  return isReaderLang(lang) && cleanSpeechText(text).length > 0
    && voice?.localService === true && canSpeak(voice);
}

/** Playback belongs to the keyed word, independently of voice-list updates. */
export function useReaderListen(lang: string, surface: string, voice: Voice) {
  const spokenRef = useRef(false);
  useLayoutEffect(() => () => {
    if (spokenRef.current) {
      spokenRef.current = false;
      void stop();
    }
  }, [lang, surface]);

  if (!canPlay(lang, surface, voice)) return null;
  return () => {
    if (!canPlay(lang, surface, voice)) return;
    spokenRef.current = true;
    void speak(surface, voice);
  };
}

/**
 * `h` says a word of the passage. `wordFor` names it from what has the focus,
 * or gives null when there is none. The sound stops when `opened` (the word
 * whose panel is open) changes, as the panel's own buttons do.
 */
export function useHearWordKey(
  lang: string,
  voice: Voice,
  opened: number | null,
  wordFor: (target: Element | null) => string | null,
) {
  const spokenRef = useRef(false);
  useLayoutEffect(() => () => {
    if (spokenRef.current) {
      spokenRef.current = false;
      void stop();
    }
  }, [lang, opened]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isHearWordKey(event)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(TEXT_FIELD_SELECTOR)) return;
      // A modal over the page (the report sheet) has the keyboard to itself.
      if (document.querySelector("dialog[open], [role='dialog'][aria-modal='true']")) return;
      const word = wordFor(target);
      if (word === null || !canPlay(lang, word, voice)) return;
      spokenRef.current = true;
      void speak(word, voice);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lang, voice, wordFor]);
}

/**
 * The dictionary forms worth hearing beside the word in the text: the settled
 * headword, or the compound parts the reader chose, and only when they differ
 * from the word itself. An open choice gives none.
 */
export function dictionaryForms(
  lang: string,
  model: Pick<WordPanelModel, "surface" | "headword" | "meaning">,
  interpretation: WordInterpretation,
): string[] {
  const forms = model.meaning.kind === "compound"
    ? Object.values(interpretation.parts ?? {}).map((part) => part.lemma)
    : model.headword ? [model.headword] : [];
  const plain = (text: string) => cleanSpeechText(text).normalize("NFC").toLocaleLowerCase(lang);
  return [...new Set(forms)].filter((form) => plain(form) !== plain(model.surface));
}

export function ReaderListen({ lang, surface, voice, dictionary = false, shortcut }: {
  lang: string;
  surface: string;
  voice: Voice;
  /** `surface` is a dictionary form: the button names it. */
  dictionary?: boolean;
  /** The key that does the same, for assistive technology. */
  shortcut?: string;
}) {
  const listen = useReaderListen(lang, surface, voice);
  if (!listen) return null;
  return (
    <button
      type="button"
      data-reader-listen={dictionary ? "dictionary" : ""}
      aria-keyshortcuts={shortcut}
      className="my-1 inline-flex min-h-[44px] min-w-[44px] max-w-full items-center gap-2 rounded-(--c-radius-control) border-(length:--c-border-control) border-(--t-border-strong) bg-(--t-surface) px-3.5 text-left text-sm leading-[1.125rem] font-bold [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2"
      onClick={listen}
    >
      <SoundIcon className="h-[18px] w-[18px] shrink-0" />
      <span className="min-w-0">{dictionary ? <>Listen to “<span lang={lang}>{surface}</span>”</> : "Listen"}</span>
    </button>
  );
}
