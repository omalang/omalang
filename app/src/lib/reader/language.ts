import { getStoredLanguage } from "../content";
import { PRODUCT } from "../product";
import type { Lang } from "./types";
import { admitsReaderLanguage, isReaderLang, READER_LANGUAGE_NAMES } from "./availability";
export * from "./availability";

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
 * Use the active course if it supports Reader. Omalang otherwise requires
 * the learner to choose an admitted import language explicitly.
 */
export function defaultReaderLanguage(): Lang | null {
  const stored = getStoredLanguage();
  if (isReaderLang(stored) && admitsReaderLanguage(stored)) return stored;
  return PRODUCT.id === "omalang" ? null : "fi";
}
