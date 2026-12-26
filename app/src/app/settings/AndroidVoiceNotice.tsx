import { useEffect, useState } from "react";
import { LANGUAGE_NAMES, PRODUCT_LANGUAGES, type LanguageCode } from "@/lib/content";
import { installVoice, isAndroidSpeech, observeAndroidVoice } from "@/lib/audio/deviceSpeech";
import { loadEventLog } from "@/lib/events";
import { OMALANG_LANGUAGE_ALLOWLIST } from "@/lib/productConfig";
import { settingsAudioCopy } from "./audioCopy";

type RowStyle = { noteClass: string; buttonClass: string };

export function AndroidVoiceNotice({ language, ...style }: RowStyle & { language: LanguageCode | null }) {
  const [languages, setLanguages] = useState<LanguageCode[]>([]);
  useEffect(() => {
    if (!language || !isAndroidSpeech()) return;
    let active = true;
    const studied = new Set<string>([language]);
    const update = () => setLanguages(PRODUCT_LANGUAGES.filter(
      (lang) => studied.has(lang) && OMALANG_LANGUAGE_ALLOWLIST.some((beta) => beta === lang),
    ));
    update();
    void loadEventLog().then(({ reviews, attempts, markKnown, grammarAttempts, lessonReached }) => {
      if (!active) return;
      for (const events of [reviews, attempts, markKnown, grammarAttempts, lessonReached]) {
        for (const event of events) {
          if (event.lang) studied.add(event.lang);
        }
      }
      update();
    }).catch(() => {});
    return () => { active = false; };
  }, [language]);

  return languages.map((lang) => <MissingVoiceRow key={lang} language={lang} {...style} />);
}

function MissingVoiceRow({ language, noteClass, buttonClass }: RowStyle & { language: LanguageCode }) {
  const [missing, setMissing] = useState(false);
  useEffect(() => observeAndroidVoice(language, (voice) => setMissing(voice === null)), [language]);
  if (!missing) return null;
  const copy = settingsAudioCopy(document.documentElement.lang);
  return (
    <p className={noteClass}>
      {copy.missingVoice.replace("{language}", LANGUAGE_NAMES[language])}{" "}
      <button type="button" className={buttonClass} onClick={() => void installVoice()}>
        {copy.installVoice}
      </button>
    </p>
  );
}
