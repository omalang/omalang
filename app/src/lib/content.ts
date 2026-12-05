/**
 * Loads same-origin lesson JSON. The manifest supplies the version used to fetch the lesson
 * index, member chunks and search records.
 */

import {
  assertProductLanguage,
  filterProductLanguages,
  getProductDefaultLanguage,
} from "./product";
import { accountOwnedStorageKey } from "./localNamespace";
import { localStore } from "./safeStorage";
import { recordCourseLanguage } from "./appearance/runtime";
import { persistCourseCardIds } from "./courseMembership";
import { pathRankPrefix } from "./clozeBootstrapRank";
import { courseChunkMap } from "./courseLocator";
import { applyDisplayOverrides, displayOverridesReady } from "./displayOverrides";

export type Pos = string;

export interface LessonMember {
  nid: string;
  en: string;
  target: string;
  pos: Pos;
  /**
   * Canonical coarse POS from the notion: noun/verb/adj/.
   *  Null/absent = undetermined. Shown as a card chip.
   */
  npos?: string | null;
  syns: string[];
  /** Optional register label for this card's meaning. */
  rg?: string | null;
  /**
   * Usage frames of THIS meaning, most common first, e.g.
   *  [{ text: "kukaan + negation", example: "Kukaan ei tullut." }].
   */
  fr?: UsageFrame[] | null;
  /** Explicit versioned identity fields; legacy bundles omit these. */
  notion_id?: string | null;
  realization_id?: string | null;
  concept_id?: string | null;
  source_template_id?: string | null;
  /**
   * (term-first): the taught term's enriched English
   *  definition — up to 3 senses joined by ";\n", each sense ≤3
   *  comma-separated clarifying synonyms. Absent until the language's
   *  definition wave has run; display falls back to `en`.
   */
  def?: string;
  /** optional author override for a short, fair recall prompt. */
  teaching_cue_en?: string;
  /** Two genders: e.g. "also das Barock" for a noun with two valid genders; absent otherwise. */
  gender_note_en?: string;
  /** Cloze diagnostic forms (brief r2): up to six common inflected forms of
   *  the lemma as [surface, slot]; read through clozeForms.memberDiagnosticForms.
   *  Absent on trees built before them. */
  df?: unknown;
  extras: Record<string, unknown>;
}

/**
 * display: the card's English side as sense lines.
 *  Def-less cards degrade to the single notion label.
 */
export function senseLines(
  member: Pick<LessonMember, "en"> & { def?: string }
): string[] {
  return member.def ? member.def.split(";\n") : [member.en];
}

/** Compact English form for MC option grids: sense 1 only. */
export function primarySense(
  member: Pick<LessonMember, "en"> & { def?: string }
): string {
  return senseLines(member)[0];
}

/** Short recall prompt: explicit override, primary sense, then notion label. */
export function teachingCue(
  member: Pick<LessonMember, "en"> & { def?: string; teaching_cue_en?: string }
): string {
  const override = member.teaching_cue_en?.trim();
  return override || primarySense(member);
}

/** Full lesson (meta + member cards). Sessions and cards consume this;
 *  it is assembled at session time from index meta + a chunk fetch. */
export interface Lesson {
  id: string;
  /** Full membership key on content.v1 ordinary lessons. */
  content_key?: string;
  title: string;
  theme: string;
  r: number;
  c: number;
  /**
   * canonical lesson placement mean. Legacy content stores this
   *  already-calculated value in `c`.
   */
  placement_mean?: number | null;
  order: number;
  seq: number;
  /** 1-based unit number (units of `unitSize` lessons). */
  unit?: number;
  provisional?: boolean;
  members: LessonMember[];
}

/** Members-lite triple from index.json: [nid, displayLemma, cardHash].
 *  displayLemma is the stress-marked display form (ru); cardHash is the
 *  8-hex FNV-1a fingerprint hash (see cardHash below) used by the lite
 *  reported-card filter so stats keep exact fingerprint semantics. */
export type MemberTriple = [nid: string, displayLemma: string, card: MemberCard];

/**
 * The third member-triple element:
 * - a string: the 8-hex card hash itself (legacy index format);
 * - a number: the card VARIANT of this nid in `member_format:
 *  "nid-lemma-variant"` indexes. Variants number a nid's distinct card
 *  fingerprints 0, 1, 2… within one index version, so (nid, variant) is as
 *  exact a key as (nid, hash). The hashes live in cardhash.<version>.json and
 *  are loaded only when a reported-card check needs them.
 */
export type MemberCard = string | number;

/** Index member formats this app reads. Absent = legacy [nid, lemma, hash]. */
export const MEMBER_FORMATS = ["nid-lemma-variant"] as const;

/** Stable in-memory key for one card of one nid, in either format. */
export function memberKey(triple: MemberTriple): string {
  return `${triple[0]}\u0000${triple[2]}`;
}

/** Precomputed lesson metadata. */
export interface LessonPedagogy {
  abstractness: number;
  difficulty: number;
  pin_tier?: 1 | 2 | 3 | 4 | 5 | null;
  course_opener?: boolean;
}

/** Index-era lesson meta: everything Path/Library/Home need, WITHOUT full
 *  member payloads — those live in the sub-unit chunk. */
export interface LessonMeta {
  id: string;
  /** Full membership key, required for ordinary lessons in content.v1 indexes. */
  content_key?: string;
  title: string;
  /** Optional one-line description of what the lesson helps the learner say. */
  purpose?: string | null;
  theme: string;
  r: number;
  /** Precomputed placement score. This required numeric field is retained for older lesson indexes. */
  c: number;
  /** Optional precomputed placement, priority and frequency scores. Each field can be absent or null. */
  placement_mean?: number | null;
  conceptual_priority?: number | null;
  pooled_frequency?: number | null;
  term_frequency?: number | null;
  /**
   * Optional display scores. cc is the lesson's conceptual complexity score. f is its term
   * frequency score on a 0 to 10 scale. The complexity badge can use c when these fields are
   * absent.
   */
  cc?: number | null;
  f?: number | null;
  order: number;
  seq: number;
  /** 1-based unit number (units of `unitSize` lessons). */
  unit: number;
  /** Zero-padded sub-unit id, e.g. "012a" — the chunk file this lesson's
   *  full members live in (chunks/<subunit>.json). */
  subunit: string;
  /**
   * tree layout: the lesson's tier within its sub-unit. The
   *  1-3-2-3-1 row shape hangs off this (tiers 1/5 = single full row,
   *  2/4 = three across, 3 = two across). Optional: pre-tier cached
   *  index.json simply renders the sub-unit as a flat stack.
   */
  tier?: 1 | 2 | 3 | 4 | 5;
  /** Optional precomputed lesson metadata carried by the index. */
  pedagogy?: LessonPedagogy;
  m: MemberTriple[];
}

