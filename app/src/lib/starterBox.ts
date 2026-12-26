/**
 * Minimal offline content for the Omalang installer.
 *
 * A box holds one language's map files and the first 60 lessons, with the
 * chunk files those lessons need: no practice sentences and no word search.
 * The lessons are the ones the app itself walks for a new learner (Home and
 * the Trail). Under active lakes that walk is `simulateLakeWalk`, never a
 * slice of the course path; a tree that names neither gating file keeps the
 * course path.
 *
 * Pure: no fs, DOM, fetch, IndexedDB, process or clock. The CLI supplies
 * `present` and does every read and write. Erasable TypeScript only: this
 * module is also loaded by plain Node 24 type stripping.
 */
import {
  validateCourseGating,
  type CourseGating,
  type LessonProgressView,
} from "@/lib/courseGating";
import type { ContentIndex, LessonMeta } from "@/lib/content";
import { validateLakeSchedule, type LakeSchedule, type LakeUnlock } from "@/lib/lakeSchedule";
import { lakesDue } from "@/lib/lakeState";
import { simulateLakeWalk } from "@/lib/offline/downloadRange";
import { deriveCoursePath } from "@/lib/pathOrder";

export const STARTER_LESSON_COUNT = 60;

/**
 * A language manifest as the box reads it: the version field every manifest
 * has, plus whatever file names the tree names (content.ts declares the ones
 * the app reads; the box reads only its own list and never search_shards).
 */
export interface StarterBoxManifest {
  readonly version: string;
  readonly [key: string]: unknown;
}

export interface StarterLessonInput {
  readonly manifest: StarterBoxManifest;
  readonly index: ContentIndex;
  /** The parsed course-gating file, or absent when the manifest names none. */
  readonly courseGating: unknown;
  /** The parsed lakes file, or absent when the manifest names none. */
  readonly lakes: unknown;
  readonly count?: number;
}

export type StarterLessonMode = "lakes" | "course-path";

export type StarterBoxFailureReason =
  | "manifest-invalid"
  | "index-invalid"
  | "version-mismatch"
  | "lake-files-partial"
  | "count-invalid"
  | "gating-invalid"
  | "lakes-invalid"
  | "short-walk"
  | "long-walk"
  | "duplicate-lesson"
  | "missing-lesson"
  | "missing-subunit";

export type StarterLessonSelection =
  | {
      readonly ok: true;
      readonly mode: StarterLessonMode;
      readonly lessonIds: string[];
      readonly subunits: string[];
    }
  | {
      readonly ok: false;
      readonly reason: StarterBoxFailureReason;
      readonly detail?: string;
    };

function fail(reason: StarterBoxFailureReason, detail?: string): StarterLessonSelection {
  return detail === undefined ? { ok: false, reason } : { ok: false, reason, detail };
}

/** A manifest naming of `key`: null absent, a name, or undefined malformed. */
function manifestNamedFile(manifest: StarterBoxManifest, key: string): string | null | undefined {
  const value = manifest[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0) return undefined;
  return value;
}

/** Every lesson the tree carries, in the order rangeLessons and progressView read. */
function allLessonMetas(index: ContentIndex): LessonMeta[] | null {
  const lists = [index.lessons, index.bonus ?? [], index.supplemental ?? []];
  const metas: LessonMeta[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) return null;
    for (const meta of list) {
      if (!meta || typeof meta !== "object" || typeof meta.id !== "string") return null;
      metas.push(meta);
    }
  }
  return metas;
}

function finishSelection(
  mode: StarterLessonMode,
  lessonIds: readonly string[],
  metas: ReadonlyMap<string, LessonMeta>,
  count: number
): StarterLessonSelection {
  if (lessonIds.length < count) return fail("short-walk", `${lessonIds.length} of ${count}`);
  if (lessonIds.length > count) return fail("long-walk", `${lessonIds.length} of ${count}`);
  const seen = new Set<string>();
  const subunits: string[] = [];
  const seenSubunits = new Set<string>();
  for (const lessonId of lessonIds) {
    if (typeof lessonId !== "string") return fail("index-invalid", "lesson id is not a string");
    if (seen.has(lessonId)) return fail("duplicate-lesson", lessonId);
    seen.add(lessonId);
    const meta = metas.get(lessonId);
    if (!meta) return fail("missing-lesson", lessonId);
    if (typeof meta.subunit !== "string" || meta.subunit.length === 0) {
      return fail("missing-subunit", lessonId);
    }
    if (!seenSubunits.has(meta.subunit)) {
      seenSubunits.add(meta.subunit);
      subunits.push(meta.subunit);
    }
  }
  return { ok: true, mode, lessonIds: [...lessonIds], subunits };
}

