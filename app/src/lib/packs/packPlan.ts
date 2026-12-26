/**
 * Pack plan: which release file goes into which pack.
 *
 * Input is one language release as the release inventory names it
 * (scripts/content/build-release-size-manifest.cjs `componentLists`: the
 * lessons, search and grammar files) plus what the release itself names:
 * manifest.json's files, every lesson's chunk, the grammar pointer's
 * catalogue and receipt, and every object the sentence root references.
 * A file the release names must exist (`present`), or the plan fails: a
 * published pointer never names packs a learner cannot complete. Output is
 * the packs of `PACK_NAMES`, each a sorted list of member paths under
 * /content/<language>/, every path in exactly one pack, every path of the
 * form its pack allows (the publication allowlist).
 *
 * Starter boundary: the first `STARTER_LESSONS` lessons the app walks for a
 * new learner (`selectStarterLessons`, the desktop starter box's rule) for
 * flashcards, and the sentence release's beginner index (path-rank-v1, which
 * holds the sentences with path rank below its `lessons`, required to be
 * `STARTER_LESSONS`) for sentences.
 *
 * Pure: no fs, fetch, DOM, crypto or clock. Erasable TypeScript only.
 */
import { selectStarterLessons, type StarterBoxManifest } from "@/lib/starterBox";
import type { ContentIndex } from "@/lib/content";
import {
  PACK_NAMES,
  STARTER_LESSONS,
  STARTER_PACKS,
  isPackMemberPath,
  isSha256,
  type PackName,
} from "@/lib/packs/packFormat";
import { isReleaseVersion } from "./release-name.cjs";

export class PackPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackPlanError";
  }
}

export interface ReleaseInventory {
  readonly language: string;
  /** Parsed manifest.json. */
  readonly manifest: StarterBoxManifest;
  /** Parsed index.<version>.json. */
  readonly index: ContentIndex;
  /** Parsed course-gating and lakes files, or undefined when the manifest names none. */
  readonly courseGating: unknown;
  readonly lakes: unknown;
  /** The release inventory's component file lists (paths under the language folder). */
  readonly lessons: readonly string[];
  readonly search: readonly string[];
  readonly grammar: readonly string[];
  /** Parsed grammar/catalog.pointer.json, or null without a pointer. */
  readonly grammarPointer: unknown;
  /** Text of sentences/manifest.json, or null without a sentence release. */
  readonly sentenceManifest: string | null;
  /** Text of sentences/objects/<hash>.json, or null when that object file is absent. */
  readonly sentenceObject: (hash: string) => string | null;
  /** Whether a path under the language folder is an existing regular file. */
  readonly present: (path: string) => boolean;
}

export interface PlannedPack {
  readonly name: PackName;
  readonly starter: boolean;
  readonly paths: readonly string[];
}

export interface ReleasePlan {
  readonly language: string;
  readonly courseVersion: string;
  readonly sentenceRoot: string | null;
  readonly grammarRelease: string | null;
  /** Non-empty packs only, in PACK_NAMES order. */
  readonly packs: readonly PlannedPack[];
  /** The SHA-256 the release itself names for a member (sentence objects, grammar catalogue and receipt). */
  readonly expectedSha256: ReadonlyMap<string, string>;
}

/** The manifest.json keys that name one file each (starterBox.ts MANIFEST_FILE_KEYS). */
const ROLE_KEYS = ["outline", "membership", "pedagogy", "locator", "grammar_eligibility", "course_gating", "lakes", "progress_mapping"] as const;
/** Versioned lesson files the inventory knows (build-release-size-manifest.cjs LESSON_KINDS). */
const LESSON_KINDS = ["index", "cardhash", "course-gating", "lakes", "progress-mapping", "locator", "outline", "membership", "pedagogy"];
/** Fixed-name lesson and map files the inventory knows. */
const FIXED_FILES = [
  "manifest.json",
  "beginner.v1.json",
  "core-injections.v1.json",
  "foundations.v1.json",
  "pathways.v1.json",
  "pathways.v0.json",
];

function objectPath(hash: string): string {
  return `sentences/objects/${hash}.json`;
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new PackPlanError(`${label} is not valid JSON`);
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PackPlanError(`${label} is not an object`);
  return value as Record<string, unknown>;
}

function hashField(value: unknown, label: string): string {
  if (!isSha256(value)) throw new PackPlanError(`${label} is not a sha256`);
  return value;
}

function plainJsonName(value: unknown): value is string {
  return typeof value === "string" && isPackMemberPath(value) && !value.includes("/") && value.endsWith(".json");
}

/** One segment under `prefix`, ending in .json. */
function underOne(path: string, prefix: string): boolean {
  if (!path.startsWith(prefix)) return false;
  const rest = path.slice(prefix.length);
  return rest.length > ".json".length && !rest.includes("/") && rest.endsWith(".json");
}