/** Eager per-language index (public/content/<lang>/index.json). */
export interface ContentIndex {
  language: string;
  /** Absent on legacy trees; declared schemes require valid ordinary keys. */
  lesson_id_scheme?: "content.v1";
  lessonCount: number;
  /** Number of lessons in each unit. */
  unitSize: number;
  /** Number of units between milestone reviews. Defaults to five when absent. */
  milestoneEvery?: number;
  /** Content digest embedded in immutable index/chunk/search paths. */
  version: string;
  /** Member-triple format. Absent = legacy [nid, lemma, hash]. */
  member_format?: string;
  /** Optional search identity capability. The loader accepts explicit or fallback identity. */
  identity_capability?: string;
  /** Reader surface tie picks: normalizedSurface(surface) -> winning nid.
   *  Absent on older bundles; without a pick the compiled order stands. */
  surface_picks?: Record<string, string>;
  /** Legacy indexes may carry this; new deploys keep it in manifest.json. */
  generated?: string;
  /** Optional per-unit titles. The path can fall back to the root lesson's title. */
  units?: UnitTitle[];
  lessons: LessonMeta[];
  /**
   * Optional bonus lessons. They are separate from the main path and use the bonus chunk when
   * opened for study.
   */
  bonus?: LessonMeta[];
  /** Optional lessons available through search and the Library, separate from the main path. */
  supplemental?: LessonMeta[];
}

/** A display title for a unit in the lesson index. */
export interface UnitTitle {
  unit: number;
  title: string;
}

/** Lazy versioned sub-unit chunk:
 *  full member payloads keyed by lesson id. */
export interface ChunkFile {
  version: string;
  lessons: Record<string, LessonMember[]>;
  /** Optional word-class peers for multiple-choice questions when a chunk has few candidates in that class. */
  class_peers?: Record<string, LessonMember[]>;
}

/** Search corpus row: [nid, en, bareTarget, "syn|syn", lessonId, npos,
 *  displayLemma]. Curriculum order preserved — NEVER alphabetical. */
export type SearchRow = [string, string, string, string, string, string, string];

/** Text fields that participate in search. The compact display lemma may
 * carry a grammatical article while the bare lemma remains independently
 * searchable. */
export function searchableTerms(row: Readonly<SearchRow>): string[] {
  const [, english, bareTarget, serializedSynonyms, , , displayLemma] = row;
  return [
    english,
    bareTarget,
    ...(displayLemma && displayLemma !== bareTarget ? [displayLemma] : []),
    ...(serializedSynonyms ? serializedSynonyms.split("|") : []),
  ];
}

/** Lazy versioned search corpus. Loader only in
 *  this step — the search UI is built in a later step. */
export interface SearchFile {
  version: string;
  rows: SearchRow[];
}

/** A frame a meaning is used in: a short pattern plus an example. */
export interface UsageFrame {
  text: string;
  example?: string;
  en?: string;
}

export interface ContentManifest {
  version: string;
  generated?: string;
  /** The tree's course-gating file (unlock cascade), when the tree built one. */
  course_gating?: string;
  /**
   * 2 marks a v2 course: its gating, lakes, grammar
   *  eligibility and pathways must all load, or the course is unavailable.
   */
  course_format?: number;
  /** Optional file that maps cards to chunks. */
  locator?: string;
  /**
   * Lake checkpoints (LAKE-CHECKPOINTS §2): the lake schedule and the
   *  eligibility of grammar topics, when the tree built them. The Reader has
   *  no section grants: once open, every section reads.
   */
  lakes?: string;
  grammar_eligibility?: string;
}

/** Files the lake checkpoints read, named by the manifest. */
export type LakeManifestKey = "lakes" | "grammar_eligibility";
const LAKE_MANIFEST_KEYS: readonly LakeManifestKey[] = ["lakes", "grammar_eligibility"];

/** `${lang}:${version}` -> the manifest's course-gating file name, or null
 *  when the manifest names none (a tree that predates gating). */
const courseGatingFiles = new Map<string, string | null>();
/** `${lang}:${version}` -> the manifest's course_format: a number, null (none:
 *  a legacy tree), or NaN (present but not a number: malformed). */
const courseFormats = new Map<string, number | null>();
/** `${lang}:${version}` -> the lake files the manifest names (null: none). */
const lakeManifestFiles = new Map<string, Readonly<Record<LakeManifestKey, string | null>>>();

/** A lake file named by the manifest that produced this index: a name, null
 *  (the tree built none), or undefined (no manifest read yet). */
export function lakeManifestFileFor(lang: string, version: string, key: LakeManifestKey): string | null | undefined {
  return lakeManifestFiles.get(`${lang}:${version}`)?.[key];
}
/** `${lang}:${version}` -> the manifest's locator file name, when it named one. */
const courseLocatorFiles = new Map<string, string>();

/** The card → chunk locator file named by the manifest this session read for
 *  that version, or undefined (none named, or no manifest read yet). */
export function courseLocatorFileFor(lang: string, version: string): string | undefined {
  return courseLocatorFiles.get(`${lang}:${version}`);
}

/** The course-gating file named by the manifest that produced this index:
 *  a name, null (none: an ungated tree), or undefined (unknown yet). */
export function courseGatingFileFor(lang: string, version: string): string | null | undefined {
  return courseGatingFiles.get(`${lang}:${version}`);
}

/** The course_format the manifest that produced this index declared: 2 for a
 *  v2 course, null (none: legacy), NaN (malformed), or undefined (no manifest
 *  read for that version yet). */
export function courseFormatFor(lang: string, version: string): number | null | undefined {
  return courseFormats.get(`${lang}:${version}`);
}

/** Record what a manifest says about its version. Every manifest read goes
 *  through here (loadIndex, and sentence practice, which reads the manifest
 *  itself and then loads that version's index without reading it again). */
