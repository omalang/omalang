// @ts-check
// The one fixed empty grammar release a course without a Grammar page is released with.
import { courseRow } from "./courseLanguages.mjs";

/** @param {unknown} a @param {unknown} b */
function same(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = /** @type {Record<string, unknown>} */ (a);
  const right = /** @type {Record<string, unknown>} */ (b);
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !same(left[key], right[key])) return false;
  }
  return true;
}

/** @param {string} language @param {string} releaseId */
function releaseName(language, releaseId) {
  const escaped = language.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^launch-${escaped}-[0-9a-f]{12}$`).test(releaseId);
}

/**
 * The catalogue and receipt of the empty grammar release, or null unless the
 * language's course row says it has no Grammar page.
 * @param {string} language @param {string} releaseId
 */
export function emptyGrammarDocuments(language, releaseId) {
  if (courseRow(language)?.grammarPage !== false) return null;
  return {
    catalogue: {
      card_links: {},
      compiler_warnings: [],
      concepts: [],
      exercise_instances: {},
      fixture: false,
      language,
      lessons: [],
      note: "This course has no grammar lessons yet.",
      release: releaseId,
      schema_version: 1,
      sentences: {},
      supplied_chunks: [],
    },
    receipt: {
      aggregate_counts: {
        concepts: 0,
        exercise_instances: 0,
        lessons: 0,
        sentences: 0,
        supplied_chunks: 0,
      },
      compiler_version: "empty-grammar-v1",
      language,
      release_id: releaseId,
      schema_version: 1,
      source_hashes: {},
      typed_verdicts: [],
    },
  };
}

/**
 * True only when the documents exist for the language, the release name is
 * well formed and both documents are deeply equal to them (same keys, values
 * by Object.is).
 * @param {string} language @param {string} releaseId @param {unknown} catalogue @param {unknown} receipt
 */
export function isEmptyGrammar(language, releaseId, catalogue, receipt) {
  if (typeof releaseId !== "string" || !releaseName(language, releaseId)) return false;
  const documents = emptyGrammarDocuments(language, releaseId);
  if (!documents) return false;
  return same(catalogue, documents.catalogue) && same(receipt, documents.receipt);
}
