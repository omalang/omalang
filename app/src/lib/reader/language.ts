import { getStoredLanguage } from "../content";
import type { Lang } from "./types";

/** Human labels for the two Reader-supported languages. */
export const READER_LANGUAGE_NAMES: Readonly<Record<Lang, string>> = {
  fi: "Finnish",
  sv: "Swedish",
};

export const READER_LANGUAGES: readonly Lang[] = ["fi", "sv"];

export function isReaderLang(value: string): value is Lang {
  return value === "fi" || value === "sv";
}

/**
 * A section's language as a word, for the shelf and the word panel.
 *
 * Takes a plain string because a payload's `lang` is whatever was built into
 * it, and an unrecognised code passes through rather than becoming "undefined"
 * in the middle of a sentence about the reader's own knowledge.
 */
export function languageName(lang: string): string {
  return isReaderLang(lang) ? READER_LANGUAGE_NAMES[lang] : lang;
}

/**
 * Default import language: the app's active language when it is fi/sv,
 * otherwise Finnish. The Reader only supports fi/sv (plan §1), while Lab's
 * allowlist also carries ru/de — those fall back to fi and remain switchable
 * at import.
 */
export function defaultReaderLanguage(): Lang {
  const stored = getStoredLanguage();
  return isReaderLang(stored) ? stored : "fi";
}
