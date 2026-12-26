/**
 * Which Foundations lessons play as Guided lessons.
 *
 * One rule (`guidedLessonFor`): a lesson plays as a Guided lesson when
 * - the Guided switch is on (`guidedBuildEnabled()`, guidedFlag.ts),
 * - the language is a Guided language (GUIDED_LANGUAGES),
 * - the learner's "Separate words, sentences and grammar" toggle is off
 *   (it wins over the non-guided setting: the Learn session is cards-only already),
 * - the language's Guided pack loaded, parsed, and was compiled for the live
 *   course version, and
 * - the pack holds the lesson.
 * Otherwise the lesson plays as the Learn session does today. With the
 * non-guided setting on, the lesson that plays is the same lesson cards-only
 * (`guidedCardOnly`): same cards, same order, no grammar points.
 *
 * Lesson ids: the pack names a Foundations lesson by its bare id; the course
 * index, Home and the trail add the language (`<id>:fi`), and a deep link may
 * carry either form. `guidedLessonFor` compares both in the course's form and
 * hands back the pack's lesson under the course's id, so everything after it
 * (the lesson's cards, its choice pool, its checkpoint) uses the course's id.
 *
 * Read the compiled v2 pack at its own static URL. A 404 falls back to the
 * v1 URL. A malformed file or failed read closes the affected Guided lessons.
 *
 * The earlier pack form (`guided-pack.v0`, `guided-preview.<language>.json`) is
 * not read or served any more: a v1 file's
 * `carries_v0` is parsed and ignored.
 */

import { binding, check, decode, dropPackBytes, fresh, privateGuided, rememberPack, takePackBytes, verifiedBytes } from "./alphaBinding";
export { packSha256 } from "./alphaBinding";
import { COURSES } from "./courseLanguages.mjs";
import { devMarkOn } from "./devMark";
import { guidedBuildEnabled } from "./guidedFlag";
import { guidedCardOnly } from "./guidedCardOnly";
import {
  GUIDED_PACK_SCHEMA_V1, GUIDED_PACK_SCHEMA_V2, guidedPackFailureReason, parseGuidedPack,
  type GuidedLesson, type GuidedPack, type GuidedPackFailureReason,
} from "./guidedPack";
import { PRODUCT } from "./product";
import type { EarlierCourse } from "./simpleTreeInventory";

/** The languages that have Guided lessons outside Omalang's development build. */
const SUPPORTED_GUIDED_LANGUAGES = ["fi", "sv"];
/** Omalang's development build plays every course that its admission lists. */
export const GUIDED_LANGUAGES: readonly string[] = PRODUCT.id === "omalang" && devMarkOn()
  ? COURSES.map((row) => row.language).filter((language) => PRODUCT.languageAllowlist.includes(language))
  : SUPPORTED_GUIDED_LANGUAGES;

/** Where the app reads a language's Guided pack. */
export function guidedV1PackPath(language: string): string {
  return `/content/${language}/guided/guided-v1.${language}.json`;
}

export function guidedV2PackPath(language: string): string {
  return `/content/${language}/guided/guided-v2.${language}.json`;
}

/** What the rule reads besides the language and the lesson. */
export interface GuidedLessonSettings {
  /** The parsed Guided pack of the language, or null when there is none. */
  readonly pack: GuidedPack | null;
  /** The live course version (the content index's `version`). */
  readonly contentVersion: string;
  /** The learner's toggle for this language: "Separate words, sentences and grammar". */
  readonly separateStyle: boolean;
  /** The learner's non-guided setting for this language (nonGuidedMode.ts): the lesson plays cards-only. Left out, off. */
  readonly nonGuided?: boolean;
}

const warned = new Set<string>();

function warnOnce(key: string, message: string, warn: (message: string) => void): void {
  if (warned.has(key)) return;
  warned.add(key);
  warn(message);
}

/**
 * The pack for this course, or null. A pack compiled for another language or
 * course version hosts nothing: its lesson ids and card ids may not be this
 * course's. A version mismatch logs one warning per pair of versions.
 */
export function guidedPackForCourse(
  pack: GuidedPack | null,
  language: string,
  contentVersion: string,
  warn: (message: string) => void = (message) => console.warn(message)
): GuidedPack | null {
  if (!pack || pack.language !== language) return null;
  if (pack.courseVersion === contentVersion) return pack;
  warnOnce(
    `version|${language}|${pack.courseVersion}|${contentVersion}`,
    "Guided lessons are off: the Guided pack and live course versions differ.",
    warn
  );
  return null;
}

/**
 * True when the language's v1 pack was read but is not for this course: its language or its course version is not the
 * live one.
 * The same test as `guidedPackForCourse`, which refuses such a pack. No pack (no v1 file, a 404) is never skewed here: every
 * lesson plays as the Learn session.
 */
