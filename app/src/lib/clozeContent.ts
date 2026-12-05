/**
 * Independent loader for the immutable cloze content lane.
 *
 * The manifest is always rechecked. Immutable artifacts are shared by
 * language and digest, and rejected artifact promises are removed so a later
 * request can recover without falling back to an ordinary course pack.
 */

import type { LanguageCode } from "./content";

// Maximum number of alternate answers accepted by the loader for one gap.
export const MAX_ALTERNATIVES_PER_GAP = 6;

export interface ClozeLearningItem {
  lang: string;
  nid: string;
}

export interface ClozeToken {
  token_index: number;
  display_surface: string;
  normalized_surface: string;
  char_start: number;
  char_end: number;
  whitespace_after: string;
  token_kind: string;
  requires_card: boolean;
  exemption_id: string | null;
}

export interface ClozeSentence {
  sentence_id: string;
  sentence_revision_id: string;
  source_sentence_id: string;
  display_text: string;
  english_text: string;
  grade: string;
  spoken_text: string | null;
  variety: "unknown" | "neutral" | "sv-FI" | "sv-SE" | "other";
  tokens: ClozeToken[];
  required_card_ids: string[];
  rights_record_id: string;
}

export interface ClozeOccurrence {
  occurrence_id: string;
  /** Revision-free scheduling identity for this (sentence, blank) exercise.
   *  Optional because packs published before the cloze scheduling lane predate
   *  the field; those packs keep working with attempt evidence only. */
  cloze_item_key?: string;
  sentence_id: string;
  sentence_revision_id: string;
  span: {
    token_start: number;
    token_end: number;
  };
  learning_item: ClozeLearningItem;
  lemma: string;
  surface_form: string;
  accepted_answers: string[];
  optional_affix_variants?: string[];
  /** also_ok: other words that fit the gap; correct, but feedback names the target. At most MAX_ALTERNATIVES_PER_GAP (6). */
  alternative_answers?: string[];
  diagnostic_forms: string[];
  morphology: Record<string, string | string[]>;
}

export interface ClozePack {
  schema_version: 2;
  version: string;
  language: string;
  course_content_version: string;
  course_inventory_sha256: string;
  build_inputs: Record<string, string>;
  source_releases: string[];
  sentences: ClozeSentence[];
  occurrences: ClozeOccurrence[];
}