/** The object hashes one sentence object names, by its kind (the release's structure). */
function sentenceReferences(doc: Record<string, unknown>, isRoot: boolean, label: string): string[] {
  const refs: unknown[] = [];
  const values = (value: unknown, what: string) => Object.values(asRecord(value, `${label} ${what}`));
  if (isRoot) {
    for (const key of ["weights", "ranks", "shards", "ordinal_pages"]) if (doc[key] !== undefined) refs.push(doc[key]);
    // metadata and postings are either a hash or an inline index document (sentenceStorageTypes.ts SentenceRoot).
    for (const key of ["metadata", "postings"]) {
      const value = doc[key];
      if (value === undefined) continue;
      if (typeof value === "string") refs.push(value);
      else refs.push(...sentenceReferences(asRecord(value, `${label} ${key}`), false, `${label} ${key}`));
    }
    if (doc.bootstrap !== undefined) {
      const bootstrap = asRecord(doc.bootstrap, `${label} bootstrap`);
      if (!Array.isArray(bootstrap.head)) throw new PackPlanError(`${label} bootstrap head is not a list`);
      for (const entry of bootstrap.head) refs.push(Array.isArray(entry) ? entry[0] : undefined);
      if (bootstrap.rest !== undefined) refs.push(bootstrap.rest);
    }
  } else {
    switch (doc.kind) {
      case "directory":
        refs.push(...values(doc.children, "children"));
        break;
      case "bootstrap-directory":
        if (!Array.isArray(doc.pages)) throw new PackPlanError(`${label} pages is not a list`);
        for (const entry of doc.pages) refs.push(Array.isArray(entry) ? entry[0] : undefined);
        break;
      case "bootstrap":
        if (!Array.isArray(doc.rows)) throw new PackPlanError(`${label} rows is not a list`);
        for (const row of doc.rows) refs.push(Array.isArray(row) && Array.isArray(row[2]) ? row[2][2] : undefined);
        break;
      case "metadata":
        for (const meta of values(doc.rows, "rows")) refs.push(Array.isArray(meta) ? meta[2] : undefined);
        break;
      case "ordinal-directory":
        refs.push(...values(doc.pages, "pages"));
        break;
      case "ranks":
        refs.push(doc.weights);
        break;
      case "shard":
      case "postings":
      case "ordinal-page":
      case "weights":
        break;
      default:
        throw new PackPlanError(`${label} has an unknown kind ${JSON.stringify(doc.kind)}`);
    }
  }
  return refs.map((ref) => hashField(ref, `a reference in ${label}`));
}

/**
 * Every object the sentence release names, from the root down its own
 * structure (directories, index pages and directory, metadata rows, ordinal
 * directory, ranks). A named object with no object file is an error: the
 * release is incomplete. Hashes outside these positions (the root's
 * inventory_sha256, a row's fingerprint at meta[4]) are not references.
 */
export function sentenceObjects(root: string, read: (hash: string) => string | null): Set<string> {
  const found = new Set<string>();
  const queue: [string, string][] = [[root, "sentences/manifest.json"]];
  while (queue.length > 0) {
    const [hash, from] = queue.pop() as [string, string];
    if (found.has(hash)) continue;
    const text = read(hash);
    if (text === null) throw new PackPlanError(`sentence object ${hash}, named by ${from}, has no object file`);
    found.add(hash);
    const label = `sentence object ${hash}`;
    const doc = asRecord(parseJson(text, label), label);
    const kind = hash === root ? "root" : String(doc.kind);
    for (const next of sentenceReferences(doc, hash === root, label)) queue.push([next, `${kind} ${hash}`]);
  }
  return found;
}

/**
 * The beginner sentence set: the root, its weights and ranks, the beginner
 * index directory and every index page, and the shard each index row names
 * (row[2][2]).
 */
