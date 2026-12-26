import { devMarkOn } from "./devMark";
import { PRODUCT } from "./product";
import type { LanguageCode } from "./productConfig";
import { GRAMMAR_CATALOG_POINTER_PATH } from "./grammarPointerRegistry";

export { GRAMMAR_CATALOG_POINTER_PATH };

/**
 * Languages the build knows have no grammar yet: their shipped eligibility
 * names no release (release_id null). The grammar route says so even
 * offline. A language in the pointer registry counts as published whatever this says;
 * an unlisted language not named here keeps the offline state
 * (grammarReleaseGate.test.ts checks both).
 */
export const GRAMMAR_UNPUBLISHED_LANGUAGES: ReadonlySet<LanguageCode> = new Set<LanguageCode>(["sv"]);

export function omalangDevGrammar(): boolean {
  return PRODUCT.id === "omalang" && devMarkOn();
}

/** The stage verifies the signed releases before the Omalang DEV build serves them. */
export function resolveGrammarPublication(language: string): {
  pointerPath?: string;
  snapshotPath?: string;
  unpublished: boolean;
} {
  const snapshotPath = "grammar/catalog.pointer.json";
  if (omalangDevGrammar()) {
    if (!PRODUCT.languageAllowlist.includes(language)) return { unpublished: true };
    return { pointerPath: `/content/${language}/${snapshotPath}`, snapshotPath, unpublished: false };
  }
  const code = language as LanguageCode;
  const pointerPath = Object.hasOwn(GRAMMAR_CATALOG_POINTER_PATH, code) ? GRAMMAR_CATALOG_POINTER_PATH[code] : undefined;
  return { pointerPath, snapshotPath, unpublished: pointerPath === undefined && GRAMMAR_UNPUBLISHED_LANGUAGES.has(code) };
}