/** Phase 5 owns the record fields; Phase 6 only pins language and version. */
export interface ClozeAttributionFile {
  version: string;
  language: string;
  [key: string]: unknown;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/;
const SENTENCE_ID_PATTERN = /^sent[_][A-Za-z0-9._:-]+$/;
const SENTENCE_REVISION_ID_PATTERN = /^srev_[A-Za-z0-9._:-]+$/;
const OCCURRENCE_ID_PATTERN = /^occ_[A-Za-z0-9._:-]+$/;
const CLOZE_ITEM_KEY_PATTERN = /^clz_[A-Za-z0-9._:-]+$/;
const RIGHTS_ID_PATTERN = /^rights_[A-Za-z0-9._:-]+$/;

// Values are promises so concurrent callers share parse and validation work.
const packCache = new Map<string, Promise<ClozePack>>();
const attributionCache = new Map<string, Promise<ClozeAttributionFile>>();
const availabilityCache = new Map<LanguageCode, Promise<boolean>>();

function cacheKey(language: string, digest: string): string {
  return `${language}:${digest}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(label: string, detail: string): never {
  throw new Error(`Invalid ${label}: ${detail}`);
}

function assertExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string
): void {
  const actual = Object.keys(value).sort();
  const allowed = [...expected].sort();
  if (
    actual.length !== allowed.length ||
    actual.some((key, index) => key !== allowed[index])
  ) {
    fail(label, "unexpected or missing fields");
  }
}

function assertString(
  value: unknown,
  label: string,
  options: { max?: number; pattern?: RegExp } = {}
): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    (options.max !== undefined && value.length > options.max) ||
    (options.pattern !== undefined && !options.pattern.test(value))
  ) {
    fail(label, "expected a valid nonempty string");
  }
}

function assertInteger(
  value: unknown,
  minimum: number,
  label: string
): asserts value is number {
  if (!Number.isInteger(value) || (value as number) < minimum) {
    fail(label, `expected an integer >= ${minimum}`);
  }
}

function assertUniqueStrings(
  value: unknown,
  label: string,
  minimum: number
): asserts value is string[] {
  if (!Array.isArray(value) || value.length < minimum) {
    fail(label, `expected at least ${minimum} string values`);
  }
  value.forEach((item, index) =>
    assertString(item, `${label}[${index}]`)
  );
  if (new Set(value).size !== value.length) {
    fail(label, "expected unique values");
  }
}

function validateLearningItem(value: unknown, label: string): ClozeLearningItem {
  if (!isRecord(value)) fail(label, "expected an object");
  assertExactKeys(value, ["lang", "nid"], label);
  assertString(value.lang, `${label}.lang`, {
    max: 32,
    pattern: LANGUAGE_PATTERN,
  });
  assertString(value.nid, `${label}.nid`, { max: 256 });
  return value as unknown as ClozeLearningItem;
}

function validateToken(value: unknown, label: string): ClozeToken {
  if (!isRecord(value)) fail(label, "expected an object");
  assertExactKeys(
    value,
    [
      "token_index",
      "display_surface",
      "normalized_surface",
      "char_start",
      "char_end",
      "whitespace_after",
      "token_kind",
      "requires_card",
      "exemption_id",
    ],
    label
  );
  assertInteger(value.token_index, 0, `${label}.token_index`);
  assertString(value.display_surface, `${label}.display_surface`);
  assertString(value.normalized_surface, `${label}.normalized_surface`);
  assertInteger(value.char_start, 0, `${label}.char_start`);
  assertInteger(value.char_end, 1, `${label}.char_end`);
  if (value.char_end <= value.char_start) {
    fail(label, "character offsets must be a nonempty half-open range");
  }
  if (typeof value.whitespace_after !== "string") {
    fail(`${label}.whitespace_after`, "expected a string");
  }
  if (typeof value.requires_card !== "boolean") fail("requires_card", "boolean");
  if (value.exemption_id !== null && typeof value.exemption_id !== "string") fail("exemption_id", "string or null");
  assertString(value.token_kind, `${label}.token_kind`);
  return value as unknown as ClozeToken;
}

function validateSentence(value: unknown, label: string): ClozeSentence {
  if (!isRecord(value)) fail(label, "expected an object");
  assertExactKeys(
    value,
    [
      "sentence_id",
      "sentence_revision_id",
      "source_sentence_id",
      "display_text",
      "english_text",
      "grade",
      "spoken_text",
      "variety",
      "tokens",
      "required_card_ids",
      "rights_record_id",
    ],
    label
  );
  assertString(value.sentence_id, `${label}.sentence_id`, {
    max: 256,
    pattern: SENTENCE_ID_PATTERN,
  });
  assertString(value.sentence_revision_id, `${label}.sentence_revision_id`, {
    max: 256,
    pattern: SENTENCE_REVISION_ID_PATTERN,
  });
  assertString(value.source_sentence_id, label+".source_sentence_id");
  assertString(value.display_text, `${label}.display_text`);
  assertString(value.english_text, label+".english_text");
  assertString(value.grade, label+".grade");
  if (value.spoken_text !== null && typeof value.spoken_text !== "string") {
    fail(`${label}.spoken_text`, "expected a string or null");
  }
  if (
    value.variety !== "unknown" &&
    value.variety !== "neutral" &&
    value.variety !== "sv-FI" &&
    value.variety !== "sv-SE" &&
    value.variety !== "other"
  ) {
    fail(`${label}.variety`, "expected a supported variety");
  }
  if (!Array.isArray(value.tokens) || value.tokens.length === 0) {
    fail(`${label}.tokens`, "expected at least one token");
  }
  value.tokens.forEach((token, index) =>
    validateToken(token, `${label}.tokens[${index}]`)
  );
  const rebuilt = (value.tokens).map((tok) => String(tok.display_surface)+String(tok.whitespace_after)).join("");
  if (rebuilt !== value.display_text) fail(label, "tokens do not reconstruct display_text");
  assertUniqueStrings(value.required_card_ids, label+".required_card_ids", 1);
  assertString(value.rights_record_id, `${label}.rights_record_id`, {
    max: 256,
    pattern: RIGHTS_ID_PATTERN,
  });
  return value as unknown as ClozeSentence;
}

function validateMorphology(
  value: unknown,
  label: string
): Record<string, string | string[]> {
  if (!isRecord(value)) fail(label, "expected an object");
  for (const [key, item] of Object.entries(value)) {
    assertString(key, `${label} property name`);
    if (typeof item === "string") {
      assertString(item, `${label}.${key}`);
      continue;
    }
    assertUniqueStrings(item, `${label}.${key}`, 1);
  }
  return value as Record<string, string | string[]>;
}

function validateOccurrence(value: unknown, label: string): ClozeOccurrence {
  if (!isRecord(value)) fail(label, "expected an object");
  assertExactKeys(
    value,
    [
      "occurrence_id",
      "sentence_id",
      "sentence_revision_id",
      "span",
      "learning_item",
      "lemma",
      "surface_form",
      "accepted_answers",
      ...("optional_affix_variants" in value ? ["optional_affix_variants"] : []),
      ...("alternative_answers" in value ? ["alternative_answers"] : []),
      ...("cloze_item_key" in value ? ["cloze_item_key"] : []),
      "diagnostic_forms",
      "morphology",
    ],
    label
  );
  assertString(value.occurrence_id, `${label}.occurrence_id`, {
    max: 256,
    pattern: OCCURRENCE_ID_PATTERN,
  });
  if ("cloze_item_key" in value) {
    assertString(value.cloze_item_key, `${label}.cloze_item_key`, {
      max: 256,
      pattern: CLOZE_ITEM_KEY_PATTERN,
    });
  }
  assertString(value.sentence_id, `${label}.sentence_id`, {
    max: 256,
    pattern: SENTENCE_ID_PATTERN,
  });
  assertString(value.sentence_revision_id, `${label}.sentence_revision_id`, {
    max: 256,
    pattern: SENTENCE_REVISION_ID_PATTERN,
  });
  if (!isRecord(value.span)) fail(`${label}.span`, "expected an object");
  assertExactKeys(value.span, ["token_start", "token_end"], `${label}.span`);
  assertInteger(value.span.token_start, 0, `${label}.span.token_start`);
  assertInteger(value.span.token_end, 1, `${label}.span.token_end`);
  if (value.span.token_end <= value.span.token_start) {
    fail(`${label}.span`, "token_end must be greater than token_start");
  }
  validateLearningItem(value.learning_item, `${label}.learning_item`);
  assertString(value.lemma, `${label}.lemma`, { max: 256 });
  assertString(value.surface_form, `${label}.surface_form`);
  assertUniqueStrings(value.accepted_answers, `${label}.accepted_answers`, 1);
  if ("optional_affix_variants" in value) {
    assertUniqueStrings(
      value.optional_affix_variants,
      `${label}.optional_affix_variants`,
      0
    );
    // The field marks provenance; it must never widen what is accepted.
    const accepted = new Set(value.accepted_answers);
    if (value.optional_affix_variants.some((form) => !accepted.has(form))) {
      fail(
        `${label}.optional_affix_variants`,
        "expected a subset of accepted_answers"
      );
    }
  }
  assertUniqueStrings(value.diagnostic_forms, `${label}.diagnostic_forms`, 0);
  if ("alternative_answers" in value) {
    assertUniqueStrings(
      value.alternative_answers,
      `${label}.alternative_answers`,
      1
    );
    if (value.alternative_answers.length > MAX_ALTERNATIVES_PER_GAP) {
      fail(
        `${label}.alternative_answers`,
        `expected at most ${MAX_ALTERNATIVES_PER_GAP} entries`
      );
    }
    // An alternative must add a word, not restate one the pack already has.
    const taken = new Set(
      [
        value.surface_form,
        ...value.accepted_answers,
        ...value.diagnostic_forms,
      ].map((form) => String(form).trim().toLocaleLowerCase())
    );
    if (
      value.alternative_answers.some((alternative) =>
        taken.has(alternative.trim().toLocaleLowerCase())
      )
    ) {
      fail(
        `${label}.alternative_answers`,
        "must not repeat the surface form, an accepted answer or a diagnostic form"
      );
    }
  }
  validateMorphology(value.morphology, `${label}.morphology`);
  return value as unknown as ClozeOccurrence;
}

function validatePack(
  value: unknown,
  language: string,
  digest: string
): ClozePack {
  const label = `cloze pack for ${language}`;
  if (!isRecord(value)) fail(label, "expected an object");
  assertExactKeys(
    value,
    [
      "schema_version",
      "version",
      "language",
      "course_content_version",
      "course_inventory_sha256",
      "build_inputs",
      "source_releases",
      "sentences",
      "occurrences",
    ],
    label
  );
  if (value.schema_version !== 2) fail(label, "schema_version must be 2");
  assertString(value.version, `${label}.version`, { pattern: SHA256_PATTERN });
  if (value.version !== digest) {
    throw new Error(`Cloze pack for ${language} does not match manifest digest`);
  }
  assertString(value.language, `${label}.language`, {
    max: 32,
    pattern: LANGUAGE_PATTERN,
  });
  if (value.language !== language) {
    fail(label, "language does not match request");
  }
  assertString(value.course_content_version, `${label}.course_content_version`);
  assertString(value.course_inventory_sha256, `${label}.course_inventory_sha256`, {
    pattern: SHA256_PATTERN,
  });
  if (!isRecord(value.build_inputs)) fail(label, "build_inputs");
  assertUniqueStrings(value.source_releases, `${label}.source_releases`, 0);
  value.source_releases.forEach((release, index) => {
    if (release.length > 256) fail(`${label}.source_releases[${index}]`, "too long");
  });
  if (!Array.isArray(value.sentences)) {
    fail(`${label}.sentences`, "expected an array");
  }
  const sentences = value.sentences.map((sentence, index) =>
    validateSentence(sentence, `${label}.sentences[${index}]`)
  );
  const sentenceByRevision = new Map(
    sentences.map((sentence) => [
      `${sentence.sentence_id}\u0000${sentence.sentence_revision_id}`,
      sentence,
    ])
  );
  if (sentenceByRevision.size !== sentences.length) {
    fail(`${label}.sentences`, "duplicate sentence revision");
  }
  if (!Array.isArray(value.occurrences)) {
    fail(`${label}.occurrences`, "expected an array");
  }
  const occurrenceIds = new Set<string>();
  value.occurrences.forEach((rawOccurrence, index) => {
    const occurrence = validateOccurrence(
      rawOccurrence,
      `${label}.occurrences[${index}]`
    );
    if (occurrenceIds.has(occurrence.occurrence_id)) {
      fail(`${label}.occurrences`, "duplicate occurrence id");
    }
    occurrenceIds.add(occurrence.occurrence_id);
    const linkedSentence = sentenceByRevision.get(
      `${occurrence.sentence_id}\u0000${occurrence.sentence_revision_id}`
    );
    if (!linkedSentence) {
      fail(`${label}.occurrences[${index}]`, "orphaned sentence revision");
    }
    if (occurrence.span.token_end > linkedSentence.tokens.length) {
      fail(`${label}.occurrences[${index}].span`, "outside sentence tokens");
    }
    if (occurrence.learning_item.lang !== language) {
      fail(`${label}.occurrences[${index}].learning_item`, "wrong language");
    }
  });
  return value as unknown as ClozePack;
}

function validateLanguage(language: string): void {
  if (!LANGUAGE_PATTERN.test(language) || language.length > 32) {
    throw new Error(`Invalid cloze language: ${language}`);
  }
}

function validateDigest(digest: string, label: string): void {
  if (!SHA256_PATTERN.test(digest)) {
    throw new Error(`Invalid ${label} digest`);
  }
}

/** Test/support hook; immutable artifacts are safe to refetch. */
export function clearClozeContentCaches(): void {
  packCache.clear();
  attributionCache.clear();
  availabilityCache.clear();
}

/**
 * Check whether the static cloze lane exists for a course.
 *
 * Availability is cached for the lifetime of the page. Any request, parsing,
 * or validation failure is treated as unavailable so callers never advertise
 * a cloze lane whose manifest cannot be trusted.
 */
export function probeClozeAvailability(
  language: LanguageCode
): Promise<boolean> {
  const existing = availabilityCache.get(language);
  if (existing) return existing;

  const promise = (async () => {
    try {
      validateLanguage(language);
      const response = await fetch(`/cloze/${language}/manifest.json`, {
        cache: "no-store",
      });
      if (!response.ok) return false;
      const manifest = (await response.json()) as unknown;
      if (!isRecord(manifest) || manifest.schema_version !== 2 || typeof manifest.version !== "string") {
        return false;
      }
      validateDigest(manifest.version, "cloze manifest");
      return true;
    } catch {
      return false;
    }
  })();
  availabilityCache.set(language, promise);
  return promise;
}

/** Resolve the current manifest, then reuse its immutable pack by digest. */
export async function loadClozePack(language: string): Promise<ClozePack> {
  validateLanguage(language);
  const manifestResponse = await fetch(`/cloze/${language}/manifest.json`, {
    cache: "no-store",
  });
  if (!manifestResponse.ok) {
    throw new Error(
      `Failed to load cloze manifest for ${language}: ${manifestResponse.status}`
    );
  }
  const manifest = (await manifestResponse.json()) as unknown;
  if (!isRecord(manifest) || typeof manifest.version !== "string") {
    throw new Error(`Invalid cloze manifest for ${language}`);
  }
  try {
    validateDigest(manifest.version, "cloze manifest");
  } catch {
    throw new Error(`Invalid cloze manifest for ${language}`);
  }

  const digest = manifest.version;
  const key = cacheKey(language, digest);
  const existing = packCache.get(key);
  if (existing) return existing;

  const promise = fetch(`/cloze/${language}/pack.${digest}.json`)
    .then((response) => {
      if (!response.ok) {
        throw new Error(
          `Failed to load cloze pack for ${language}: ${response.status}`
        );
      }
      return response.json() as Promise<unknown>;
    })
    .then((value) => validatePack(value, language, digest))
    .catch((error) => {
      if (packCache.get(key) === promise) packCache.delete(key);
      throw error;
    });
  packCache.set(key, promise);
  return promise;
}

/** Load attribution only for the exact pack version being displayed. */
export function loadClozeAttributions(
  language: string,
  digest: string
): Promise<ClozeAttributionFile> {
  validateLanguage(language);
  validateDigest(digest, "cloze attribution");
  const key = cacheKey(language, digest);
  const existing = attributionCache.get(key);
  if (existing) return existing;

  const promise = fetch(`/cloze/${language}/attributions.${digest}.json`)
    .then((response) => {
      if (!response.ok) {
        throw new Error(
          `Failed to load cloze attributions for ${language}: ${response.status}`
        );
      }
      return response.json() as Promise<unknown>;
    })
    .then((value) => {
      if (!isRecord(value)) {
        fail(`cloze attributions for ${language}`, "expected an object");
      }
      if (value.version !== digest || value.language !== language) {
        fail(
          `cloze attributions for ${language}`,
          "language or version does not match the requested pack"
        );
      }
      return value as ClozeAttributionFile;
    })
    .catch((error) => {
      if (attributionCache.get(key) === promise) attributionCache.delete(key);
      throw error;
    });
  attributionCache.set(key, promise);
  return promise;
}
