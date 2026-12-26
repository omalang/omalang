// Settings uses keyed English copy. Keep the same keys for the eight beta locales.
const english = {
  mediaReady: "Audio support is ready.",
  mediaLimited: "Some audio support is missing.",
  missingVoice: "No {language} voice on this device.",
  installVoice: "Install voice",
};

const copyByLocale: Record<string, typeof english> = {
  en: english,
  fi: english,
  sv: english,
  ru: english,
  uk: english,
  de: english,
  es: english,
  fr: english,
  it: english,
};

export function settingsAudioCopy(locale: string) {
  const language = locale.toLowerCase().split("-")[0];
  return Object.hasOwn(copyByLocale, language) ? copyByLocale[language] : english;
}
