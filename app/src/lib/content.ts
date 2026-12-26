import { LANGUAGE_NAMES, type LanguageCode } from "./productConfig";
export { LANGUAGE_NAMES, type LanguageCode } from "./productConfig";
import { afterJoinedArticle, isJoinedArticle, joinMarker } from "./joinedArticle";
import { commitSyncedSetting, readTabSetting, recordTabSetting, SETTING_STORAGE_KEYS, usesAccountSettings } from "./syncSettings";
/**
 * Content loader for compiled lesson JSON (public/content/<lang>/).
 * Content is local static files served by Next.js's own dev/build server —
 * fetching them is not an "external network call" in the runtime sense (no
 * third-party origin, no data leaves the device), it's how a client
 * component reads a same-origin static asset.
 *
 * Lazy-loading era: per language the
 * compiler emits three artifacts —
 *   manifest.json                   no-store version pointer
 *   index.<version>.json            eager lesson meta + members-lite triples
 *   chunks/<version>/<subunit>.json lazy full member payloads per sub-unit
 *   search.<version>.json           lazy flat search corpus (loader only for now;
 *                         the search UI is a later step)
 * lessons.json is still emitted for ONE transition release (already-open
 * old-JS instances) but is never read by this code.
 */

import {
  assertProductLanguage,
  filterProductLanguages,
  getProductDefaultLanguage,
  OMALANG_SAMPLE_BUILD,
  OMALANG_SAMPLE_LANGUAGE,
  PRODUCT,
} from "./product";
import { accountOwnedStorageKey } from "./localNamespace";
import { localStore } from "./safeStorage";
import { recordCourseLanguage } from "./appearance/runtime";
import { persistCourseCardIds, persistedCourseCardIds } from "./courseMembership";
import { pathRankPrefix } from "./clozeBootstrapRank";
import { cardIdsFromPublished, courseChunkMap } from "./courseLocator";
import { applyDisplayOverrides, cardCourse, courseCue, courseDef, displayOverridesReady } from "./displayOverrides";
import { listedQuestion } from "./cardFaces";
import {
  selectTheme3Contract,
  type Theme3LibrarySelection,
  type Theme3PathwayId,
} from "./theme3Contract";
import { theme3BuildEnabled } from "./theme3Flag";

import { displayGloss } from "./displayGloss";

export type Pos = string;

const POS_LABEL: Record<string, string> = {
  noun: "noun",
  verb: "verb",
  adj: "adjective",
  adv: "adverb",
  num: "numeral",
  pron: "pronoun",
  prep: "preposition",
  conj: "conjunction",
  interj: "interjection",
  phrase: "phrase",
  det: "determiner",
  postp: "postposition",
  particle: "particle",
  prefix: "prefix",
  propn: "name",
};

/** The chip's words for a canonical POS ("adj" → "adjective"); null when undetermined. */
export function posLabel(npos: string | null | undefined): string | null {
  return npos ? POS_LABEL[npos] ?? npos : null;
}

/** The data of one line of a card: its part of speech, and that part of speech's own forms and stress. */
export interface CardLineData {
  npos: string;
  forms?: Record<string, unknown>;
  stress?: string;
}

export interface LessonMember {
  nid: string;
  en: string;
  target: string;
  pos: Pos;
  /** Canonical coarse POS from the notion: noun/verb/adj/...
   *  Null or absent means undetermined. */
  npos?: string | null;
  syns: string[];
  /** Excluded variant spellings of this card's meaning, accepted as typed
   *  answers and NEVER displayed (not on the face, in feedback, in search or as synonyms). Absent on
   *  older packs, which means none. Grading reads it only through answerCheck's `hiddenAnswers`. */
  hidden_answers?: string[];
  /** Register of THIS meaning: one of the compiler's register
   *  vocabulary, or null/absent when unlabelled. */
  rg?: string | null;
  /** Usage frames of THIS meaning, most common first, e.g.
   *  [{ text: "kukaan + negation", example: "Kukaan ei tullut." }]. */
  fr?: UsageFrame[] | null;
  /** Explicit versioned identity fields; legacy bundles omit these. */
  notion_id?: string | null;
  realization_id?: string | null;
  concept_id?: string | null;
  source_template_id?: string | null;
  /** The taught term's enriched English
   *  definition — up to 3 senses joined by ";\n", each sense ≤3
   *  comma-separated clarifying synonyms. Absent until the language's
   *  definition wave has run; display falls back to `en`. */
  def?: string;
  /** Optional author override for a short, fair recall prompt. */
  teaching_cue_en?: string;
  /** Two genders: e.g. "also das Barock" for a noun with two valid genders; absent otherwise. */
  gender_note_en?: string;
  usage_note_en?: string;
  /** Cloze diagnostic forms: up to six common inflected forms of
   *  the lemma as [surface, slot]; read through clozeForms.memberDiagnosticForms.
   *  Absent on trees built before them. */
  df?: unknown;
  /** One entry per line of `def`, in its order: only on a word with several labelled lines
   *  (a noun and a verb, or two nouns that differ in article). Read through `cardLines`. */
  lines?: CardLineData[];
  extras: Record<string, unknown>;
}

/** The card's English side as sense lines.
 *  Def-less cards degrade to the single notion label. */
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

type LinedMember = Pick<LessonMember, "en" | "target"> & Partial<Pick<LessonMember, "def" | "df" | "lines" | "extras" | "pos" | "npos">>;

/** The card's line data, or null for a card without lines. Data that does not fit the
 *  card's text (another number of lines) counts as none: the card then shows as it always did. */
function lineData(member: Pick<LessonMember, "en"> & { def?: string; lines?: CardLineData[] }): CardLineData[] | null {
  const lines = member.lines;
  return Array.isArray(lines) && lines.length > 0 && lines.length === senseLines(member).length ? lines : null;
}

/** The first of the lines a stored meaning text holds. */
export function firstMeaningLine(text: string): string {
  return text.split(";\n")[0];
}

/** Multiple choice shows one meaning line. Recall keeps every line. */
export function choiceMeaning(
  member: Pick<LessonMember, "en"> & { def?: string; teaching_cue_en?: string; lines?: CardLineData[] }
): string {
  return lineData(member) ? primarySense(member) : firstMeaningLine(teachingCue(member));
}