export function guidedV1PackSkewed(pack: GuidedPack | null, language: string, contentVersion: string): boolean {
  return pack !== null && (pack.schema === GUIDED_PACK_SCHEMA_V1 || pack.schema === GUIDED_PACK_SCHEMA_V2) && (pack.language !== language || pack.courseVersion !== contentVersion);
}

/** The course's id of a Foundations lesson: a bare id (the pack's, or a deep link's) gains the language. */
export function guidedCourseLessonId(language: string, lessonId: string): string {
  return lessonId.includes(":") ? lessonId : `${lessonId}:${language}`;
}

/**
 * The Guided lesson to play for this Foundations lesson, under the course's
 * lesson id, or null when it plays as the Learn session.
 */
export function guidedLessonFor(language: string, lessonId: string, settings: GuidedLessonSettings): GuidedLesson | null {
  if (!guidedBuildEnabled()) return null;
  if (!GUIDED_LANGUAGES.includes(language)) return null;
  if (settings.separateStyle) return null;
  const pack = guidedPackForCourse(settings.pack, language, settings.contentVersion);
  const courseId = guidedCourseLessonId(language, lessonId);
  const lesson = pack?.lessons.find((entry) => guidedCourseLessonId(language, entry.foundationsLessonId) === courseId);
  if (!lesson) return null;
  const named = { ...lesson, foundationsLessonId: courseId };
  return settings.nonGuided === true ? guidedCardOnly(named) : named;
}

const loadedPacks = new Map<string, GuidedPack | null>();
/** The languages whose v1 file was asked for last time and could not be read or parsed (not a 404): asked again next time. */
const failedV1 = new Set<string>();

/**
 * True when the language's last request for its v1 file failed with something other than "not there" (a network error, a
 * bad status, a body that did not parse). A missing file (404) is not a failure: there is no pack, and every lesson plays
 * as the Learn session. After a failure `loadGuidedCoursePack` gave no pack, so a lesson the v1 pack would have held cannot
 * be told apart from one it never held; the chooser asks `guidedBlockLesson`.
 */
export function guidedV1LoadFailed(language: string): boolean {
  if (privateGuided()) {
    try { return failedV1.has(binding(language).generation); } catch { return true; }
  }
  return failedV1.has(language);
}

/**
 * The storage key (the `theme` of the course index) of a lesson of the Foundations block, the lessons the insert adds
 * in front of today's: `essentials__foundations__<k>`, k from 2. No lesson of
 * today has such a key; today's overflow layers are `overflow__foundations__<k>`.
 */
export function guidedBlockTheme(theme: string): boolean {
  return /^essentials__foundations__(?:[2-9]|[1-9][0-9]+)$/.test(theme);
}

/**
 * Whether the course index holds this lesson (the course's id, or the pack's bare id) in the Foundations block. It reads
 * the course index only, so it holds when the v1 file could not be read.
 */
export function guidedBlockLesson(lessons: readonly { readonly id: string; readonly theme: string }[], language: string, lessonId: string): boolean {
  const id = guidedCourseLessonId(language, lessonId);
  const lesson = lessons.find((entry) => entry.id === id);
  return lesson !== undefined && guidedBlockTheme(lesson.theme);
}

const pendingPrivate = new Map<string, Promise<GuidedPack | null>>();
/**
 * The last pack of each language that was loaded and checked online: an open page plays it until it is reloaded.
 * The length is compared separately because the binding generation only pins member hashes. A pack is kept for the reader
 * that fetched it; the app always reads with `fresh`. Every lesson of the page shares the object: callers only read it.
 */
const verifiedOnline = new Map<string, { generation: string; length: number; reader: (path: string) => Promise<Response>; pack: GuidedPack }>();