export function rememberCourseManifest(lang: string, manifest: Partial<ContentManifest>): void {
  if (typeof manifest.version !== "string" || manifest.version.length === 0) return;
  courseGatingFiles.set(
    `${lang}:${manifest.version}`,
    typeof manifest.course_gating === "string" ? manifest.course_gating : null
  );
  if (typeof manifest.locator === "string") courseLocatorFiles.set(`${lang}:${manifest.version}`, manifest.locator);
  courseFormats.set(
    `${lang}:${manifest.version}`,
    typeof manifest.course_format === "number" ? manifest.course_format : (manifest.course_format === undefined ? null : NaN)
  );
  const lakeFiles = {} as Record<LakeManifestKey, string | null>;
  for (const key of LAKE_MANIFEST_KEYS) lakeFiles[key] = typeof manifest[key] === "string" ? manifest[key] : null;
  lakeManifestFiles.set(`${lang}:${manifest.version}`, lakeFiles);
}

export type LanguageCode = "sv" | "fi" | "ru" | "de" | "qaa";

export const SUPPORTED_LANGUAGES: LanguageCode[] = ["sv", "fi", "ru", "de", "qaa"];
export const PRODUCT_LANGUAGES = filterProductLanguages(SUPPORTED_LANGUAGES);
export const LANGUAGE_NAMES: Readonly<Record<LanguageCode, string>> = {
  sv: "Swedish",
  fi: "Finnish",
  ru: "Russian",
  de: "German",
  qaa: "Taveli (sample)",
};
export const LANGUAGE_STORAGE_KEY = "language-app-language";

/** Session-size preferences (Hard product rule: persisted globally, not per-lesson). */
export const LEARN_COUNT_OPTIONS = [5, 10, 15, 20] as const;
export type LearnCount = (typeof LEARN_COUNT_OPTIONS)[number];

export const REVIEW_COUNT_OPTIONS = [5, 10, 15, 20, 40, "all"] as const;
export type ReviewCount = Exclude<(typeof REVIEW_COUNT_OPTIONS)[number], "all"> | "all";

/**
 * The review-session lengths offered on the Home review entry point.
 *  A subset of REVIEW_COUNT_OPTIONS, mirroring LEARN_COUNT_OPTIONS exactly;
 *  Settings still exposes the full list including 40 and "all", and both
 *  read and write the SAME stored preference.
 */
export const REVIEW_LENGTH_OPTIONS = [5, 10, 15, 20] as const;
export type ReviewLength = (typeof REVIEW_LENGTH_OPTIONS)[number];

// DEVICE preferences: session batch sizes describe this browser's interaction
// ergonomics and contain no learner history, so they intentionally stay global.
const LEARN_COUNT_STORAGE_KEY = "language-app-learn-count";
const REVIEW_COUNT_STORAGE_KEY = "language-app-review-count";
const DEFAULT_LEARN_COUNT: LearnCount = 5;
// the review session "should default to 10". This is the
// one review-size preference in the app, so the daily session's review cap
// follows the same default rather than keeping a second, divergent number.
const DEFAULT_REVIEW_COUNT: ReviewCount = 10;

/** Read the persisted "Learn" session size, defaulting to 5 when unset. */
export function getStoredLearnCount(): LearnCount {
  if (typeof window === "undefined") return DEFAULT_LEARN_COUNT;
  const stored = Number(localStore().getItem(LEARN_COUNT_STORAGE_KEY));
  if (LEARN_COUNT_OPTIONS.includes(stored as LearnCount)) {
    return stored as LearnCount;
  }
  return DEFAULT_LEARN_COUNT;
}

/** Persist the "Learn" session size for next visit. */
export function setStoredLearnCount(count: LearnCount): void {
  if (typeof window === "undefined") return;
  localStore().setItem(LEARN_COUNT_STORAGE_KEY, String(count));
}

/** Read the persisted "Review" session size, defaulting to 10. */
export function getStoredReviewCount(): ReviewCount {
  if (typeof window === "undefined") return DEFAULT_REVIEW_COUNT;
  const stored = localStore().getItem(REVIEW_COUNT_STORAGE_KEY);
  if (stored === "all") return "all";
  const num = Number(stored);
  if (REVIEW_COUNT_OPTIONS.includes(num as ReviewCount)) {
    return num as ReviewCount;
  }
  return DEFAULT_REVIEW_COUNT;
}

/** Persist the "Review" session size for next visit. */
export function setStoredReviewCount(count: ReviewCount): void {
  if (typeof window === "undefined") return;
  localStore().setItem(REVIEW_COUNT_STORAGE_KEY, String(count));
}

/** Stress-aware display form of a member's target word. Russian concepts
 *  carry a fully-stressed combining-acute form in extras.stress (project
 *  rule: stress is ALWAYS displayed, never typed) — render that when
 *  present; everything else renders the bare target. Typed-answer checks
 *  must keep using member.target. */
export function displayBareTarget(
  member: Pick<LessonMember, "target" | "extras">
): string {
  const stress = member.extras?.["stress"];
  return typeof stress === "string" && stress.length > 0 ? stress : member.target;
}

export interface LanguageFormConfig {
  genderArticles?: readonly string[];
  infinitiveMarker?: string | null;
}

/** Render-time grammatical markers. Stored lemmas always stay bare. */
export const LANGUAGE_FORM_CONFIG: Readonly<
  Record<string, LanguageFormConfig>
> = {
  de: { genderArticles: ["der", "die", "das"], infinitiveMarker: null },
  sv: { genderArticles: ["en", "ett"], infinitiveMarker: "att" },
  fi: { infinitiveMarker: null },
  ru: { infinitiveMarker: null },
  es: { genderArticles: ["el", "la"] },
  fr: { genderArticles: ["le", "la"] },
  it: { genderArticles: ["il", "la"] },
  pt: { genderArticles: ["o", "a"] },
};
const KNOWN_GENDER_ARTICLES = [
  ...new Set(
    Object.values(LANGUAGE_FORM_CONFIG).flatMap(
      ({ genderArticles }) => genderArticles ?? []
    )
  ),
];

export function leadingGenderArticle(value: string, language?: string): string | null {
  const candidates = language
    ? LANGUAGE_FORM_CONFIG[language]?.genderArticles ?? []
    : KNOWN_GENDER_ARTICLES;
  const lower = value.trim().toLocaleLowerCase();
  return candidates.find((article) => lower.startsWith(`${article} `)) ?? null;
}

export function infinitiveMarkerForLanguage(
  language?: string
): string | null {
  if (!language) return null;
  return LANGUAGE_FORM_CONFIG[language]?.infinitiveMarker?.trim() || null;
}