/** One shown English face compared with another: a question mark at the edge makes no difference. */
const sameFace = (a: string, b: string): boolean => a === b || a.replace(/\?+$/u, "") === b.replace(/\?+$/u, "");

/** Whether a saved multiple-choice option is this card's meaning, as edited or as shipped. For comparing
 *  only: an older saved choice holds every line of a card without labelled lines. The "?" makes no difference. */
export function isChoiceMeaning(
  member: Pick<LessonMember, "nid" | "en"> & { def?: string; teaching_cue_en?: string; lines?: CardLineData[] },
  text: string
): boolean {
  return [member, { ...member, def: courseDef(member), teaching_cue_en: courseCue(member) }].some(
    (card) => sameFace(text, choiceMeaning(card)) || (!lineData(card) && sameFace(text, teachingCue(card)))
  );
}

/** The word as each line has it: the same target with that line's part of speech, forms and
 *  stress. Null for a card without lines. */
export function lineMembers(member: LinedMember): Pick<LessonMember, "target" | "pos" | "npos" | "extras">[] | null {
  return lineData(member)?.map((line) => ({
    target: member.target,
    pos: line.npos,
    npos: line.npos,
    extras: {
      ...(line.forms ? { forms: line.forms } : {}),
      ...(line.stress ? { stress: line.stress } : {}),
    },
  })) ?? null;
}

export interface CardLine {
  /** The part of speech in words ("noun"). */
  label: string | null;
  /** The line's English. */
  text: string;
  /** The word as this line writes it ("die See"), only when it differs from the headword. It is
   *  an answer: never on the screen before the reveal. */
  form?: string;
}

