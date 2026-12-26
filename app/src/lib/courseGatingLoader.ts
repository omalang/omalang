import {
  courseFormatFor,
  courseGatingFileFor,
  lakeManifestFileFor,
  loadIndex,
  readCourseJson,
  rememberCourseManifest,
  type ContentIndex,
  type LakeManifestKey,
  type LanguageCode,
} from "./content";
import { validateCourseGating, type CourseGating } from "./courseGating";
import { loadPathwayPreview } from "./pathwayPreview";

/**
 * How the loaded tree is gated (unlock cascade §4.2):
 * - "ungated": a legacy manifest (no `course_format`) that names no gating
 *   file (a tree that predates it); the app keeps today's behaviour.
 * - "gated": a valid gating file for this exact content version.
 * - "failClosed": the manifest names a file that is missing, invalid, for
 *   another version or for an unknown rule. Only Foundations and pathways
 *   already unlocked are shown; nothing new unlocks.
 */
export type CourseGatingLoad =
  | { readonly mode: "ungated" }
  | { readonly mode: "gated"; readonly gating: CourseGating }
  | { readonly mode: "failClosed" };

type GatingResult = { readonly load: CourseGatingLoad; readonly transient: boolean };

const memo = new Map<string, Promise<GatingResult>>();

type GatingResolution = { readonly load: CourseGatingLoad; readonly keep: boolean };

/** A manifest fetch. `fetched` is false when the request failed, was not OK,
 *  or the body could not be read; a body that was read but is invalid or for
 *  another version is fetched. */
type ManifestRead =
  | { readonly fetched: false }
  | { readonly fetched: true; readonly file: string | null | undefined };

/** `transient` is true only when this call's resolution was a transport
 *  failure and was not memoised. */
export async function loadCourseGating(
  lang: LanguageCode
): Promise<{ index: ContentIndex; load: CourseGatingLoad; transient: boolean }> {
  const index = await loadIndex(lang);
  const key = `${lang}:${index.version}:${index.profile_sha256??''}`;
  let pending = memo.get(key);
  if (!pending) {
    // The slot keeps this promise comparable after it is stored. A failed
    // fetch is dropped so the next check requests the file again; a newer
    // entry for the same key is left alone.
    const slot: { current?: Promise<GatingResult> } = {};
    const stored = resolveGating(lang, index).then((resolved) => {
      if (!resolved.keep && memo.get(key) === slot.current) {
        memo.delete(key);
        endLakeAttempt(lang, index);
      }
      return { load: resolved.load, transient: !resolved.keep };
    });
    slot.current = stored;
    pending = stored;
    memo.set(key, pending);
  }
  const result = await pending;
  return { index, load: result.load, transient: result.transient };
}

async function readManifestGating(lang: LanguageCode, version: string): Promise<ManifestRead> {
  let response: Response;
  try {
    response = await fetch(`/content/${lang}/manifest.json`, { cache: "no-store" });
  } catch {
    return { fetched: false };
  }
  if (!response.ok) return { fetched: false };
  let raw: string;
  try {
    raw = await response.text();
  } catch {
    return { fetched: false };
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { fetched: true, file: undefined };
  }
  try {
    rememberCourseManifest(lang, body as Parameters<typeof rememberCourseManifest>[1]);
  } catch {
    return { fetched: true, file: undefined };
  }
  return { fetched: true, file: courseGatingFileFor(lang, version) };
}

/** The gating file for a version whose manifest this page has not read yet
 *  (an index loaded from the version sentence practice read). Unknown never
 *  means ungated: a manifest that now names another version fails closed. */
async function gatingFileFromManifest(lang: LanguageCode, version: string): Promise<string | null | undefined> {
  const read = await readManifestGating(lang, version);
  return read.fetched ? read.file : undefined;
}

/** The gating file this version's manifest names: a file name, null for an
 *  ungated tree, or undefined when no manifest could be read. */
export async function gatingFileName(lang: LanguageCode, version: string): Promise<string | null | undefined> {
  const file = courseGatingFileFor(lang, version);
  return file === undefined ? gatingFileFromManifest(lang, version) : file;
}

/** A gating file name the loaders will fetch; anything else fails closed. */
export const GATING_FILE_NAME = /^course-gating\.[0-9a-f]{8}\.json$/;

/** A lake file this version's manifest names: a name,
 *  null when the tree built none, or undefined when no manifest could be read. */
export async function lakeFileName(
  lang: LanguageCode,
  version: string,
  key: LakeManifestKey
): Promise<string | null | undefined> {
  const known = lakeManifestFileFor(lang, version, key);
  if (known !== undefined) return known;
  if ((await gatingFileFromManifest(lang, version)) === undefined) return undefined;
  return lakeManifestFileFor(lang, version, key);
}

