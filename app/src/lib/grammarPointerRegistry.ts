import type { LanguageCode } from "./productConfig";

/**
 * Production pointer per language. Fetched first, then the release receipt.
 * A language is listed only while its shipped grammar eligibility names a
 * release (grammarReleaseGate.test.ts checks it); an unlisted language reads
 * as no catalogue without a request. Swedish is not listed: its shipped
 * eligibility names no release (release_id null), so it is named in grammarPublication.
 */
export const GRAMMAR_CATALOG_POINTER_PATH: Partial<Record<LanguageCode, string>> = {
  fi: "/content/fi/grammar/catalog.pointer.json",
};