export function sentenceStarter(root: string, read: (hash: string) => string | null): Set<string> {
  const load = (hash: string, label: string) => {
    const text = read(hash);
    if (text === null) throw new PackPlanError(`sentence ${label} ${hash} has no object file`);
    return asRecord(parseJson(text, `sentence ${label} ${hash}`), `sentence ${label} ${hash}`);
  };
  const starter = new Set<string>([root]);
  const rootDoc = load(root, "root");
  starter.add(hashField(rootDoc.weights, "sentence root weights"));
  if (rootDoc.ranks !== undefined) starter.add(hashField(rootDoc.ranks, "sentence root ranks"));
  const bootstrap = asRecord(rootDoc.bootstrap, "sentence root bootstrap");
  if (bootstrap.key !== "path-rank-v1") throw new PackPlanError("sentence beginner index is not path-rank-v1");
  if (bootstrap.lessons !== STARTER_LESSONS) {
    throw new PackPlanError(`sentence beginner index covers ${String(bootstrap.lessons)} lessons, not ${STARTER_LESSONS}`);
  }
  if (!Array.isArray(bootstrap.head) || bootstrap.head.length === 0) throw new PackPlanError("sentence beginner index has no head");
  const entries: unknown[] = [...bootstrap.head];
  if (bootstrap.rest !== undefined) {
    const rest = hashField(bootstrap.rest, "sentence beginner index rest");
    starter.add(rest);
    const directory = load(rest, "index directory");
    if (directory.kind !== "bootstrap-directory" || !Array.isArray(directory.pages)) {
      throw new PackPlanError("invalid sentence index directory");
    }
    entries.push(...directory.pages);
  }
  for (const entry of entries) {
    if (!Array.isArray(entry)) throw new PackPlanError("invalid sentence index page entry");
    const page = hashField(entry[0], "sentence index page");
    starter.add(page);
    const doc = load(page, "index page");
    if (doc.kind !== "bootstrap" || !Array.isArray(doc.rows)) throw new PackPlanError(`invalid sentence index page ${page}`);
    for (const row of doc.rows) {
      const meta = Array.isArray(row) ? row[2] : undefined;
      starter.add(hashField(Array.isArray(meta) ? meta[2] : undefined, `shard of a row in index page ${page}`));
    }
  }
  return starter;
}

/** grammar/<value> for a pointer field naming a file under grammar/, or an error. */
function grammarFile(pointer: Record<string, unknown>, field: string, language: string): string {
  const value = pointer[field];
  const path = `grammar/${String(value)}`;
  if (typeof value !== "string" || value.length === 0 || !isPackMemberPath(path)) {
    throw new PackPlanError(`${language}: grammar/catalog.pointer.json ${field} is not a plain path under grammar/`);
  }
  return path;
}

/**
 * A release version usable as one path segment: the plain release-name rule
 * of release-name.cjs, which the release-size writer shares.
 */
export { isReleaseVersion };