/**
 * The first `count` lessons a new learner walks, exactly as the app orders
 * them:
 * - manifest names both course_gating and lakes: walk the lake simulation from
 *   scratch, with Access at n = 0 (nothing granted yet);
 * - manifest names exactly one: fail closed (never fall back to a slice);
 * - manifest names neither: the first `count` ids of the course path.
 *
 * Fails, rather than shortening, on a walk shorter than `count`, a duplicate,
 * an id missing from the index, or a selected lesson without a subunit.
 */
export function selectStarterLessons(input: StarterLessonInput): StarterLessonSelection {
  const { manifest, index } = input;
  const count = input.count ?? STARTER_LESSON_COUNT;
  if (!manifest || typeof manifest !== "object" || typeof manifest.version !== "string" || manifest.version.length === 0) {
    return fail("manifest-invalid", "manifest.version is missing");
  }
  if (!index || typeof index !== "object" || typeof index.version !== "string" || !Array.isArray(index.lessons)) {
    return fail("index-invalid", "index.version or index.lessons is missing");
  }
  if (index.version !== manifest.version) {
    return fail("version-mismatch", `index ${index.version} is not manifest ${manifest.version}`);
  }
  if (!Number.isInteger(count) || count <= 0) return fail("count-invalid", String(count));

  const gatingFile = manifestNamedFile(manifest, "course_gating");
  const lakesFile = manifestNamedFile(manifest, "lakes");
  if (gatingFile === undefined || lakesFile === undefined) {
    return fail("manifest-invalid", "a gating or lakes file name is not a string");
  }
  if ((gatingFile === null) !== (lakesFile === null)) {
    return fail("lake-files-partial", "course_gating and lakes must be named together");
  }

  const metas = allLessonMetas(index);
  if (!metas) return fail("index-invalid", "a lesson entry has no string id");
  const byId = new Map<string, LessonMeta>();
  for (const meta of metas) byId.set(meta.id, meta);

  if (gatingFile === null) {
    const ids = deriveCoursePath(index.lessons).lessons.map((lesson) => lesson.id);
    return finishSelection("course-path", ids.slice(0, count), byId, count);
  }

  let gating: CourseGating | null;
  try {
    gating = validateCourseGating(
      input.courseGating,
      manifest.version,
      index.library_tree?.schema_version === 3 ? index : undefined
    );
  } catch {
    gating = null;
  }
  if (!gating) return fail("gating-invalid", "the course-gating file is missing or for another version");

  let schedule: LakeSchedule | null;
  try {
    schedule = validateLakeSchedule(input.lakes, gating);
  } catch {
    schedule = null;
  }
  if (!schedule) return fail("lakes-invalid", "the lakes file is missing or for another version");

  // The view rangeLessons uses for its from-scratch walk, and progressView's
  // orderKey: nothing complete, nothing started, (order, seq) from the index.
  const progress: LessonProgressView = {
    complete: () => false,
    started: () => false,
    orderKey: (lessonId) => {
      const meta = byId.get(lessonId);
      return [meta?.order ?? 0, meta?.seq ?? 0] as const;
    },
  };

  // What lakeEvaluation grants a new learner at n = 0: the unlocks of the
  // lakes due then (there are none before the first lake).
  const access: Set<LakeUnlock> = new Set();
  for (const lake of lakesDue(schedule, 0)) for (const unlock of lake.unlocks) access.add(unlock);

  const walked = simulateLakeWalk(
    gating,
    progress,
    access,
    new Set<string>(),
    schedule.lakes,
    0,
    count,
    metas.length + 1
  );
  return finishSelection("lakes", walked, byId, count);
}