function composeDisplayPrefix(value: string, prefix: string): string {
  return value.toLocaleLowerCase().startsWith(`${prefix.toLocaleLowerCase()} `)
    ? value
    : `${prefix} ${value}`;
}

export function displayTarget(
  member: Pick<LessonMember, "target" | "extras"> &
    Partial<Pick<LessonMember, "pos" | "npos">>,
  language?: string
): string {
  const bare = displayBareTarget(member);
  const canonicalPos = member.npos ?? member.pos;
  if (canonicalPos === "verb") {
    const marker = infinitiveMarkerForLanguage(language);
    return marker ? composeDisplayPrefix(bare, marker) : bare;
  }
  if (canonicalPos !== undefined && canonicalPos !== null && canonicalPos !== "noun") {
    return bare;
  }
  const forms = member.extras?.["forms"];
  const article =
    typeof forms === "object" && forms !== null && !Array.isArray(forms)
      ? (forms as Record<string, unknown>)["article"]
      : undefined;
  if (typeof article !== "string" || article.trim() === "") return bare;
  if (leadingGenderArticle(bare)) return bare;
  const marker = article.trim();
  return composeDisplayPrefix(bare, marker);
}

export interface CanonicalForm {
  label: string;
  value: string;
}

const CANONICAL_FORM_LABELS: Readonly<Record<string, string>> = {
  definite_sg: "definite",
  indefinite_sg: "indefinite",
  indefinite_pl: "plural",
  definite_pl: "definite plural",
  plural: "plural",
  comparative: "comparative",
  superlative: "superlative",
  partitive: "partitive",
};

export function humanizeFormKey(key: string): string {
  const known = CANONICAL_FORM_LABELS[key];
  if (known) return known;
  const match = key.match(/^(.*)_(sg|pl)$/);
  const base = (match?.[1] ?? key).replaceAll("_", " ").trim();
  if (!match) return base;
  return `${base} ${match[2] === "sg" ? "singular" : "plural"}`.trim();
}

/**
 * Show inflection values from the forms object. The main word and gender exercise handle
 * articles and gender separately.
 */
export function canonicalForms(
  member: Pick<LessonMember, "extras">
): CanonicalForm[] {
  const value = member.extras?.["forms"];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const result: CanonicalForm[] = [];
  for (const [key, form] of Object.entries(value as Record<string, unknown>)) {
    if (key === "article" || key === "gender") continue;
    const label = humanizeFormKey(key);
    if (typeof form === "string" && form.trim()) {
      result.push({ label, value: form });
    }
    else if (Array.isArray(form)) {
      for (const item of form) {
        if (typeof item === "string" && item.trim()) {
          result.push({ label, value: item });
        }
      }
    }
  }
  return result;
}

/**
 * Card fingerprint for error reports: the term stays hidden while the
 *  current card still renders exactly what was reported. English prompt +
 *  target + sorted synonym set — a content fix to ANY of them changes the
 *  fingerprint and automatically un-hides the term.
 */
export function memberFingerprint(
  member: Pick<LessonMember, "target" | "syns"> & {
    en?: string;
    def?: string;
    teaching_cue_en?: string;
  }
): string {
  const base = `${member.en ?? ""}|${legacyFingerprint(member)}`;
  // Definition is card content: when present it joins the
  // fingerprint, so a definition fix un-hides a reported card. Shapes
  // stay collision-free (pipe count: legacy 1, full 2, def 3+).
  const withDefinition = member.def ? `${base}|${member.def}` : base;
  return member.teaching_cue_en
    ? `${withDefinition}${member.def ? "" : "|"}|${member.teaching_cue_en}`
    : withDefinition;
}

/** Pre-en fingerprint shape — reports filed before the en field existed
 *  carry only target+syns; the scheduler checks both shapes so old reports
 *  keep hiding their cards. */
export function legacyFingerprint(
  member: Pick<LessonMember, "target" | "syns">
): string {
  return `${member.target}|${[...member.syns].sort().join(",")}`;
}

/** Encode a 32-bit FNV-1a hash of UTF-8 text as eight lowercase hexadecimal characters. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  const bytes = new TextEncoder().encode(s);
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Build the member fingerprint used to match a card against the lesson index. The definition
 * is included when present.
 */
export function cardHash(
  en: string,
  target: string,
  syns: string[],
  def = "",
  teachingCueEn = ""
): string {
  const base = `${en}|${target}|${[...syns].sort().join(",")}`;
  const withDefinition = def ? `${base}|${def}` : base;
  const fingerprint = teachingCueEn
    ? `${withDefinition}${def ? "" : "|"}|${teachingCueEn}`
    : withDefinition;
  return fnv1a(fingerprint);
}

/* ------------------------------------------------------------------------ */
/* Lazy content loaders (plan step 1, revisions 9: caches keyed by          */
/* (language, contentVersion, subunit); an index reload with a NEW version  */
/* drops that language's chunk/search caches; a language switch clears all) */
/* ------------------------------------------------------------------------ */

const indexCache = new Map<LanguageCode, ContentIndex>();
const indexInflight = new Map<LanguageCode, Promise<ContentIndex>>();
// key: `${lang}:${version}:${subunit}`
const chunkCache = new Map<string, ChunkFile>();
const chunkInflight = new Map<string, Promise<ChunkFile>>();
// key: `${lang}:${version}`
const searchCache = new Map<string, SearchFile>();
const searchInflight = new Map<string, Promise<SearchFile>>();
// Survives clearContentCaches() so a version CHANGE (new deploy) can be
// detected on the next index load and stale chunk/search entries purged.
const lastVersionByLang = new Map<LanguageCode, string>();