/** One answer for a lake file. "failed": not served, or not read. "invalid":
 *  read, but not JSON. "read": the body, for the caller to check further. */
export type LakeFileRead =
  | { readonly state: "failed" }
  | { readonly state: "invalid" }
  | { readonly state: "read"; readonly body: unknown };

/** `good`: answered, and kept. `over`: its attempt has ended, so while unanswered nobody else may wait for it. */
type LakeFileEntry = { readonly read: Promise<LakeFileRead>; good: boolean; over: boolean };
const lakeFiles = new Map<string, LakeFileEntry>();
const courseKey = (lang: LanguageCode, index: ContentIndex) => `${lang}:${index.version}:${index.profile_sha256 ?? ""}:`;
const lakeFileKey = (lang: LanguageCode, index: ContentIndex, name: string) => courseKey(lang, index) + name;

/** A lake file, asked for once per language, version and course sum. Callers
 *  at the same time share the request. Only a good answer is kept (the pinned
 *  sum fits, and it is for this version); after any other the next call asks
 *  again. The body is shared: callers only read it. Never rejects. */
export function readLakeFile(lang: LanguageCode, index: ContentIndex, name: string): Promise<LakeFileRead> {
  const key = lakeFileKey(lang, index, name);
  const kept = lakeFiles.get(key);
  if (kept && (kept.good || !kept.over)) return kept.read;
  const entry: LakeFileEntry = {
    good: false,
    over: false,
    read: fetchLakeFile(lang, name, !!index.profile_sha256).then((read) => {
      entry.good = read.state === "read" &&
        (read.body as { content_version?: unknown } | null)?.content_version === index.version;
      if (!entry.good && lakeFiles.get(key) === entry) lakeFiles.delete(key);
      return read;
    }),
  };
  lakeFiles.set(key, entry);
  return entry.read;
}

/** An attempt is over: the next one replaces what is still unanswered when it
 *  asks, and a later answer reaches only those who waited. Good answers stay. */
function endLakeAttempt(lang: LanguageCode, index: ContentIndex): void {
  const course = courseKey(lang, index);
  for (const [key, entry] of lakeFiles) if (key.startsWith(course)) entry.over = true;
}

/** Forget a lake file that a caller's further checks refused; a newer read stays. */
export function dropLakeFile(lang: LanguageCode, index: ContentIndex, name: string, read: Promise<LakeFileRead>): void {
  const key = lakeFileKey(lang, index, name);
  if (lakeFiles.get(key)?.read === read) lakeFiles.delete(key);
}

async function fetchLakeFile(lang: LanguageCode, name: string, verified: boolean): Promise<LakeFileRead> {
  let raw: string;
  try {
    const response = await fetch(`/content/${lang}/${name}`);
    if (!response.ok) return { state: "failed" };
    if (verified) return { state: "read", body: await readCourseJson(response, lang, name) };
    raw = await response.text();
  } catch {
    return { state: "failed" };
  }
  try {
    return { state: "read", body: JSON.parse(raw) };
  } catch {
    return { state: "invalid" };
  }
}

async function resolveGating(lang: LanguageCode, index: ContentIndex): Promise<GatingResolution> {
  const version=index.version;
  const known = courseGatingFileFor(lang, version);
  let file: string | null | undefined;
  if (known === undefined) {
    const read = await readManifestGating(lang, version);
    if (!read.fetched) return { load: { mode: "failClosed" }, keep: false };
    file = read.file;
  } else {
    file = known;
  }
  if (file === undefined) return { load: { mode: "failClosed" }, keep: true };
  const format = declaredCourseFormat(lang, version);
  if (format !== null && format !== undefined) {
    if (format !== 2) return { load: { mode: "failClosed" }, keep: true };
    // A v2 course never loads ungated, and never with another release's file.
    if (file === null || file !== `course-gating.${version}.json`) {
      return { load: { mode: "failClosed" }, keep: true };
    }
  }
  if (file === null) return { load: { mode: "ungated" }, keep: true };
  if (!GATING_FILE_NAME.test(file)) return { load: { mode: "failClosed" }, keep: true };
  // Beside the gating file, not after it. Its answer counts only below.
  const grammar = index.profile_sha256 ? lakeFileLoads(lang, index, "grammar_eligibility") : null;
  let response: Response;
  try {
    response = await fetch(`/content/${lang}/${file}`);
  } catch {
    return { load: { mode: "failClosed" }, keep: false };
  }
  if (!response.ok) return { load: { mode: "failClosed" }, keep: false };
  if(index.profile_sha256) {
    try {
      const gating=validateCourseGating(await readCourseJson(response,lang,file),version,index);
      if(gating && await grammar) return {load:{mode:"gated",gating},keep:true};
    } catch { /* Retry without a grant. */ }
    return {load:{mode:"failClosed"},keep:false};
  }
  let raw: string;
  try {
    raw = await response.text();
  } catch {
    return { load: { mode: "failClosed" }, keep: false };
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { load: { mode: "failClosed" }, keep: true };
  }
  try {
    const gating = validateCourseGating(body, version, index);
    if (gating) return { load: { mode: "gated", gating }, keep: true };
    return { load: { mode: "failClosed" }, keep: true };
  } catch {
    return { load: { mode: "failClosed" }, keep: true };
  }
}