const MANIFEST_FILE_KEYS = [
  "outline",
  "membership",
  "pedagogy",
  "locator",
  "grammar_eligibility",
  "course_gating",
  "progress_mapping",
  "lakes",
] as const;

/** Optional tree-root files the box carries whole when the tree ships them. */
const OPTIONAL_ROOT_FILES = ["pathways.v1.json", "theme_sizes.v1.json"] as const;

const PRODUCT_POINTER = "product.json";
const GRAMMAR_POINTER = "grammar/catalog.pointer.json";

/** Never part of a box, at the language root or in a language folder. */
const FORBIDDEN_ROOT_FILES: readonly string[] = [
  "calibration-pool.json",
  "pathways.v0.json",
  "build-flags.v1.json",
  "course-build-manifest.v1.json",
];

const FORBIDDEN_DIRECTORIES: readonly string[] = [
  "sentences/",
  "search/",
  "grammar-fixture/",
  "examples/",
];

/** A file name the box may use: one plain segment, never a path. */
export function isPlainFileName(name: string): boolean {
  if (typeof name !== "string" || name.length === 0) return false;
  if (name === "." || name === "..") return false;
  if (name.includes("/") || name.includes("\\") || name.includes(":")) return false;
  return true;
}

/**
 * Whether a content path must never enter a box. Accepts both content-root
 * paths ("fi/chunks/<v>/001.json") and language-relative ones
 * ("chunks/<v>/001.json"), so `starterBoxPaths` and the CLI check the same
 * thing. A chunk must sit under chunks/<courseVersion>/; without the version
 * the answer is fail closed.
 */
export function isForbiddenBoxPath(path: string, courseVersion?: string): boolean {
  if (typeof path !== "string" || path.length === 0) return true;
  if (path.startsWith("/") || path.includes("\\")) return true;
  if (/^[A-Za-z]:/.test(path)) return true;
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "..") return true;
    if (/^[A-Za-z]:/.test(segment)) return true;
  }
  const candidates = [path];
  if (segments.length > 1) candidates.push(segments.slice(1).join("/"));
  for (const candidate of candidates) {
    if (candidate.length === 0) continue;
    if (candidate === "index.json") return true;
    if (candidate === "search.json" || /^search\.[^/]*\.json$/.test(candidate)) return true;
    for (const directory of FORBIDDEN_DIRECTORIES) {
      if (candidate === directory.slice(0, -1) || candidate.startsWith(directory)) return true;
    }
    if (FORBIDDEN_ROOT_FILES.includes(candidate)) return true;
    if (candidate === "chunks" || candidate.startsWith("chunks/")) {
      if (typeof courseVersion !== "string" || courseVersion.length === 0) return true;
      const chunkPrefix = `chunks/${courseVersion}/`;
      if (!candidate.startsWith(chunkPrefix) || candidate.length === chunkPrefix.length) return true;
    }
  }
  return false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** grammar/<release path>, held under grammar/releases/ with plain segments. */
function grammarReleaseFile(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`starterBoxPaths: grammar/catalog.pointer.json has no ${field}`);
  }
  if (!value.startsWith("releases/")) {
    throw new Error(`starterBoxPaths: grammar ${field} must stay under grammar/releases/`);
  }
  for (const segment of value.split("/")) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(`starterBoxPaths: grammar ${field} is not a plain relative path`);
    }
    if (segment.includes("\\") || segment.includes(":")) {
      throw new Error(`starterBoxPaths: grammar ${field} is not a plain relative path`);
    }
  }
  return `grammar/${value}`;
}

export interface StarterBoxPathsInput {
  readonly language: string;
  readonly manifest: StarterBoxManifest;
  /** The parsed product.json, or null when the tree has none. */
  readonly product: unknown;
  /** The parsed grammar/catalog.pointer.json, or null when the tree has none. */
  readonly grammarPointer: unknown;
  /** Whether a content-root-relative POSIX path names an existing file. */
  readonly present: (path: string) => boolean;
  readonly subunits: readonly string[];
}