export function validateContentIndex(
  value: unknown,
  lang: LanguageCode,
  expectedVersion?: string
): asserts value is ContentIndex {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid content index for " + lang);
  }
  const index = value as Partial<ContentIndex>;
  if (index.language !== lang) {
    throw new Error("Content index language mismatch for " + lang);
  }
  if (typeof index.version !== "string" || index.version.length === 0) {
    throw new Error("Invalid content index version for " + lang);
  }
  if (expectedVersion !== undefined && index.version !== expectedVersion) {
    throw new Error("Content index version mismatch for " + lang);
  }
  if (!Array.isArray(index.lessons)) {
    throw new Error("Invalid content index lessons for " + lang);
  }
  if (index.lesson_id_scheme !== undefined) {
    if (index.lesson_id_scheme !== "content.v1") {
      throw new Error("Unsupported lesson ID scheme for " + lang);
    }
    for (const lesson of index.lessons) {
      if (
        !lesson ||
        typeof lesson.content_key !== "string" ||
        lesson.content_key.length !== 64 ||
        !/^[0-9a-f]{64}$/.test(lesson.content_key)
      ) {
        throw new Error("Invalid or missing content_key in content index for " + lang);
      }
    }
  }
  // Fail closed on a member format this build cannot read.
  if (
    index.member_format !== undefined &&
    !(MEMBER_FORMATS as readonly string[]).includes(index.member_format)
  ) {
    throw new Error("Unsupported content member format for " + lang);
  }
}

/**
 * A versioned content file is gone because the course was re-shipped while
 * this page was open: compile deletes the previous version's immutable
 * files. The stale index has already been dropped, so the next load (a
 * retry, or any navigation) picks up the new version.
 */
export class ContentVersionChangedError extends Error {
  constructor(
    readonly language: LanguageCode,
    readonly fromVersion: string,
    readonly toVersion: string
  ) {
    super("The course was updated while this page was open. Try again to load the new version.");
    this.name = "ContentVersionChangedError";
  }
}

/** The service worker has no copy of this file and the device is offline. */
export class ContentOfflineMissError extends Error {
  constructor(path: string) {
    super(`Not saved on this device: ${path}`);
    this.name = "ContentOfflineMissError";
  }
}

function throwIfOfflineMiss(response: Response, path: string): void {
  if (response.status === 504 && response.headers.get("x-polku-offline") === "miss") {
    throw new ContentOfflineMissError(path);
  }
}

/**
 * A versioned file answered 404/410. If the manifest now names another
 * version, drop the stale index and report a version change; otherwise the
 * original failure stands.
 */
async function staleVersionOr(
  lang: LanguageCode,
  version: string,
  response: Response,
  failure: Error
): Promise<never> {
  if (response.status === 404 || response.status === 410) {
    let current: unknown;
    try {
      const manifest = await fetch(`/content/${lang}/manifest.json`, { cache: "no-store" });
      if (manifest.ok) current = ((await manifest.json()) as Partial<ContentManifest>).version;
    } catch {
      current = undefined;
    }
    if (typeof current === "string" && current.length > 0 && current !== version) {
      if (indexCache.get(lang)?.version === version) indexCache.delete(lang);
      throw new ContentVersionChangedError(lang, version, current);
    }
  }
  throw failure;
}

const cardHashMemo = new Map<string, Promise<ReadonlyMap<string, readonly string[]> | null>>();

/**
 * Card hashes for a variant-format index, loaded once per language and
 * version and only on demand (reported-card checks, the Reports page).
 * Legacy indexes carry the hashes inline, so this resolves to null for them.
 */
export function loadCardHashes(
  lang: LanguageCode
): Promise<ReadonlyMap<string, readonly string[]> | null> {
  return loadIndex(lang).then((index) => {
    if (index.member_format !== "nid-lemma-variant") return null;
    const key = `${lang}:${index.version}`;
    const memo = cardHashMemo.get(key);
    if (memo) return memo;
    const promise = fetch(`/content/${lang}/cardhash.${index.version}.json`)
      .then(async (response) => {
        if (!response.ok) {
          await staleVersionOr(
            lang,
            index.version,
            response,
            new Error(`Failed to load card hashes for ${lang}: ${response.status}`)
          );
        }
        const raw = (await response.json()) as unknown;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error(`Invalid card hashes for ${lang}`);
        }
        const map = new Map<string, readonly string[]>();
        for (const [nid, hashes] of Object.entries(raw as Record<string, unknown>)) {
          if (!Array.isArray(hashes) || !hashes.every((hash) => typeof hash === "string")) {
            throw new Error(`Invalid card hashes for ${lang}/${nid}`);
          }
          map.set(nid, hashes as string[]);
        }
        return map as ReadonlyMap<string, readonly string[]>;
      })
      .catch((error: unknown) => {
        cardHashMemo.delete(key);
        throw error;
      });
    cardHashMemo.set(key, promise);
    return promise;
  });
}

/**
 * The card hash of a triple in either format. A variant needs the loaded
 * hashes; an unresolvable variant returns undefined (the caller decides).
 */
export function memberCardHash(
  triple: MemberTriple,
  cardHashes: ReadonlyMap<string, readonly string[]> | null
): string | undefined {
  const card = triple[2];
  if (typeof card === "string") return card;
  return cardHashes?.get(triple[0])?.[card];
}

export function validateSearchFile(
  value: unknown,
  lang: LanguageCode,
  expectedVersion: string,
  requireRows = true
): asserts value is SearchFile {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid search corpus for " + lang);
  }
  const search = value as Partial<SearchFile>;
  if (search.version !== expectedVersion || (requireRows && !Array.isArray(search.rows))) {
    throw new Error("Search corpus version or rows mismatch for " + lang);
  }
}

export function validateChunkFile(
  value: unknown,
  lang: LanguageCode,
  subunit: string,
  expectedVersion: string,
  requireLessons = true
): asserts value is ChunkFile {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid content chunk for " + lang + "/" + subunit);
  }
  const chunk = value as Partial<ChunkFile>;
  if (
    chunk.version !== expectedVersion ||
    requireLessons &&
    (!chunk.lessons || typeof chunk.lessons !== "object")
  ) {
    throw new Error(
      "Content chunk version or lessons mismatch for " + lang + "/" + subunit
    );
  }
}

/** Drop every in-memory content cache (index, chunks, search). Called on
 *  language switch — the next reads refetch for the new language. */
export function clearContentCaches(): void {
  courseGatingFiles.clear();
  courseFormats.clear();
  lakeManifestFiles.clear();
  courseLocatorFiles.clear();
  indexCache.clear();
  indexInflight.clear();
  chunkCache.clear();
  chunkInflight.clear();
  searchCache.clear();
  searchInflight.clear();
}

function purgeLangEntries(lang: LanguageCode): void {
  const prefix = `${lang}:`;
  for (const key of [...chunkCache.keys()]) {
    if (key.startsWith(prefix)) chunkCache.delete(key);
  }
  for (const key of [...chunkInflight.keys()]) {
    if (key.startsWith(prefix)) chunkInflight.delete(key);
  }
  for (const key of [...searchCache.keys()]) {
    if (key.startsWith(prefix)) searchCache.delete(key);
  }
  for (const key of [...searchInflight.keys()]) {
    if (key.startsWith(prefix)) searchInflight.delete(key);
  }
}