/** The course_format the manifest for this version declared (see
 *  courseFormatFor). undefined: no manifest read yet, or the export is
 *  unavailable (see the note on the try). Production never throws here. */
function declaredCourseFormat(lang: LanguageCode, version: string): number | null | undefined {
  try {
    return courseFormatFor(lang, version);
  } catch {
    return undefined;
  }
}

export type CourseUnavailableReason = "manifest" | "format" | "gating" | "lakes" | "grammar_eligibility" | "pathways";

export type CourseAvailability =
  | { readonly state: "legacy" }
  | { readonly state: "available" }
  | { readonly state: "course-unavailable"; readonly reason: CourseUnavailableReason };

const LAKE_FILE_PREFIX: Readonly<Record<LakeManifestKey, string>> = {
  lakes: "lakes",
  grammar_eligibility: "grammar-eligibility",
};

/** Whether the lake file a v2 course names loads for this version: a name for
 *  this version, served, and for the same content version. */
async function lakeFileLoads(lang: LanguageCode, index: ContentIndex, key: LakeManifestKey): Promise<boolean> {
  // A name that is known already is asked for at once.
  const known = lakeManifestFileFor(lang, index.version, key);
  const name = known === undefined ? await lakeFileName(lang, index.version, key) : known;
  if (typeof name !== "string" || name !== `${LAKE_FILE_PREFIX[key]}.${index.version}.json`) return false;
  const read = await readLakeFile(lang, index, name);
  return read.state === "read" && (read.body as { content_version?: unknown } | null)?.content_version === index.version;
}

/** The last availability check of a course that has not found its lake files good. */
const attempts = new Map<string, object>();

/** Whether a v2 course loads whole. A legacy tree (no
 *  course_format) is "legacy" and keeps today's behaviour. Not memoised: each
 *  call re-checks; the gating, lake file and preview loaders keep their own
 *  good answers, so "Try again" asks anew for what failed. */
export async function loadCourseAvailability(lang: LanguageCode): Promise<CourseAvailability> {
  // Once the version is known, unlocking, lakes and the grammar list are asked
  // for side by side. The order below alone decides which reason shows.
  const known = await loadIndex(lang);
  // "Try again" (any check after one that failed or still waits) starts its own requests.
  const course = courseKey(lang, known), attempt = {};
  if (attempts.has(course)) endLakeAttempt(lang, known);
  attempts.set(course, attempt);
  const gating = loadCourseGating(lang);
  const files = (of: ContentIndex) => ({
    lakes: lakeFileLoads(lang, of, "lakes"),
    grammar_eligibility: lakeFileLoads(lang, of, "grammar_eligibility"),
  });
  const early = declaredCourseFormat(lang, known.version) === 2 ? files(known) : null;
  const { index, load } = await gating;
  let format = declaredCourseFormat(lang, index.version);
  if (format === undefined) {
    await gatingFileFromManifest(lang, index.version);
    format = declaredCourseFormat(lang, index.version);
    if (format === undefined) return { state: "course-unavailable", reason: "manifest" };
  }
  if (format === null) return { state: "legacy" };
  if (format !== 2) return { state: "course-unavailable", reason: "format" };
  if (load.mode !== "gated") return { state: "course-unavailable", reason: "gating" };
  const loads = early && index === known ? early : files(index);
  for (const key of ["lakes", "grammar_eligibility"] as const) {
    if (!(await loads[key])) {
      return { state: "course-unavailable", reason: key };
    }
  }
  if (attempts.get(course) === attempt) attempts.delete(course);
  let preview: unknown;
  try {
    preview = await loadPathwayPreview(lang, index.version);
  } catch {
    preview = null;
  }
  if (!preview) return { state: "course-unavailable", reason: "pathways" };
  return { state: "available" };
}

/** Test seam. */
export function clearCourseGatingMemo(): void {
  memo.clear();
  clearLakeFileMemo();
}

/** Test seam. */
export function clearLakeFileMemo(): void {
  lakeFiles.clear();
  attempts.clear();
}