/**
 * The exact content-root-relative files a box holds, sorted. Every path is
 * language-prefixed ("fi/chunks/..."). A required path that `present` reports
 * missing, or that `isForbiddenBoxPath` rejects, throws: a box is never
 * silently short.
 */
export function starterBoxPaths(input: StarterBoxPathsInput): string[] {
  const { language, manifest, product, grammarPointer, present, subunits } = input;
  if (
    typeof language !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(language) ||
    language === "." ||
    language === ".."
  ) {
    throw new Error("starterBoxPaths: language is not a plain folder name");
  }
  if (!manifest || typeof manifest !== "object") {
    throw new Error("starterBoxPaths: manifest is missing");
  }
  const version = manifest.version;
  if (typeof version !== "string" || version.length === 0 || !isPlainFileName(`index.${version}.json`)) {
    throw new Error("starterBoxPaths: manifest.version is not a usable content version");
  }
  if (typeof present !== "function") throw new Error("starterBoxPaths: present is required");
  if (!Array.isArray(subunits)) throw new Error("starterBoxPaths: subunits is required");

  const paths = new Set<string>();
  const add = (relative: string) => {
    paths.add(`${language}/${relative}`);
  };

  add("manifest.json");
  add(`index.${version}.json`);

  for (const key of MANIFEST_FILE_KEYS) {
    const name = manifestNamedFile(manifest, key);
    if (name === null) continue;
    if (name === undefined || !isPlainFileName(name)) {
      throw new Error(`starterBoxPaths: manifest ${key} is not a plain file name`);
    }
    add(name);
  }

  if (present(`${language}/${PRODUCT_POINTER}`)) {
    add(PRODUCT_POINTER);
    const record = asRecord(product);
    if (!record) throw new Error("starterBoxPaths: product.json is present but its contents were not provided");
    const name = record.path;
    if (typeof name !== "string" || !isPlainFileName(name)) {
      throw new Error("starterBoxPaths: product.json path is not a plain file name");
    }
    add(name);
  }

  for (const name of OPTIONAL_ROOT_FILES) {
    if (present(`${language}/${name}`)) add(name);
  }

  for (const subunit of subunits) {
    if (typeof subunit !== "string" || !isPlainFileName(subunit)) {
      throw new Error(`starterBoxPaths: subunit ${String(subunit)} is not a plain file name`);
    }
    add(`chunks/${version}/${subunit}.json`);
  }

  if (present(`${language}/${GRAMMAR_POINTER}`)) {
    add(GRAMMAR_POINTER);
    const record = asRecord(grammarPointer);
    if (!record) {
      throw new Error("starterBoxPaths: grammar/catalog.pointer.json is present but its contents were not provided");
    }
    add(grammarReleaseFile(record.catalog_path, "catalog_path"));
    add(grammarReleaseFile(record.release_receipt_path, "release_receipt_path"));
  }

  const sorted = [...paths].sort();
  for (const path of sorted) {
    if (isForbiddenBoxPath(path, version)) {
      throw new Error(`starterBoxPaths: forbidden path ${path}`);
    }
    if (!present(path)) {
      throw new Error(`starterBoxPaths: required file is missing: ${path}`);
    }
  }
  return sorted;
}

export interface ContentListInput {
  readonly language: string;
  readonly courseVersion: string;
  readonly files: readonly {
    readonly path: string;
    readonly size: number;
    readonly sha256: string;
  }[];
}

export interface ContentListFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  /** Reserved for later pack files: one list serves downloads and the installer. */
  readonly pack: null;
  readonly offset: null;
}

export interface ContentList {
  readonly schema: "omalang-content-list-v1";
  readonly language: string;
  readonly course_version: string;
  readonly files: ContentListFile[];
}

/** One language's file list for one course version, sorted by path. */
export function contentList(input: ContentListInput): ContentList {
  const files = [...input.files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => ({
      path: file.path,
      size: file.size,
      sha256: file.sha256,
      pack: null,
      offset: null,
    }));
  return {
    schema: "omalang-content-list-v1",
    language: input.language,
    course_version: input.courseVersion,
    files,
  };
}