/** Runs `task` once the main thread is idle, and within `timeout` ms. */
function whenIdle(task: () => void, timeout = 2000): void {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => task(), { timeout });
  else setTimeout(task, 0);
}

/** Idle stores of a loaded index's card data that are still running. */
const pendingCourseStores = new Set<Promise<unknown>>();

/** Test seam: let every scheduled idle store of course card data land, so
 *  one test's background write cannot arrive after the next test's cleanup. */
export async function settleCourseStoresForTest(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.all([...pendingCourseStores]);
}

/** Load the tiny manifest no-store, then cache its immutable versioned index.
 *  A missing manifest falls back to the transition-era legacy index. If the
 *  version changed, purge this language's stale chunk/search memory caches.
 *  `knownVersion`: the caller read the manifest this visit already (sentence
 *  practice), so fetch that version's index without reading it again (bug 5);
 *  if that version is gone, fall back to the manifest. */
export async function loadIndex(lang: LanguageCode, knownVersion?: string): Promise<ContentIndex> {
  assertProductLanguage(lang, SUPPORTED_LANGUAGES);
  const cached = indexCache.get(lang);
  if (cached && (!knownVersion || cached.version === knownVersion)) return cached;

  const existing = indexInflight.get(lang);
  if (existing) {
    if (!knownVersion) return existing;
    // Another caller is loading the index: take it only if it is that version.
    const loaded = await existing.catch(() => undefined);
    if (loaded && loaded.version === knownVersion) return loaded;
    return loadIndex(lang, knownVersion);
  }

  // Parse the multi-megabyte index exactly once: validation works on
  // the parsed object, never by re-serialising it into a new Response.
  const readIndex = async (indexRes: Response): Promise<unknown> => {
    if (!indexRes.ok) {
      throwIfOfflineMiss(indexRes, "index");
      throw new Error(`Failed to load content index for ${lang}: ${indexRes.status}`);
    }
    return indexRes.json();
  };
  const fetchVersion = async (version: string): Promise<ContentIndex> => {
    const data = await readIndex(await fetch(`/content/${lang}/index.${version}.json`));
    validateContentIndex(data, lang, version);
    return data;
  };
  const viaManifest = () => fetch(`/content/${lang}/manifest.json`, { cache: "no-store" })
    .then(async (manifestRes): Promise<ContentIndex> => {
      if (manifestRes.status === 404) {
        const legacy = await readIndex(
          await fetch(`/content/${lang}/index.json`, { cache: "no-store" })
        );
        validateContentIndex(legacy, lang);
        return legacy;
      }
      if (!manifestRes.ok) {
        throwIfOfflineMiss(manifestRes, "manifest.json");
        throw new Error(`Failed to load content manifest for ${lang}: ${manifestRes.status}`);
      }
      const manifest = (await manifestRes.json()) as Partial<ContentManifest>;
      if (typeof manifest.version !== "string" || manifest.version.length === 0) {
        throw new Error(`Invalid content manifest for ${lang}`);
      }
      rememberCourseManifest(lang, manifest);
      return fetchVersion(manifest.version);
    });
  const promise = (knownVersion ? fetchVersion(knownVersion).catch(viaManifest) : viaManifest())
    .then(async (data) => {
      if (indexInflight.get(lang) !== promise) return data;
      const prev = lastVersionByLang.get(lang);
      if (prev !== undefined && prev !== data.version) {
        purgeLangEntries(lang); // new deploy: stale chunks/search are dead
      }
      lastVersionByLang.set(lang, data.version);
      indexCache.set(lang, data);
      indexInflight.delete(lang);
      // Background write: a lesson load must never wait on local persistence,
      // nor on building what it stores (a few ms here, tens on a phone).
      whenIdle(() => {
        const stored = persistCourseCardIds(lang, data.version, indexCardIds(data), pathRankPrefix(data), courseChunkMap(data)).catch(() => undefined);
        pendingCourseStores.add(stored);
        void stored.finally(() => pendingCourseStores.delete(stored));
      });
      return data;
    })
    .catch((err) => {
      if (indexInflight.get(lang) === promise) indexInflight.delete(lang);
      throw err;
    });

  indexInflight.set(lang, promise);
  return promise;
}

/** The already-loaded index for a language, or undefined. Never fetches: the
 *  typed cloze path must not add a cold-start request for course content. */
export function cachedContentIndex(lang: string): ContentIndex | undefined {
  return indexCache.get(lang as LanguageCode);
}

/** Every card ID an index carries, including bonus and supplemental lessons. */
export function indexCardIds(index: ContentIndex): Set<string> {
  const ids = new Set<string>();
  for (const lesson of [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ]) {
    for (const [nid] of lesson.m) ids.add(nid);
  }
  return ids;
}

/** Load (and cache) one content-addressed immutable sub-unit chunk. */
export async function loadChunk(
  lang: LanguageCode,
  subunit: string
): Promise<ChunkFile> {
  const index = await loadIndex(lang);
  return loadChunkAt(lang, index.version, subunit);
}

/** One chunk of a known course version, without loading the index: sentence
 *  practice already holds the version and locates the chunk itself. Shares
 *  loadChunk's cache. */
export function loadChunkAt(
  lang: LanguageCode,
  version: string,
  subunit: string
): Promise<ChunkFile> {
  assertProductLanguage(lang, SUPPORTED_LANGUAGES);
  const key = `${lang}:${version}:${subunit}`;
  const cached = chunkCache.get(key);
  if (cached) return Promise.resolve(cached);

  const existing = chunkInflight.get(key);
  if (existing) return existing;

  const promise = fetch(
    `/content/${lang}/chunks/${version}/${subunit}.json`
  )
    .then(async (res) => {
      if (!res.ok) {
        throwIfOfflineMiss(res, `chunks/${version}/${subunit}.json`);
        await staleVersionOr(
          lang,
          version,
          res,
          new Error(`Failed to load chunk ${subunit} for ${lang}: ${res.status}`)
        );
      }
      return res.json() as Promise<ChunkFile>;
    })
    .then(async (data) => {
      validateChunkFile(data, lang, subunit, version, false);
      // The choke point for display card overrides (admin edits): members
      // are edited in place before anything downstream sees them.
      void displayOverridesReady(lang);
      applyDisplayOverrides(lang, data);
      if (chunkInflight.get(key) !== promise) return data;
      chunkCache.set(key, data);
      chunkInflight.delete(key);
      return data;
    })
    .catch((err) => {
      if (chunkInflight.get(key) === promise) chunkInflight.delete(key);
      throw err;
    });

  chunkInflight.set(key, promise);
  return promise;
}

