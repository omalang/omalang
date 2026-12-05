/**
 * Which Foundations lessons play as Guided lessons, the woven lesson view. No React.
 *
 * One rule (`guidedLessonFor`): a lesson plays as a Guided lesson when
 * - the Guided switch is on (`guidedBuildEnabled`, guidedFlag.ts),
 * - the language is a Guided language (GUIDED_LANGUAGES: fi and sv),
 * - the learner's "Separate words, sentences and grammar" toggle is off
 *  (it wins over the non-guided setting: the Learn session is cards-only already),
 * - the language's Guided pack loaded, parsed, and was compiled for the live
 *  course version, and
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
 * The pack is read from the static file `guidedV1PackPath(language)` (the
 * `guided-pack.v1` lessons, compiled for the live course version), written by
 * Course's compile. Nothing here needs a server: a missing or broken file
 * means no Guided lessons, with one warning.
 *
 * The earlier pack form (`guided-pack.v0`, `guided-preview.<language>.json`) is
 * not read or served any more: a v1 file's
 * `carries_v0` is parsed and ignored.
 */

import { guidedBuildEnabled } from "./guidedFlag";
import { guidedCardOnly } from "./guidedCardOnly";
import { parseGuidedPack, type GuidedLesson, type GuidedPack } from "./guidedPack";

/** The languages that have Guided lessons in the slice. */
export const GUIDED_LANGUAGES: readonly string[] = ["fi", "sv"];

/** Where the app reads a language's Guided pack (spec FOUNDATIONS-REBUILD 3.5). */
export function guidedV1PackPath(language: string): string {
  return `/content/${language}/guided/guided-v1.${language}.json`;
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
    `Guided lessons are off for ${language}: the Guided pack is for course version ${pack.courseVersion}, the live course is ${contentVersion}.`,
    warn
  );
  return null;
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

const loadedV1 = new Map<string, GuidedPack | null>();
/** The languages whose v1 file was asked for last time and could not be read or parsed (not a 404): asked again next time. */
const failedV1 = new Set<string>();

/**
 * True when the language's last request for its v1 file failed with something other than "not there" (a network error, a
 * bad status, a body that did not parse). A missing file (404) is not a failure: there is no pack, and every lesson plays
 * as the Learn session. After a failure `loadGuidedCoursePack` gave no pack, so a lesson the v1 pack would have held cannot
 * be told apart from one it never held; the chooser asks `guidedBlockLesson`.
 */
export function guidedV1LoadFailed(language: string): boolean {
  return failedV1.has(language);
}

/**
 * The storage key (the `theme` of the course index) of a lesson of the Foundations block, the lessons the insert adds
 * in front of today's (spec FOUNDATIONS-REBUILD 3.3 and 3.10): `essentials__foundations__<k>`, k from 2. No lesson of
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

/**
 * The language's course pack: its v1 file, read once per page (a missing file
 * is kept as none without a warning). A v1 file that cannot be read or parsed
 * gives one warning and is asked for again next time. With the Guided switch
 * off, or for a language with no Guided lessons, it asks for nothing.
 */
export async function loadGuidedCoursePack(
  language: string,
  fetchFile: (path: string) => Promise<Response> = (path) => fetch(path),
  warn: (message: string) => void = (message) => console.warn(message)
): Promise<GuidedPack | null> {
  if (!guidedBuildEnabled() || !GUIDED_LANGUAGES.includes(language)) return null;
  if (!loadedV1.has(language)) {
    const path = guidedV1PackPath(language);
    try {
      const response = await fetchFile(path);
      if (response.status === 404) {
        loadedV1.set(language, null);
      } else {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const pack = parseGuidedPack(await response.json());
        if (pack.schema !== "guided-pack.v1") throw new Error(`${pack.schema} is not a v1 pack`);
        loadedV1.set(language, pack);
      }
      failedV1.delete(language);
    } catch (error) {
      failedV1.add(language);
      warnOnce(`load|v1|${language}`, `Guided v1 lessons are off for ${language}: ${path} could not be read (${String(error)}).`, warn);
    }
  }
  return loadedV1.get(language) ?? null;
}

/** For tests: forget the loaded packs and the warnings already given. */
export function resetGuidedLessons(): void {
  loadedV1.clear();
  failedV1.clear();
  warned.clear();
}
