import {
  courseFormatFor,
  courseGatingFileFor,
  lakeManifestFileFor,
  loadIndex,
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
  const key = `${lang}:${index.version}`;
  let pending = memo.get(key);
  if (!pending) {
    // The slot keeps this promise comparable after it is stored. A failed
    // fetch is dropped so the next check requests the file again; a newer
    // entry for the same key is left alone.
    const slot: { current?: Promise<GatingResult> } = {};
    const stored = resolveGating(lang, index.version).then((resolved) => {
      if (!resolved.keep && memo.get(key) === slot.current) memo.delete(key);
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

/** A lake file this version's manifest names (LAKE-CHECKPOINTS §2): a name,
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

async function resolveGating(lang: LanguageCode, version: string): Promise<GatingResolution> {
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
  let response: Response;
  try {
    response = await fetch(`/content/${lang}/${file}`);
  } catch {
    return { load: { mode: "failClosed" }, keep: false };
  }
  if (!response.ok) return { load: { mode: "failClosed" }, keep: false };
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
    const gating = validateCourseGating(body, version);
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
async function lakeFileLoads(lang: LanguageCode, version: string, key: LakeManifestKey): Promise<boolean> {
  const name = await lakeFileName(lang, version, key);
  if (typeof name !== "string" || name !== `${LAKE_FILE_PREFIX[key]}.${version}.json`) return false;
  let response: Response;
  try {
    response = await fetch(`/content/${lang}/${name}`);
  } catch {
    return false;
  }
  if (!response.ok) return false;
  try {
    const body = (await response.json()) as { content_version?: unknown } | null;
    return body?.content_version === version;
  } catch {
    return false;
  }
}

/**
 * Whether a v2 course loads whole. A legacy tree (no
 *  course_format) is "legacy" and keeps today's behaviour. Not memoised: each
 *  call re-checks; the gating and preview loaders keep their own memos.
 */
export async function loadCourseAvailability(lang: LanguageCode): Promise<CourseAvailability> {
  const { index, load } = await loadCourseGating(lang);
  let format = declaredCourseFormat(lang, index.version);
  if (format === undefined) {
    await gatingFileFromManifest(lang, index.version);
    format = declaredCourseFormat(lang, index.version);
    if (format === undefined) return { state: "course-unavailable", reason: "manifest" };
  }
  if (format === null) return { state: "legacy" };
  if (format !== 2) return { state: "course-unavailable", reason: "format" };
  if (load.mode !== "gated") return { state: "course-unavailable", reason: "gating" };
  for (const key of ["lakes", "grammar_eligibility"] as const) {
    if (!(await lakeFileLoads(lang, index.version, key))) {
      return { state: "course-unavailable", reason: key };
    }
  }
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
}