/** A chunk already in memory, or undefined. Never fetches. */
export function cachedChunkAt(
  lang: LanguageCode,
  version: string,
  subunit: string
): ChunkFile | undefined {
  return chunkCache.get(`${lang}:${version}:${subunit}`);
}

/**
 * One chunk for an optional read that the reader may cancel (the lake
 * moment's words list): from memory, or the load already under way, or else
 * fetched on its own with `signal` and not kept. So it neither fills the cache
 * with chunks no lesson asked for, nor can its cancellation fail a lesson's
 * load of the same chunk.
 */
export function readChunkAt(
  lang: LanguageCode,
  version: string,
  subunit: string,
  signal?: AbortSignal
): Promise<ChunkFile> {
  assertProductLanguage(lang, SUPPORTED_LANGUAGES);
  const key = `${lang}:${version}:${subunit}`;
  const cached = chunkCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = chunkInflight.get(key);
  if (existing) return existing;
  return fetch(`/content/${lang}/chunks/${version}/${subunit}.json`, { signal }).then(async (res) => {
    if (!res.ok) {
      throwIfOfflineMiss(res, `chunks/${version}/${subunit}.json`);
      throw new Error(`Failed to load chunk ${subunit} for ${lang}: ${res.status}`);
    }
    const data: unknown = await res.json();
    validateChunkFile(data, lang, subunit, version, false);
    void displayOverridesReady(lang);
    return applyDisplayOverrides(lang, data);
  });
}

/** Load (and cache) the search corpus. Loader only in this step — the
 *  search UI arrives in a later step; the digest lives in the filename. */
export async function loadSearch(lang: LanguageCode): Promise<SearchFile> {
  const index = await loadIndex(lang);
  const key = `${lang}:${index.version}`;
  const cached = searchCache.get(key);
  if (cached) return cached;

  const existing = searchInflight.get(key);
  if (existing) return existing;

  const promise = fetch(`/content/${lang}/search.${index.version}.json`)
    .then(async (res) => {
      if (!res.ok) {
        await staleVersionOr(
          lang,
          index.version,
          res,
          new Error(`Failed to load search corpus for ${lang}: ${res.status}`)
        );
      }
      return res.json() as Promise<SearchFile>;
    })
    .then((data) => {
      validateSearchFile(data, lang, index.version, false);
      if (searchInflight.get(key) !== promise) return data;
      searchCache.set(key, data);
      searchInflight.delete(key);
      return data;
    })
    .catch((err) => {
      if (searchInflight.get(key) === promise) searchInflight.delete(key);
      throw err;
    });

  searchInflight.set(key, promise);
  return promise;
}

/** ACCOUNT data: selected course language is isolated with learner progress. */
export function getStoredLanguage(): LanguageCode {
  const productDefault = getProductDefaultLanguage(SUPPORTED_LANGUAGES);
  if (typeof window === "undefined") return productDefault;
  const stored = localStore().getItem(
    accountOwnedStorageKey(LANGUAGE_STORAGE_KEY)
  );
  if (stored && PRODUCT_LANGUAGES.includes(stored as LanguageCode)) {
    return stored as LanguageCode;
  }
  return productDefault;
}

/** The course language stored for one namespace, or null when none is stored
 *  or it is not a language of this product. No product default. The guest
 *  pick (A6) is storedLanguageFor(ANONYMOUS_ACCOUNT_ID). */
export function storedLanguageFor(accountId: string): LanguageCode | null {
  if (typeof window === "undefined") return null;
  const stored = localStore().getItem(accountOwnedStorageKey(LANGUAGE_STORAGE_KEY, accountId));
  return stored && PRODUCT_LANGUAGES.includes(stored as LanguageCode) ? (stored as LanguageCode) : null;
}

/** Persist the language preference for next visit. Clears every in-memory
 *  content cache so the next reads fetch the new language (revision 9). */
export function setStoredLanguage(lang: LanguageCode): void {
  assertProductLanguage(lang, SUPPORTED_LANGUAGES);
  if (typeof window === "undefined") return;
  localStore().setItem(accountOwnedStorageKey(LANGUAGE_STORAGE_KEY), lang);
  clearContentCaches();
  // The course switch is the one place where a course language's default
  // appearance is resolved again (it shows at the switch, never mid-lesson).
  recordCourseLanguage(lang);
}

/** Find one lesson's meta by id within an already-loaded index. */
export function findLessonMeta(
  index: ContentIndex,
  lessonId: string
): LessonMeta | undefined {
  // Bonus lessons (Decision 36b) live in `index.bonus`, not `index.lessons`;
  // check both so studying/opening one flows through the unchanged session and
  // Library-detail code paths (they resolve via findLessonMeta -> loadChunk).
  return (
    index.lessons.find((l) => l.id === lessonId) ??
    index.bonus?.find((l) => l.id === lessonId) ??
    index.supplemental?.find((l) => l.id === lessonId)
  );
}

/**
 * Virtual-lesson ids for unit sessions: "unit:<n>" reviews a whole unit
 *  (10 lessons since the refactor). "unit:<n>:a" — the old
 *  20-lesson era's half-unit checkpoint — still resolves for stale URLs.
 */
export function isUnitSessionId(id: string): boolean {
  return id.startsWith("unit:") || isMilestoneSessionId(id);
}

/** Dedicated whole-unit Learn variant. Strict parsing keeps arbitrary route
 *  input from being mistaken for the virtual-session shape. */
export function isUnitLearnSessionId(id: string): boolean {
  return /^unit:[1-9]\d*:learn$/.test(id);
}

/** The virtual new-card Learn session id for one 1-based unit. */
export function unitLearnSessionId(unit: number): string {
  return `unit:${unit}:learn`;
}

/**
 * Milestone review ids ( late ruling: "special milestones every
 *  5 units"): "milestone:<k>" reviews units (k-1)*milestoneEvery+1. k*
 *  milestoneEvery — a wide review gate rendered as its own path card.
 */
