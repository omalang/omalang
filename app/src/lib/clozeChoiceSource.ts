import {
  cachedContentIndex, ContentVersionChangedError, courseLocatorFileFor, loadChunkAt, loadIndex,
  throwIfStaleCourseVersion, type ContentIndex, type LanguageCode,
} from "./content";
import { locatorFromIndex, locatorFromPublished, type CourseLocator, type CourseLocatorDoc } from "./courseLocator";
import { persistedCourseLocator } from "./courseMembership";
import type { ClozeChoiceSource } from "./distractors";

const fromIndex = new WeakMap<ContentIndex, CourseLocator>();
/** One source per language and course version, shared by the early start
 *  during selection and the choices themselves. A failure is not remembered. */
const sources = new Map<string, Promise<ClozeChoiceSource>>();
const SAFE_VERSION = /^[0-9A-Za-z_-]+$/;

function indexLocator(index: ContentIndex): CourseLocator {
  let locator = fromIndex.get(index);
  if (!locator) {
    locator = locatorFromIndex(index);
    fromIndex.set(index, locator);
  }
  return locator;
}

/** The card → chunk locator for this version, or undefined when the manifest named none
 *  or the file does not line up: the caller then falls back to the index. */
async function publishedLocator(language: LanguageCode, courseVersion: string): Promise<CourseLocator | undefined> {
  const file = courseLocatorFileFor(language, courseVersion);
  if (!SAFE_VERSION.test(courseVersion) || file !== `locator.${courseVersion}.json`) return undefined;
  let response: Response;
  try {
    response = await fetch(`/content/${language}/${file}`);
    if (response.ok) return locatorFromPublished((await response.json()) as CourseLocatorDoc, courseVersion);
  } catch {
    return undefined;
  }
  await throwIfStaleCourseVersion(language, courseVersion, response);
  return undefined;
}

async function resolveSource(language: LanguageCode, courseVersion: string | undefined): Promise<ClozeChoiceSource> {
  const loaded = cachedContentIndex(language);
  let locator: CourseLocator | undefined =
    loaded && (courseVersion === undefined || loaded.version === courseVersion)
      ? indexLocator(loaded)
      : undefined;
  // Offline (no version read): whichever version this device stored last.
  if (!locator) locator = await persistedCourseLocator(language, courseVersion);
  if (!locator && courseVersion !== undefined) locator = await publishedLocator(language, courseVersion);
  if (!locator) {
    const index = await loadIndex(language, courseVersion);
    if (courseVersion !== undefined && courseVersion !== index.version) {
      throw new ContentVersionChangedError(language, courseVersion, index.version);
    }
    locator = indexLocator(index);
  }
  const version = locator.version;
  return { locator, loadChunk: (chunk) => loadChunkAt(language, version, chunk) };
}

/**
 * Sentence multiple choice looks first in the current course index, then the chunk
 * map stored when any page last loaded this course version; the small
 * locator the manifest names; and only then, on a device that has never
 * loaded this version, the index itself (which stores the map for next
 * time). `courseVersion` is the version this practice session read from the
 * manifest. A missing locator (404/410) or failed index read can trigger a
 * manifest recheck. A replacement course needs a fresh session.
 */
export function clozeChoiceSource(
  language: LanguageCode,
  courseVersion: string | undefined
): Promise<ClozeChoiceSource> {
  if (courseVersion === undefined) return resolveSource(language, undefined);
  const key = `${language}:${courseVersion}`;
  let source = sources.get(key);
  if (!source) {
    source = resolveSource(language, courseVersion);
    sources.set(key, source);
    const settled = source;
    settled.catch(() => { if (sources.get(key) === settled) sources.delete(key); });
    while (sources.size > 4) sources.delete(sources.keys().next().value as string);
  }
  return source;
}

/** Start finding the choice source while the sentence worker selects (deep
 *  link: a device new to this course version fetches the locator, or failing
 *  that the index, alongside the selection instead of after it). */
export function primeClozeChoiceSource(language: LanguageCode, courseVersion: string): void {
  void clozeChoiceSource(language, courseVersion).catch(() => { /* the choices retry */ });
}

/** Test seam: forget remembered sources. */
export function resetClozeChoiceSourceForTest(): void {
  sources.clear();
}