/** A card's labelled lines, the main meaning first; null for a card without them. */
export function cardLines(member: LinedMember, language?: string): CardLine[] | null {
  const words = lineMembers(member);
  if (!words) return null;
  const headword = displayTarget({ ...member, extras: member.extras ?? {} }, language);
  const senses = senseLines(member);
  return words.map((word, index) => {
    const form = displayTarget(word, language);
    return {
      label: posLabel(word.npos),
      text: displayGloss(senses[index]),
      ...(form === headword ? {} : { form }),
    };
  });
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
  /** Canonical lesson placement mean. Legacy content stores this
   *  already-calculated value in `c`. */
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
 *   "nid-lemma-variant"` indexes. Variants number a nid's distinct card
 *   fingerprints 0, 1, 2… within one index version, so (nid, variant) is as
 *   exact a key as (nid, hash). The hashes live in cardhash.<version>.json and
 *   are loaded only when a reported-card check needs them.
 */
export type MemberCard = string | number;

/** Index member formats this app reads. Absent = legacy [nid, lemma, hash]. */
export const MEMBER_FORMATS = ["nid-lemma-variant"] as const;

/** Stable in-memory key for one card of one nid, in either format. */
export function memberKey(triple: MemberTriple): string {
  return `${triple[0]}\u0000${triple[2]}`;
}

/** Compile-time pedagogy inputs emitted as DATA for runtime tree re-slotting. */
export interface LessonPedagogy {
  abstractness: number;
  difficulty: number;
  pin_tier?: 1 | 2 | 3 | 4 | 5 | null;
  course_opener?: boolean;
}

export interface EssentialsMarker {
  ordinal: number;
  pathway?: string;
}

export interface Theme3PrefixEntry {
  lesson_id: string;
  kind: "essentials" | "guided_foundations";
}

export interface Theme3Pathway {
  id: Theme3PathwayId;
  label: string;
  prefix: Theme3PrefixEntry[];
}

export interface Theme3LibraryTree {
  schema_version: 2 | 3;
  pathways: Theme3Pathway[];
}

export interface Theme3Placement {
  pathway_id: Theme3PathwayId;
  theme_key: string;
  theme_title: string;
  subtheme_key: string | null;
  subtheme_name: string;
  part: number;
  part_count: number;
  is_leftover: "none" | "theme" | "pathway";
  order: number;
  meaning_count?: number;
  card_count?: number;
  /** A further part of "More words" that stands after every other lesson of the pathway. */
  end?: true;
  /** A part of "More words" that stands among the other lessons of the walk, at its own score. */
  float?: true;
}

/** Index-era lesson meta: everything Path/Library/Home need, WITHOUT full
 *  member payloads — those live in the sub-unit chunk. */
import { inventory, readSimpleFile, loadSimpleIndex, startCourseFiles, type EarlyRead } from "./simpleTreeInventory";
import { privateGuided,binding,sha256Hex } from "./alphaBinding";
import { checkReleasedChunk, checkTeachingChunk, usesOwnKeys, type Teaching } from "./teaching";
export interface LessonMeta {
  teaching?: Teaching[];
  cards?: { rid: string; fingerprint: string }[];
  required_patterns?: string[];
  p_mean?: number;
  id: string;
  /** Full membership key, required for ordinary lessons in content.v1 indexes. */
  content_key?: string;
  title: string;
  /** Authored one-line purpose, e.g. what the lesson helps you say.
   *  Optional content slot, emitted by the compiler once lines are authored;
   *  absent on today's indexes. Plain text, never generated in the app. */
  purpose?: string | null;
  theme: string;
  r: number;
  /** The already calculated placement. Kept as `c` for back-compat; it is read
   *  as it stands and never combined with legacy R. */
  c: number;
  /** Canonical metric names. All remain optional throughout the
   *  compatibility window; legacy fields below are still readable. */
  placement_mean?: number | null;
  conceptual_priority?: number | null;
  pooled_frequency?: number | null;
  term_frequency?: number | null;
  /** The disaggregated badge inputs. `cc` = raw
   *  conceptual-complexity mean (immutable, English-anchored); `f` = mean
   *  term-frequency score (0-10). Both OPTIONAL: absent on a
   *  legacy index (and `f` is null for a language with no frequency
   *  pass) — the metric badge falls back to the plain `c`/Complexity display
   *  then. */
  cc?: number | null;
  f?: number | null;
  order: number;
  seq: number;
  /** 1-based unit number (units of `unitSize` lessons). */
  unit: number;
  /** Zero-padded sub-unit id, e.g. "012a" — the chunk file this lesson's
   *  full members live in (chunks/<subunit>.json). */
  subunit: string;
  /** Tree layout: the lesson's tier within its sub-unit. The
   *  1-3-2-3-1 row shape hangs off this (tiers 1/5 = single full row,
   *  2/4 = three across, 3 = two across). Optional: pre-tier cached
   *  index.json simply renders the sub-unit as a flat stack. */
  tier?: 1 | 2 | 3 | 4 | 5;
  /** Score payload for placing a lesson in a unit. */
  pedagogy?: LessonPedagogy;
  /** Compiler marker used to identify protected Theme 3 prefix members. */
  essentials?: EssentialsMarker;
  /** Explicit null for protected rows in v2. Absent on legacy rows and shelves. */
  library?: Theme3Placement | null;
  m: MemberTriple[];
}

/** Eager per-language index (public/content/<lang>/index.json). */
export interface ContentIndex {
  profile_sha256?: string;
  language: string;
  /** Absent on legacy trees; declared schemes require valid ordinary keys. */
  lesson_id_scheme?: "content.v1";
  lessonCount: number;
  /** Lessons per unit. Each unit has one chunk file and one tier tree. */
  unitSize: number;
  /** A milestone review closes every Nth unit (default 5). Optional:
   *  pre-refactor cached indexes lack it. */
  milestoneEvery?: number;
  /** Content digest embedded in immutable index/chunk/search paths. */
  version: string;
  /** Member-triple format. Absent = legacy [nid, lemma, hash]. */
  member_format?: string;
  /** Search identity capability declared by the compiler after its join
   *  check: "explicit" | "fallback". Absent on
   *  exports compiled before the contract. Validated by searchIdentity. */
  identity_capability?: string;
  /** Reader surface tie picks: normalizedSurface(surface) -> winning nid.
   *  Absent on older bundles; without a pick the compiled order stands. */
  surface_picks?: Record<string, string>;
  /** Legacy indexes may carry this; new deploys keep it in manifest.json. */
  generated?: string;
  /** Per-unit display titles (compiler's domain-dominant scheme). A unit
   *  named after the dominant domain of its member lessons ("Food",
   *  "Food II"), or "Unit N" when it's genuine cross-theme mush. Optional:
   *  older cached indexes lack it — the path falls back to the
   *  root-lesson title then. */
  units?: UnitTitle[];
  lessons: LessonMeta[];
  library_tree?: Theme3LibraryTree;
  /** Language-scoped BONUS lessons ("Culture & Untranslatables")
   *  that live OUTSIDE the tiered path — the compiler emits them in this
   *  separate array (never in `lessons`, so they never touch unit numbering,
   *  tiers, or card hashes). The bundle digest still covers them. Present for a
   *  language that has scoped notions; absent otherwise. Every entry carries
   *  `subunit: "bonus"` so resolveSessionLesson / the Library detail fetch
   *  their members from the versioned bonus chunk like any sub-unit. The path
   *  renders them on a distinct "Culture" shelf and the Library as their own
   *  group; studying one reuses the normal lesson/session components. */
  bonus?: LessonMeta[];
  /** Coherent groups below the 15-term path minimum remain
   *  searchable and studyable in the Library while they await growth. They
   *  never participate in path units, tiers, or navigation order. */
  supplemental?: LessonMeta[];
}

/** A unit's compiler-assigned display title (index.json `units`). */
export interface UnitTitle {
  unit: number;
  title: string;
}

/** Lazy versioned sub-unit chunk:
 *  full member payloads keyed by lesson id. */
export interface ChunkFile {
  version: string;
  lessons: Record<string, LessonMember[]>;
  /** For each word class this chunk holds fewer than four of, the nearest
   *  same-class words from other units,
   *  so multiple choice fills a small class without another chunk. Optional:
   *  absent until the content build emits it. */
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
  progress_mapping?: string;
  progress_mapping_sha256?:string;
  /** 2 marks a v2 course: its gating, lakes, grammar
   *  eligibility and pathways must all load, or the course is unavailable. */
  course_format?: number;
  /** The tree's card → chunk locator,
   *  when the tree built one. */
  locator?: string;
  /** Lake checkpoints: the lake schedule and the
   *  eligibility of grammar topics, when the tree built them. The Reader has
   *  no section grants: once open, every section reads. */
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
/** Last manifest version by language. Replay needs the format before the index is cached. */
const lastManifestVersions = new Map<string, string>();
/** The version of the last manifest read this session for a language, or undefined. */
export function lastManifestVersionFor(lang: string): string | undefined {
  return lastManifestVersions.get(lang);
}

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
  lastManifestVersions.set(lang, manifest.version);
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

const PUBLIC_SAMPLE = PRODUCT.id === "omalang" && OMALANG_SAMPLE_BUILD;
export const COMPILED_LANGUAGES: LanguageCode[] = PUBLIC_SAMPLE
  ? [OMALANG_SAMPLE_LANGUAGE]
  : (Object.keys(LANGUAGE_NAMES) as LanguageCode[]).filter((code) => code !== OMALANG_SAMPLE_LANGUAGE);

function contentBase(lang: LanguageCode): string {
  return PUBLIC_SAMPLE && lang === OMALANG_SAMPLE_LANGUAGE ? "/sample-pack" : `/content/${lang}`;
}

// Device maintenance scans the previous four languages on Lab and YKIPolku.
// Omalang also knows about data from earlier releases with a different set.
export const SUPPORTED_LANGUAGES: readonly LanguageCode[] =
  PRODUCT.id === "omalang" ? COMPILED_LANGUAGES : ["sv", "fi", "ru", "de"];
export const PRODUCT_LANGUAGES = filterProductLanguages(COMPILED_LANGUAGES);
export const LANGUAGE_STORAGE_KEY = SETTING_STORAGE_KEYS.language;

/** Session-size preferences (Hard product rule: persisted globally, not per-lesson). */
export const LEARN_COUNT_OPTIONS = [5, 10, 15, 20] as const;
export type LearnCount = (typeof LEARN_COUNT_OPTIONS)[number];

export const REVIEW_COUNT_OPTIONS = [5, 10, 15, 20, 40, "all"] as const;
export type ReviewCount = Exclude<(typeof REVIEW_COUNT_OPTIONS)[number], "all"> | "all";

/** Review session lengths offered on Home.
 *  A subset of REVIEW_COUNT_OPTIONS, mirroring LEARN_COUNT_OPTIONS exactly;
 *  Settings still exposes the full list including 40 and "all", and both
 *  read and write the SAME stored preference. */
export const REVIEW_LENGTH_OPTIONS = [5, 10, 15, 20] as const;
export type ReviewLength = (typeof REVIEW_LENGTH_OPTIONS)[number];

// DEVICE preferences: session batch sizes describe this browser's interaction
// ergonomics and contain no learner history, so they intentionally stay global.
const LEARN_COUNT_STORAGE_KEY = SETTING_STORAGE_KEYS.learn_at_once;
const REVIEW_COUNT_STORAGE_KEY = "language-app-review-count";
export const DEFAULT_LEARN_COUNT: LearnCount = 5;
// The daily review cap shares the review session default of 10.
const DEFAULT_REVIEW_COUNT: ReviewCount = 10;

/** Read the persisted "Learn" session size, defaulting to 5 when unset. */
export function getStoredLearnCount(): LearnCount {
  if (typeof window === "undefined") return DEFAULT_LEARN_COUNT;
  const key = usesAccountSettings() ? accountOwnedStorageKey(LEARN_COUNT_STORAGE_KEY) : LEARN_COUNT_STORAGE_KEY;
  const stored = Number(readTabSetting("learn_at_once", () => localStore().getItem(key) ?? localStore().getItem(LEARN_COUNT_STORAGE_KEY)));
  if (LEARN_COUNT_OPTIONS.includes(stored as LearnCount)) {
    return stored as LearnCount;
  }
  return DEFAULT_LEARN_COUNT;
}

/** Persist the "Learn" session size for next visit. */
export function setStoredLearnCount(count: LearnCount, sync = true): void | Promise<void> {
  if (typeof window === "undefined") return;
  const key = usesAccountSettings() ? accountOwnedStorageKey(LEARN_COUNT_STORAGE_KEY) : LEARN_COUNT_STORAGE_KEY;
  const apply = () => {
    localStore().setItem(key, String(count));
  };
  if (sync && usesAccountSettings()) {
    return commitSyncedSetting({ key: "learn_at_once", value: count }, () => localStore().getItem(key) === String(count), apply);
  }
  apply();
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
  if (isJoinedArticle(prefix)) return afterJoinedArticle(value, prefix) === null ? joinMarker(prefix, value) : value;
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

/** Where a shown text stands: the card number or Pattern item, its bare text, the course, and an English line (1 from). */
export interface QuestionPlace {
  language?: string;
  version?: string;
  /** The card number, or a Pattern item id; a `guided-item:<id>[:<n>]` pseudo-member counts as its item. */
  id?: string;
  /** The card's target or the Pattern item's front.text. */
  bare?: string;
  /** 1-based line of the English side; left out on the target side. */
  line?: number;
}

/** The item id a pseudo-member around a Pattern item stands for (`guided-item:<id>[:<n>]`). */
function questionIdOf(id: string | undefined): string | undefined {
  if (!id) return undefined;
  if (!id.startsWith("guided-item:")) return id;
  const rest = id.slice("guided-item:".length);
  const end = rest.indexOf(":");
  return end === -1 ? rest : rest.slice(0, end);
}

/**
 * The text a screen shows, with the question mark a listed phrase asks for; never stored, and never in the spoken text.
 * One helper for both sides: leave `line` out for the target text, give the 1-based English line for the English side.
 * A text already ending in "?" keeps its one mark; another version, another text or a damaged row adds nothing.
 */
export function shownQuestion(text: string, place: QuestionPlace = {}): string {
  if (!text || text.endsWith("?")) return text;
  const id = questionIdOf(place.id);
  const course = id ? cardCourse(id) : undefined;
  const language = place.language ?? course?.language;
  const version = place.version ?? (course?.language === language ? course?.version : undefined) ??
    (language ? cachedContentIndex(language)?.version ?? lastManifestVersionFor(language) : undefined);
  const lines = listedQuestion(language ?? "", version, id, place.bare);
  if (!lines) return text;
  if (place.line !== undefined && !lines.includes(place.line)) return text;
  return `${text}?`;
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

/** Human-facing inflection values from the compiler's nested forms object.
 * Article/gender are rendered by the primary lemma and gender exercise, so
 * they are intentionally excluded from the auxiliary-form chips. */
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

export interface CardFormGroup {
  /** The line's part of speech; for lines that share one, the word as the line writes it. */
  heading: string | null;
  /** The heading is the word itself, not a part of speech. */
  isWord: boolean;
  forms: CanonicalForm[];
}

/** The cases of a pronoun that has no forms of its own, by their slot in `df`, in the order shown. */
const PRONOUN_CASES = [["sg.gen", "genitive_sg"], ["sg.part", "partitive_sg"], ["sg.ill", "illative_sg"]] as const;

/** Reads `df` itself: this file also reaches the server, where clozeForms (a React context) can't load. */
function pronounCases(df: unknown): CanonicalForm[] {
  if (!Array.isArray(df)) return [];
  return PRONOUN_CASES.flatMap(([slot, key]) => df
    .filter((pair) => Array.isArray(pair) && pair.length === 2 && pair[1] === slot && typeof pair[0] === "string" && pair[0].trim() !== "")
    .map((pair) => ({ label: humanizeFormKey(key), value: pair[0] as string })));
}

/** The forms of a card with lines, one group for each line that has any; null for a card without lines.
 *  Line 1 is the meaning the card teaches: where it has no forms, a side meaning's are not shown in
 *  their place. A pronoun then shows its cases from `df`, any other word none. `df` is made
 *  for checking answers and holds rare forms: nothing else of it is shown, and never without lines. */
export function cardFormGroups(member: LinedMember, language?: string): CardFormGroup[] | null {
  const words = lineMembers(member);
  if (!words) return null;
  if (canonicalForms(words[0]).length === 0) {
    const forms = words[0].npos === "pron" ? pronounCases(member.df) : [];
    return forms.length > 0 ? [{ heading: posLabel(words[0].npos), isWord: false, forms }] : [];
  }
  return words.flatMap((word) => {
    const forms = canonicalForms(word);
    if (forms.length === 0) return [];
    const isWord = words.filter((other) => posLabel(other.npos) === posLabel(word.npos)).length > 1;
    return [{ heading: isWord ? displayTarget(word, language) : posLabel(word.npos), isWord, forms }];
  });
}

/** Card fingerprint for error reports: the term stays hidden while the
 *  current card still renders exactly what was reported. English prompt +
 *  target + sorted synonym set — a content fix to ANY of them (including
 *  an English-side re-gloss) changes the
 *  fingerprint and automatically un-hides the term. */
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

/** 32-bit FNV-1a over UTF-8, as 8-char lowercase hex. MUST stay in
 *  sync with the compiler's fnv1a function because
 *  it keys reported-card fingerprint hashes in the lazy index. Note: BMP
 *  code points hash identically in both; the pipeline never emits astral
 *  characters in card fields. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  const bytes = new TextEncoder().encode(s);
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Fingerprint hash carried per member in index.json m-triples:
 *  fnv1a("en|target|sorted(syns)"), with "|def" appended when the card
 *  has a definition (legacy formula otherwise, so
 *  unretrofitted languages keep byte-identical hashes). MUST match
 *  the compiler's card_hash exactly. (JS default sort and
 *  Python sorted() agree for BMP strings.) */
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
const manifestInflight = new Map<LanguageCode, Promise<ContentManifest | null>>();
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

const theme3Selections = new WeakMap<ContentIndex, Theme3LibrarySelection>();
const warnedTheme3Versions = new Set<string>();

function selectValidatedTheme3Library(index: ContentIndex, enabled: boolean, cards = true): Theme3LibrarySelection {
  const result = selectTheme3Contract(index, enabled, cards);
  if (result.mode === "content-error") {
    throw new Error("Invalid content index for " + index.language + ": " + result.detail);
  }

  if (result.mode === "legacy" && result.reason === "refused") {
    const key = JSON.stringify([index.language, index.version]);
    if (!warnedTheme3Versions.has(key)) {
      warnedTheme3Versions.add(key);
      console.warn("Theme 3 library refused: falling back to legacy library.");
    }
  }
  const selection = result.mode === "legacy" ? { mode: result.mode, reason: result.reason } : result;
  if (enabled) theme3Selections.set(index, selection);
  return selection;
}

/** Use the full, unfiltered index for both display and lesson ownership. */
export function selectTheme3Library(
  index: ContentIndex,
  enabled = theme3BuildEnabled(),
): Theme3LibrarySelection {
  if (enabled) {
    const cached = theme3Selections.get(index);
    if (cached) return cached;
    validateContentIndex(index, index.language as LanguageCode);
  }
  return selectValidatedTheme3Library(index, enabled);
}

/**
 * A versioned content file is gone because the course was re-shipped while
 * this page was open: compile deletes the previous version's immutable
 * files. The stale index has already been dropped, so the next load (a
 * retry, or any navigation) picks up the new version.
 */
export class ContentVersionChangedError extends Error {
  readonly language: LanguageCode;
  readonly fromVersion: string;
  readonly toVersion: string;
  constructor(
    language: LanguageCode,
    fromVersion: string,
    toVersion: string
  ) {
    super("The course was updated while this page was open. Try again to load the new version.");
    this.language = language;
    this.fromVersion = fromVersion;
    this.toVersion = toVersion;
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
export async function throwIfStaleCourseVersion(
  lang: LanguageCode,
  version: string,
  response: Response
): Promise<void> {
  if (response.status === 404 || response.status === 410) {
    let current: unknown;
    try {
      const manifest = await fetch(`${contentBase(lang)}/manifest.json`, { cache: "no-store" });
      if (manifest.ok) current = ((await manifest.json()) as Partial<ContentManifest>).version;
    } catch {
      current = undefined;
    }
    if (typeof current === "string" && current.length > 0 && current !== version) {
      if (indexCache.get(lang)?.version === version) indexCache.delete(lang);
      throw new ContentVersionChangedError(lang, version, current);
    }
  }
}

async function staleVersionOr(
  lang: LanguageCode,
  version: string,
  response: Response,
  failure: Error
): Promise<never> {
  await throwIfStaleCourseVersion(lang, version, response);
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
    const promise = fetch(`${contentBase(lang)}/cardhash.${index.version}.json`)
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
  lastManifestVersions.clear();
  lakeManifestFiles.clear();
  courseLocatorFiles.clear();
  membershipByLanguage = new Map();
  membershipByIndex = new WeakMap();
  indexCache.clear();
  indexInflight.clear();
  manifestInflight.clear();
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

export async function readCourseJson(res:Response,lang:string,name:string) {
  const auth = inventory(lang);
  if (auth) return readSimpleFile(auth,name,res);
  if (!privateGuided()) return res.json();
  const pin=binding(lang).course?.[name];
  if (!pin || res.status!==200 || res.redirected) throw Error("Course file unavailable");
  const bytes=await res.arrayBuffer();
  if (await sha256Hex(bytes)!==pin) throw Error("Course digest differs");
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
}

/** A language's manifest, read no-store and remembered (rememberCourseManifest), shared while in
 *  flight. null on 404 (a tree without a manifest: loadIndex falls back to index.json). */
export async function loadCourseManifest(lang: LanguageCode): Promise<ContentManifest | null> {
  assertProductLanguage(lang, COMPILED_LANGUAGES);
  const auth = inventory(lang);
  const existing = manifestInflight.get(lang);
  if (existing) return existing;
  const promise = fetch(`${contentBase(lang)}/manifest.json`, { cache: "no-store" })
    .then(async (manifestRes): Promise<ContentManifest | null> => {
      if (!auth && manifestRes.status === 404) return null;
      if (!manifestRes.ok) {
        throwIfOfflineMiss(manifestRes, "manifest.json");
        throw new Error(`Failed to load content manifest for ${lang}: ${manifestRes.status}`);
      }
      const manifest = (await readCourseJson(manifestRes,lang,"manifest.json")) as Partial<ContentManifest>;
      if (typeof manifest.version !== "string" || manifest.version.length === 0) {
        throw new Error(`Invalid content manifest for ${lang}`);
      }
      if (auth && (auth.version !== manifest.version || manifest.course_format !== 2)) throw Error("Invalid course manifest");
      rememberCourseManifest(lang, manifest);
      return manifest as ContentManifest;
    })
    .finally(() => {
      if (manifestInflight.get(lang) === promise) manifestInflight.delete(lang);
    });
  manifestInflight.set(lang, promise);
  return promise;
}

/** Load the tiny manifest no-store, then cache its immutable versioned index.
 *  A missing manifest falls back to the transition-era legacy index. If the
 *  version changed, purge this language's stale chunk/search memory caches.
 *  `knownVersion`: the caller read the manifest this visit already (sentence
 *  practice), so fetch that version's index without reading it again (bug 5);
 *  if that version is gone, fall back to the manifest. */
export async function loadIndex(lang: LanguageCode, knownVersion?: string): Promise<ContentIndex> {
  assertProductLanguage(lang, COMPILED_LANGUAGES);
  const auth = inventory(lang);
  if (auth && knownVersion && knownVersion!==auth.version) throw Error("Stale course");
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
  const readIndex = async (indexRes: Response,name='index.json'): Promise<unknown> => {
    if (!indexRes.ok) {
      throwIfOfflineMiss(indexRes, "index");
      throw new Error(`Failed to load content index for ${lang}: ${indexRes.status}`);
    }
    return readCourseJson(indexRes,lang,name);
  };
  const fetchVersion = async (version: string): Promise<ContentIndex> => {
    const data = await readIndex(await fetch(`${contentBase(lang)}/index.${version}.json`),`index.${version}.json`);
    validateContentIndex(data, lang, version);
    return data;
  };
  let verified:ContentManifest|null=null;
  // A pinned course's small files come while its index is on its way. They belong to this load, and end with it.
  const stop = auth && new AbortController();
  let early: EarlyRead | undefined;
  const viaManifest = async (): Promise<ContentIndex> => {
    const manifest = verified = await loadCourseManifest(lang);
    if (manifest === null) {
      if(privateGuided())throw Error('Private manifest unavailable');
      const legacy = await readIndex(
        await fetch(`${contentBase(lang)}/index.json`, { cache: "no-store" })
      );
      validateContentIndex(legacy, lang);
      return legacy;
    }
    const index = fetchVersion(manifest.version);
    if (auth && stop) early = startCourseFiles(auth, stop.signal);
    return index;
  };
  const promise = (knownVersion && !auth && !privateGuided() ? fetchVersion(knownVersion).catch(viaManifest) : viaManifest())
    .then(async (data) => {
      // The release has checked every card of a pinned course, and this is its file. Where that isn't enough
      // (after a tree-2 version), loadSimpleIndex checks the cards.
      const tree = selectValidatedTheme3Library(data, theme3BuildEnabled(), !auth);
      if (auth) {
        await loadSimpleIndex(data,verified,auth,tree,early);
      } else if (data.library_tree?.schema_version === 3) {
        throw Error("Missing simple-tree inventory");
      } else if (privateGuided()) {
        const name="progress-mapping."+data.version+".json";
        const auth=binding(lang);
        if (!data.profile_sha256 || !data.library_tree || verified?.course_format!==2 ||
          auth.row.course_version!==data.version || verified.progress_mapping!==name ||
          verified.progress_mapping_sha256!==auth.course?.[name]) throw Error("Missing course bindings");
        const {bindMapping,priorIndex,validateTransition}=await import("./alphaContinuity");
        const mapping=bindMapping(data,await readCourseJson(await fetch(contentBase(lang)+"/"+name),lang,name));
        const old="index."+mapping.from_version+".json";
        const hash=auth.course?.[old];
        if(hash){
          const prior=await priorIndex(hash,async()=>{
            const response=await fetch(contentBase(lang)+"/"+old,{redirect:"error"});
            if(!response.ok)throw Error("Previous release unavailable");
            return response.arrayBuffer();
          });
          validateContentIndex(prior,lang,mapping.from_version);
          validateTransition(data,prior);
        }
        const locator=verified.locator;
        if(locator!=="locator."+data.version+".json")throw Error("Missing locator");
        const {locatorFromPublished}=await import("./courseLocator");
        if(!locatorFromPublished(await readCourseJson(await fetch(contentBase(lang)+"/"+locator),lang,locator),data.version,data))
          throw Error("Invalid locator");
      }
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
      stop?.abort();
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

let membershipByIndex = new WeakMap<ContentIndex, ReadonlySet<string>>();
let membershipByLanguage = new Map<LanguageCode, {
  version: string;
  promise: Promise<ReadonlySet<string>>;
}>();

function membershipForIndex(index: ContentIndex): ReadonlySet<string> {
  let ids = membershipByIndex.get(index);
  if (!ids) {
    ids = indexCardIds(index);
    membershipByIndex.set(index, ids);
  }
  return ids;
}

/** Reader membership needs no lesson chunks and usually no full course index. */
export async function loadCourseCardIds(lang: LanguageCode): Promise<ReadonlySet<string>> {
  assertProductLanguage(lang, COMPILED_LANGUAGES);
  const cache = membershipByLanguage;
  const warm = cachedContentIndex(lang);
  const remembered = lastManifestVersionFor(lang);
  if (warm?.language === lang && (remembered === undefined || remembered === warm.version)) {
    return membershipForIndex(warm);
  }

  const manifest = await loadCourseManifest(lang);
  const version = manifest?.version;
  if (version !== undefined && !/^[0-9A-Za-z_-]+$/.test(version)) {
    throw new Error("Invalid course membership version");
  }

  function checkCurrent(expected: string | undefined) {
    const current = lastManifestVersionFor(lang);
    if (cache !== membershipByLanguage || (expected !== undefined && current !== undefined && current !== expected)) {
      throw new Error("Course membership superseded");
    }
  }

  async function fromIndex() {
    const index = await loadIndex(lang, version);
    checkCurrent(index.version);
    if (index.language !== lang || (version !== undefined && index.version !== version)) {
      throw new Error("Course membership index mismatch");
    }
    return membershipForIndex(index);
  }

  checkCurrent(version);
  if (manifest === null || inventory(lang) || privateGuided()) return fromIndex();
  const existing = cache.get(lang);
  if (existing?.version === manifest.version) return existing.promise;

  async function resolve({ version, locator }: ContentManifest) {
    const stored = await persistedCourseCardIds(lang, version);
    checkCurrent(version);
    if (stored) return stored;
    if (locator === `locator.${version}.json`) {
      let ids: ReadonlySet<string> | undefined;
      try {
        const response = await fetch(`${contentBase(lang)}/${locator}`);
        if (response.ok) ids = cardIdsFromPublished(await response.json(), version);
      } catch {
        // Missing or unreadable compact metadata falls back to the index.
      }
      checkCurrent(version);
      if (ids) return ids;
    }
    return fromIndex();
  }

  const promise = resolve(manifest);
  cache.set(lang, { version: manifest.version, promise });
  try {
    return await promise;
  } catch (error) {
    if (cache.get(lang)?.promise === promise) cache.delete(lang);
    throw error;
  }
}

export function verifyTeaching(index:ContentIndex, data:ChunkFile, subunit:string) {
  checkTeachingChunk(index,data,subunit,memberFingerprint,m=>cardHash(m.en,m.target,m.syns,m.def,m.teaching_cue_en));
}

/** The release has checked every card where the words have their own keys. Any other course is checked here in full. */
function checkChunk(index:ContentIndex, data:ChunkFile, subunit:string) {
  (usesOwnKeys(index) ? checkReleasedChunk : verifyTeaching)(index,data,subunit);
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
  assertProductLanguage(lang, COMPILED_LANGUAGES);
  const key = `${lang}:${version}:${subunit}`;
  const cached = chunkCache.get(key);
  if (cached) return Promise.resolve(cached);

  const existing = chunkInflight.get(key);
  if (existing) return existing;

  const promise = fetch(
    `${contentBase(lang)}/chunks/${version}/${subunit}.json`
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
      return readCourseJson(res,lang,"chunks/"+version+"/"+subunit+".json") as Promise<ChunkFile>;
    })
    .then(async (data) => {
      validateChunkFile(data, lang, subunit, version, false);
      const source = cachedContentIndex(lang);
      if (source?.version === version) checkChunk(source,data,subunit);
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
  assertProductLanguage(lang, COMPILED_LANGUAGES);
  const key = `${lang}:${version}:${subunit}`;
  const cached = chunkCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = chunkInflight.get(key);
  if (existing) return existing;
  return fetch(`${contentBase(lang)}/chunks/${version}/${subunit}.json`, { signal }).then(async (res) => {
    if (!res.ok) {
      throwIfOfflineMiss(res, `chunks/${version}/${subunit}.json`);
      throw new Error(`Failed to load chunk ${subunit} for ${lang}: ${res.status}`);
    }
    const data: unknown = await readCourseJson(res,lang,"chunks/"+version+"/"+subunit+".json");
    validateChunkFile(data, lang, subunit, version, false);
      const source = cachedContentIndex(lang);
      if (source?.version === version) checkChunk(source,data,subunit);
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

  const promise = fetch(`${contentBase(lang)}/search.${index.version}.json`)
    .then(async (res) => {
      if (!res.ok) {
        await staleVersionOr(
          lang,
          index.version,
          res,
          new Error(`Failed to load search corpus for ${lang}: ${res.status}`)
        );
      }
      return readCourseJson(res,lang,"search."+index.version+".json") as Promise<SearchFile>;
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
  const productDefault = getProductDefaultLanguage(COMPILED_LANGUAGES);
  if (typeof window === "undefined") return productDefault;
  const stored = readTabSetting("language", () => localStore().getItem(
    accountOwnedStorageKey(LANGUAGE_STORAGE_KEY)
  ));
  if (stored && PRODUCT_LANGUAGES.includes(stored as LanguageCode)) {
    return stored as LanguageCode;
  }
  return productDefault;
}

/** The course language stored for one namespace, or null when none is stored
 *  or it is not a language of this product. No product default. The guest
 *  pick is storedLanguageFor(ANONYMOUS_ACCOUNT_ID). */
export function storedLanguageFor(accountId: string): LanguageCode | null {
  if (typeof window === "undefined") return null;
  const stored = localStore().getItem(accountOwnedStorageKey(LANGUAGE_STORAGE_KEY, accountId));
  return stored && PRODUCT_LANGUAGES.includes(stored as LanguageCode) ? (stored as LanguageCode) : null;
}

/** A link's explicit Omalang language takes precedence over the stored choice.
 * An excluded language uses the release default without writing a preference. */
export function linkedLanguageOrDefault(requested: string | null | undefined): LanguageCode | null {
  if (PRODUCT.id !== "omalang" || requested == null) return null;
  return PRODUCT_LANGUAGES.find((code) => code === requested)
    ?? getProductDefaultLanguage(COMPILED_LANGUAGES);
}

/** Grammar lesson and concept ids begin with their course code. */
export function grammarLinkLanguage(id: string | undefined): LanguageCode | null {
  if (!id) return null;
  const prefix = id.split("-", 1)[0];
  return linkedLanguageOrDefault(COMPILED_LANGUAGES.find((code) => code === prefix));
}

/** Persist the language preference for next visit. A course this build names
 *  file by file keeps its in-memory caches when the language changes; any
 *  other course's caches are cleared so the next reads fetch it again
 *  (revision 9). */
export function setStoredLanguage(lang: LanguageCode, sync = true): void | Promise<void> {
  assertProductLanguage(lang, COMPILED_LANGUAGES);
  if (typeof window === "undefined") return;
  const key = accountOwnedStorageKey(LANGUAGE_STORAGE_KEY);
  const apply = () => {
    localStore().setItem(key, lang);
    // A course that this build names file by file can't change while the page is open, and every cache is kept by
    // language: a course already read stays. Any other course is read again (revision 9).
    if (!inventory(lang)) clearContentCaches();
    // The course switch is the one place where a course language's default
    // appearance is resolved again (it shows at the switch, never mid-lesson).
    recordCourseLanguage(lang);
  };
  if (sync && usesAccountSettings()) {
    return commitSyncedSetting({ key: "language", value: lang }, () => localStore().getItem(key) === lang, apply);
  }
  apply();
  if (usesAccountSettings()) recordTabSetting("language", lang);
}

/** Find one lesson's meta by id within an already-loaded index. */
export function findLessonMeta(
  index: ContentIndex,
  lessonId: string
): LessonMeta | undefined {
  // Bonus lessons live in `index.bonus`, not `index.lessons`;
  // check both so studying/opening one flows through the unchanged session and
  // Library-detail code paths (they resolve via findLessonMeta -> loadChunk).
  return (
    index.lessons.find((l) => l.id === lessonId) ??
    index.bonus?.find((l) => l.id === lessonId) ??
    index.supplemental?.find((l) => l.id === lessonId)
  );
}

/** Virtual-lesson ids for unit sessions: "unit:<n>" reviews a whole unit
 * . "unit:<n>:a" — the old
 *  20-lesson era's half-unit checkpoint — still resolves for stale URLs. */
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

/** "milestone:<k>" reviews units (k-1)*milestoneEvery+1 .. k*
 *  milestoneEvery — a wide review gate rendered as its own path card. */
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

/** Virtual "Words from Reading" id: "reading:<lang>". The same
 *  staging mechanism as "custom:<lang>" over the same event log, split by the
 *  add's `source`. Two ids rather than one list because the two fill at
 *  incomparable rates -- a first section can surface 247 new headwords where
 *  search adds one at a time -- so merging them buries every deliberate pick
 *  under a chapter of incidental ones. */
export function isReadingSessionId(id: string): boolean {
  return id.startsWith("reading:");
}

/** The Words from Reading session id for a language. */
export function readingSessionId(lang: string): string {
  return `reading:${lang}`;
}

/** Virtual "missed words" practice id (v3b): the recap's own Again words, in its order. */
export const MISSED_PRACTICE_MAX = 18;          // 10 + 18 × 26 + 17 = 495 chars for ULID nids
const MISSED_ID_MAX_LENGTH = 512;               // the app's usual id bound (pathwayNavigation.ts:71)
const MISSED_NID = /^[A-Za-z0-9_-]+$/;
const MISSED_SESSION_ID = /^missed:([a-z]{2}):([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)$/;
export function isMissedSessionId(id: string): boolean { return id.startsWith("missed:"); }

export function missedSessionId(lang: string, nids: readonly string[]): string | null {
  if (!/^[a-z]{2}$/.test(lang)) return null;
  const taken = new Set<string>();
  let id = `missed:${lang}:`;
  for (const nid of nids) {
    if (!MISSED_NID.test(nid) || taken.has(nid)) continue;
    const next = taken.size ? "." + nid : nid;
    if (id.length + next.length > MISSED_ID_MAX_LENGTH) break;
    id += next;
    taken.add(nid);
    if (taken.size === MISSED_PRACTICE_MAX) break;
  }
  return taken.size ? id : null;
}

export function parseMissedSessionId(id: string): { lang: string; nids: string[] } | null {
  if (id.length > MISSED_ID_MAX_LENGTH) return null;
  const match = MISSED_SESSION_ID.exec(id);
  if (!match) return null;
  const nids = match[2].split(".");
  if (nids.length > MISSED_PRACTICE_MAX || new Set(nids).size !== nids.length) return null;
  return { lang: match[1], nids };
}

/**
 * The language a session id names, or null when it names none.
 *
 * Four virtual ids carry their language in the id itself — `custom:`,
 * `reading:`, `missed:` and `daily:` — and for those the id is the authority, not the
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
  const requested = virtualSessionLanguage(id);
  return PRODUCT_LANGUAGES.find((code) => code === requested) ?? null;
}

function virtualSessionLanguage(id: string): string | undefined {
  const [kind, language] = id.split(":", 2);
  if (["custom", "reading", "daily", "missed"].includes(kind)) return language;
}

/** Tree lesson ids emitted by the compiler end in ":<language>". */
export function lessonLinkLanguage(id: string): LanguageCode | null {
  if (PRODUCT.id !== "omalang") return sessionLanguageOf(id);
  const separator = id.lastIndexOf(":");
  const suffix = id.slice(separator + 1);
  const compiledSuffix = separator >= 0
    ? COMPILED_LANGUAGES.find((code) => code === suffix)
    : undefined;
  return linkedLanguageOrDefault(virtualSessionLanguage(id) ?? compiledSuffix);
}

/** A displaced Omalang virtual session opens the same kind in the release default. */
export function canonicalSessionRouteId(id: string): string {
  if (PRODUCT.id !== "omalang") return id;
  const requested = virtualSessionLanguage(id);
  const separator = id.indexOf(":");
  if (requested === undefined || id.slice(separator + 1) !== requested ||
      !COMPILED_LANGUAGES.some((code) => code === requested)) return id;
  const course = linkedLanguageOrDefault(requested);
  return course === null || course === requested ? id : id.slice(0, separator + 1) + course;
}

/** Language-qualified virtual id for the global daily learning loop. */
export function isDailySessionId(id: string): boolean {
  return id.startsWith("daily:");
}

export function isVirtualSessionId(id: string): boolean {
  return isUnitSessionId(id) || isCustomSessionId(id) || isReadingSessionId(id) ||
    isMissedSessionId(id) || isDailySessionId(id);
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
  id: string,
  loadChunkFn: (subunit: string) => Promise<ChunkFile> = (subunit) =>
    loadChunk(index.language as LanguageCode, subunit)
): Promise<Lesson | undefined> {
  const lang = index.language as LanguageCode;
  if (!isUnitSessionId(id)) {
    const meta = findLessonMeta(index, id);
    if (!meta) return undefined;
    const chunk = await loadChunkFn(meta.subunit);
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
  const chunks = await Promise.all(subunits.map((su) => loadChunkFn(su)));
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