export function isMilestoneSessionId(id: string): boolean {
  return id.startsWith("milestone:");
}

/** The milestone session id for milestone number k (1-based). */
export function milestoneSessionId(k: number): string {
  return `milestone:${k}`;
}

/** Virtual "Learn now" custom-lesson id (plan step 4): "custom:<lang>".
 *  Resolved by src/lib/customLesson.ts's resolveCustomSessionLesson, NOT by
 *  resolveSessionLesson below — the member list is derived from the event
 *  log (custom_add/custom_remove replay), which this content-only module
 *  must not depend on (events.ts already imports content.ts). */
export function isCustomSessionId(id: string): boolean {
  return id.startsWith("custom:");
}

/** The custom-lesson session id for a language. */
export function customSessionId(lang: string): string {
  return `custom:${lang}`;
}

/**
 * Virtual "Words from Reading" id: "reading:<lang>". The same
 *  staging mechanism as "custom:<lang>" over the same event log, split by the
 *  add's `source`. Two ids rather than one list because the two fill at
 *  incomparable rates -- a first section can surface 247 new headwords where
 *  search adds one at a time -- so merging them buries every deliberate pick
 *  under a chapter of incidental ones.
 */
export function isReadingSessionId(id: string): boolean {
  return id.startsWith("reading:");
}

/** The Words from Reading session id for a language. */
export function readingSessionId(lang: string): string {
  return `reading:${lang}`;
}

/**
 * The language a session id names, or null when it names none.
 *
 * Three virtual ids carry their language in the id itself — `custom:`,
 * `reading:` and `daily:` — and for those the id is the authority, not the
 * app's current setting. The reader is why: a learner reads a Finnish document
 * while their course is set to Swedish, stages words from it (correctly filed
 * as `fi`), and then `reading:fi` has to resolve Finnish content and write
 * Finnish review events however the app is set. Resolving it against the app's
 * language returned "Lesson not found" and left those words unreachable.
 *
 * Returns null for ordinary lesson ids, which carry no language and must keep
 * following the app's setting exactly as before.
 */
export function sessionLanguageOf(id: string): LanguageCode | null {
  const separator = id.indexOf(":");
  if (separator < 0) return null;
  if (!["custom", "reading", "daily"].includes(id.slice(0, separator))) {
    return null;
  }
  // Only the segment up to the next ":" — daily ids carry further parts.
  const rest = id.slice(separator + 1).split(":")[0];
  return PRODUCT_LANGUAGES.includes(rest as LanguageCode)
    ? (rest as LanguageCode)
    : null;
}

/** Language-qualified virtual id for the global daily learning loop. */
export function isDailySessionId(id: string): boolean {
  return id.startsWith("daily:");
}

export function dailySessionId(lang: string): string {
  return "daily:" + lang;
}

/** The lesson-slice a unit session id covers, in index order. The ":a"
 *  half suffix is the retired 20-lesson era's checkpoint — kept resolving
 *  (first half of the unit) so stale URLs don't 404 into nothing. */
function unitSessionSlice(
  index: ContentIndex,
  n: number,
  half: string | undefined
): LessonMeta[] {
  const inUnit = index.lessons.filter((l) => l.unit === n);
  const unitSize = index.unitSize ?? 10;
  return half === "a" ? inUnit.slice(0, Math.ceil(unitSize / 2)) : inUnit;
}

/** The units a milestone k covers: (k-1)*every+1 .. k*every. */
export function milestoneUnits(index: ContentIndex, k: number): number[] {
  const every = index.milestoneEvery ?? 5;
  const units: number[] = [];
  for (let u = (k - 1) * every + 1; u <= k * every; u++) units.push(u);
  return units;
}

/**
 * Resolve a session id to a FULL lesson (async in the lazy-loading era —
 * members come from sub-unit chunk fetches):
 * - real lesson ids: index meta + the lesson's own chunk;
 * - unit ids ("unit:N" / "unit:N:a"): a virtual lesson whose members are
 *   the union of the unit's (or half-unit's) chunk(s), deduped by nid in
 *   lesson order — themes may overlap. `unit:N:learn` is filtered and capped
 *   by the session layer; other unit/milestone variants remain review-only.
 *   Virtual sessions carry no r/c of their own.
 */
export async function resolveSessionLesson(
  index: ContentIndex,
  id: string
): Promise<Lesson | undefined> {
  const lang = index.language as LanguageCode;
  if (!isUnitSessionId(id)) {
    const meta = findLessonMeta(index, id);
    if (!meta) return undefined;
    const chunk = await loadChunk(lang, meta.subunit);
    const members = chunk.lessons[meta.id];
    if (!members) return undefined;
    return {
      id: meta.id,
      content_key: meta.content_key,
      title: meta.title,
      theme: meta.theme,
      r: meta.r,
      c: meta.c,
      order: meta.order,
      seq: meta.seq,
      unit: meta.unit,
      members,
    };
  }
  const [, nStr, half] = id.split(":");
  const n = Number(nStr);
  if (!Number.isFinite(n) || n < 1) return undefined;
  const slice = isMilestoneSessionId(id)
    ? milestoneUnits(index, n).flatMap((u) => unitSessionSlice(index, u, undefined))
    : unitSessionSlice(index, n, half);
  if (slice.length === 0) return undefined;
  // "unit:N" is exactly one chunk; a milestone is its units' chunks.
  const subunits = [...new Set(slice.map((l) => l.subunit))];
  const chunks = await Promise.all(subunits.map((su) => loadChunk(lang, su)));
  const bySubunit = new Map(subunits.map((su, i) => [su, chunks[i]]));
  const seen = new Set<string>();
  const members: LessonMember[] = [];
  for (const meta of slice) {
    const lessonMembers = bySubunit.get(meta.subunit)?.lessons[meta.id] ?? [];
    for (const m of lessonMembers) {
      if (!seen.has(m.nid)) {
        seen.add(m.nid);
        members.push(m);
      }
    }
  }
  return {
    id,
    title: isMilestoneSessionId(id)
      ? `Milestone ${n} · Review`
      : isUnitLearnSessionId(id)
        ? `Unit ${n} · Learn new`
      : half === "a"
        ? `Unit ${n} · Checkpoint`
        : `Unit ${n} · Review`,
    theme: "__unit__",
    r: 0,
    c: 0,
    order: 0,
    seq: 0,
    unit: n,
    members,
  };
}