/** Splits one language release into its packs. */
export function planRelease(input: ReleaseInventory): ReleasePlan {
  const { language, manifest } = input;
  const version = manifest?.version;
  if (typeof version !== "string" || version.length === 0) throw new PackPlanError(`${language}: manifest.json has no version`);
  if (!isReleaseVersion(version)) throw new PackPlanError(`${language}: manifest.json version ${JSON.stringify(version)} is not a plain release name`);

  const selection = selectStarterLessons({
    manifest,
    index: input.index,
    courseGating: input.courseGating,
    lakes: input.lakes,
    count: STARTER_LESSONS,
  });
  if (!selection.ok) {
    throw new PackPlanError(
      `${language}: starter lessons: ${selection.reason}${selection.detail ? `: ${selection.detail}` : ""}`
    );
  }
  const chunkPrefix = `chunks/${version}/`;
  const starterChunks = new Set(selection.subunits.map((subunit) => `${chunkPrefix}${subunit}.json`));
  const tree3Files =
    input.index.library_tree?.schema_version === 3
      ? [`navigation.${version}.json`, `key-history.${version}.json`]
      : [];

  // What the release itself names: these files must exist, whatever the inventory found.
  const expectedSha256 = new Map<string, string>();
  const roleFiles = new Set<string>();
  for (const key of ROLE_KEYS) {
    const name = manifest[key];
    if (name === undefined || name === null) continue;
    if (!plainJsonName(name)) throw new PackPlanError(`${language}: manifest.json ${key} is not a plain .json file name`);
    roleFiles.add(name);
  }
  const lessonFiles = new Set<string>(["manifest.json", `index.${version}.json`, ...roleFiles, ...tree3Files]);
  for (const list of [input.index.lessons, input.index.bonus ?? [], input.index.supplemental ?? []]) {
    for (const lesson of list) {
      const path = `${chunkPrefix}${String(lesson?.subunit)}.json`;
      if (typeof lesson?.subunit !== "string" || !underOne(path, chunkPrefix)) {
        throw new PackPlanError(`${language}: lesson ${String(lesson?.id)} has no usable subunit`);
      }
      lessonFiles.add(path);
    }
  }
  const searchFiles = new Set<string>([`search.${version}.json`]);
  const grammarFiles = new Set<string>();
  let grammarRelease: string | null = null;
  if (input.grammarPointer !== null) {
    const pointer = asRecord(input.grammarPointer, `${language}: grammar/catalog.pointer.json`);
    if (typeof pointer.release_id !== "string" || pointer.release_id.length === 0) {
      throw new PackPlanError(`${language}: grammar/catalog.pointer.json has no release_id`);
    }
    grammarRelease = pointer.release_id;
    const named: [string, string][] = [
      [grammarFile(pointer, "catalog_path", language), "catalog_sha256"],
      [grammarFile(pointer, "release_receipt_path", language), "receipt_sha256"],
    ];
    // Three different files: one path named twice would let one declared digest replace the other.
    if (new Set(["grammar/catalog.pointer.json", ...named.map(([path]) => path)]).size !== 3) {
      throw new PackPlanError(`${language}: grammar/catalog.pointer.json must name a catalogue and a receipt that are two other files`);
    }
    grammarFiles.add("grammar/catalog.pointer.json");
    for (const [path, digest] of named) {
      grammarFiles.add(path);
      if (pointer[digest] !== undefined) expectedSha256.set(path, hashField(pointer[digest], `${language}: grammar pointer ${digest}`));
    }
  }
  for (const path of [...lessonFiles, ...searchFiles, ...grammarFiles]) {
    if (!input.present(path)) throw new PackPlanError(`${language}: the release names ${path}, which is missing`);
  }

  const assigned = new Map<string, PackName>();
  const assign = (path: string, pack: PackName) => {
    if (!isPackMemberPath(path)) throw new PackPlanError(`${language}: invalid member path ${JSON.stringify(path)}`);
    const earlier = assigned.get(path);
    if (earlier !== undefined && earlier !== pack) {
      throw new PackPlanError(`${language}: ${path} would be in both ${earlier} and ${pack}`);
    }
    assigned.set(path, pack);
  };

  // The download list also names the Guided copy; packs never hold it.
  const listed = input.lessons.filter((path) => path !== `guided/${version}/pack.json`);
  for (const path of [...listed, ...input.grammar, ...lessonFiles, ...grammarFiles]) {
    if (path.startsWith("sentences/")) throw new PackPlanError(`${language}: ${path} is not a lessons or grammar file`);
    if (path.startsWith("grammar/")) assign(path, "grammar");
    else if (path.startsWith("chunks/")) {
      if (!path.startsWith(chunkPrefix)) throw new PackPlanError(`${language}: ${path} is not a chunk of ${version}`);
      assign(path, starterChunks.has(path) ? "flashcards-starter" : "flashcards-further");
    } else assign(path, "flashcards-starter");
  }
  for (const path of new Set([...input.search, ...searchFiles])) {
    if (assigned.has(path) || path.startsWith("sentences/")) {
      throw new PackPlanError(`${language}: search file ${path} is also a lessons, grammar or sentence file`);
    }
    assign(path, "search");
  }

  let sentenceRoot: string | null = null;
  if (input.sentenceManifest !== null) {
    const pointer = asRecord(parseJson(input.sentenceManifest, `${language}: sentences/manifest.json`), "sentences/manifest.json");
    sentenceRoot = hashField(pointer.root, `${language}: sentences/manifest.json root`);
    const release = sentenceObjects(sentenceRoot, input.sentenceObject);
    const starter = sentenceStarter(sentenceRoot, input.sentenceObject);
    assign("sentences/manifest.json", "sentences-starter");
    for (const hash of starter) {
      if (!release.has(hash)) throw new PackPlanError(`${language}: starter sentence object ${hash} is not part of the release`);
      assign(objectPath(hash), "sentences-starter");
    }
    for (const hash of release) if (!starter.has(hash)) assign(objectPath(hash), "sentences-further");
    for (const hash of release) expectedSha256.set(objectPath(hash), hash);
  }

  // The publication allowlist: every member must have the form its pack allows.
  const topLevel = new Set<string>([
    ...FIXED_FILES,
    ...LESSON_KINDS.map((kind) => `${kind}.${version}.json`),
    ...tree3Files,
    `grammar-eligibility.${version}.json`,
    ...roleFiles,
  ]);
  const allowed: Record<PackName, (path: string) => boolean> = {
    "flashcards-starter": (path) => topLevel.has(path) || underOne(path, chunkPrefix),
    "flashcards-further": (path) => underOne(path, chunkPrefix),
    grammar: (path) => grammarFiles.has(path),
    search: (path) => path === `search.${version}.json` || underOne(path, `search/${version}/`),
    "sentences-starter": (path) => path === "sentences/manifest.json" || /^sentences\/objects\/[0-9a-f]{64}\.json$/.test(path),
    "sentences-further": (path) => /^sentences\/objects\/[0-9a-f]{64}\.json$/.test(path),
  };
  for (const [path, pack] of assigned) {
    if (!allowed[pack](path)) throw new PackPlanError(`${language}: ${path} is not a publishable ${pack} member`);
  }

  const packs: PlannedPack[] = [];
  for (const name of PACK_NAMES) {
    const paths = [...assigned].filter(([, pack]) => pack === name).map(([path]) => path).sort();
    if (paths.length > 0) packs.push({ name, starter: STARTER_PACKS.includes(name), paths });
  }
  return { language, courseVersion: version, sentenceRoot, grammarRelease, packs, expectedSha256 };
}
