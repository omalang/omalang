import { PRODUCT, type ProductConfig } from "../product";
import { isReaderEnabled } from "./flag";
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

export function admittedReaderLanguages(product: ProductConfig = PRODUCT): readonly Lang[] {
  return product.id === "omalang"
    ? READER_LANGUAGES.filter((lang) => product.languageAllowlist.includes(lang))
    : READER_LANGUAGES;
}

export function isReaderAvailable(product: ProductConfig = PRODUCT): boolean {
  return isReaderEnabled() && admittedReaderLanguages(product).length > 0;
}

export function admitsReaderLanguage(lang: string): boolean {
  return PRODUCT.id !== "omalang" ||
    (isReaderLang(lang) && PRODUCT.languageAllowlist.includes(lang));
}