async function privatePack(language: string, fetchFile: (path: string) => Promise<Response>) {
  let b;
  try { b = binding(language); } catch { verifiedOnline.delete(language); return null; }
  const offline = globalThis.navigator?.onLine === false;
  const length = b.members[0].length;
  const kept = verifiedOnline.get(language);
  if (!offline && kept?.generation === b.generation && kept.length === length && kept.reader === fetchFile) {
    failedV1.delete(b.generation);
    return kept.pack;
  }
  verifiedOnline.delete(language);
  // Offline opens must still verify the complete installation, including its marker.
  // They also detach the language's running online load: the next online open asks again, and the old load gives null.
  const online = language + ":online:";
  if (offline) for (const key of pendingPrivate.keys()) if (key.startsWith(online)) pendingPrivate.delete(key);
  const key = (offline ? language + ":offline:" : online + length + ":") + b.generation;
  const pending = pendingPrivate.get(key);
  if (pending) return pending;
  let load!: Promise<GuidedPack | null>;
  load = (async () => {
    try {
      const m = b.members[0];
      const bytes = offline ? (await (await import("./offline/alphaGuided")).read(language))[0]
        // The course start has read the same bytes under another name; only the app's own reader may take them.
        : (fetchFile === fresh ? await takePackBytes(language, m) : undefined) ?? await verifiedBytes(await fetchFile(m.path), m);
      const pack = parseGuidedPack(decode(bytes));
      // Before the pack is kept, so a pack from memory has its list too.
      let earlier: readonly EarlierCourse[] = [];
      if (language === "sv") {
        const { earlierCourses, inventory } = await import("./simpleTreeInventory");
        earlier = await earlierCourses(inventory("sv"), fetchFile);
      }
      check(pack.schema === b.row.schema && pack.language === language && pack.courseVersion === b.row.course_version &&
        binding(language).generation === b.generation && pendingPrivate.get(key) === load);
      failedV1.delete(b.generation);
      rememberPack(pack, b, earlier);
      if (!offline) {
        verifiedOnline.set(language, { generation: b.generation, length: m.length, reader: fetchFile, pack });
      }
      return pack;
    } catch {
      if (pendingPrivate.get(key) === load) failedV1.add(b.generation);
      return null;
    }
  })();
  pendingPrivate.set(key, load);
  try { return await load; }
  finally { if (pendingPrivate.get(key) === load) pendingPrivate.delete(key); }
}

type GuidedLoadFailureReason = GuidedPackFailureReason
  | "request failed"
  | "invalid JSON"
  | "expected guided-pack.v2"
  | "expected guided-pack.v1"
  | "pack is for another language";

/**
 * The static course pack, read once per page. Missing files are cached as
 * absent. Other read or schema failures are retried on the next launch.
 * A private build keeps only a pack it checked online, and checks the
 * download again at every offline launch (`privatePack`).
 */
export async function loadGuidedCoursePack(
  language: string,
  fetchFile: (path: string) => Promise<Response> = privateGuided() ? fresh : (path) => fetch(path),
  warn: (message: string) => void = (message) => console.warn(message)
): Promise<GuidedPack | null> {
  if (!guidedBuildEnabled() || !GUIDED_LANGUAGES.includes(language)) return null;
  if (privateGuided()) return privatePack(language, fetchFile);
  if (!loadedPacks.has(language)) {
    let path = guidedV2PackPath(language);
    let expected: GuidedPack["schema"] = GUIDED_PACK_SCHEMA_V2;

    function recordFailure(reason: GuidedLoadFailureReason): GuidedPack | null {
      // An overlapping load may already have cached a pack or its absence.
      if (!loadedPacks.has(language)) {
        failedV1.add(language);
        const version = expected === GUIDED_PACK_SCHEMA_V2 ? "v2" : "v1";
        warnOnce(`load|${version}|${language}`, `Guided ${version} lessons are off for ${language}: ${path} could not be read (${reason}).`, warn);
      }
      return loadedPacks.get(language) ?? null;
    }

    let response: Response;
    try {
      response = await fetchFile(path);
      if (response.status === 404) {
        path = guidedV1PackPath(language);
        expected = GUIDED_PACK_SCHEMA_V1;
        response = await fetchFile(path);
      }
    } catch {
      return recordFailure("request failed");
    }
    if (response.status === 404) {
      if (!loadedPacks.has(language)) loadedPacks.set(language, null);
      failedV1.delete(language);
      return loadedPacks.get(language) ?? null;
    }
    if (!response.ok) return recordFailure("request failed");

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return recordFailure("invalid JSON");
    }

    let pack: GuidedPack;
    try {
      pack = parseGuidedPack(body);
    } catch (error) {
      return recordFailure(guidedPackFailureReason(error));
    }
    if (pack.schema !== expected) {
      return recordFailure(expected === GUIDED_PACK_SCHEMA_V2 ? "expected guided-pack.v2" : "expected guided-pack.v1");
    }
    if (pack.language !== language) return recordFailure("pack is for another language");
    if (pack.schema === GUIDED_PACK_SCHEMA_V2 || loadedPacks.get(language)?.schema !== GUIDED_PACK_SCHEMA_V2) loadedPacks.set(language, pack);
    failedV1.delete(language);
  }
  return loadedPacks.get(language) ?? null;
}

/** Forget the loaded packs and the warnings already given. */
export function resetGuidedLessons(): void {
  pendingPrivate.clear();
  verifiedOnline.clear();
  dropPackBytes();
  loadedPacks.clear();
  failedV1.clear();
  warned.clear();
}
