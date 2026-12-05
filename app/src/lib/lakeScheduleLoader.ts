import { loadIndex, type ContentIndex, type LanguageCode } from "./content";
import { lakeFileName, loadCourseGating } from "./courseGatingLoader";
import { deriveLakeSchedule, validateLakeSchedule, type LakeSchedule } from "./lakeSchedule";
import { nextBuildEnabled, nextBuildOverride } from "./nextBuild";

/**
 * Which gating the loaded tree gets once the next-build flag is on
 * (LAKE-CHECKPOINTS §2).
 * - "inactive": lakes don't apply, and today's unlock cascade keeps working.
 *   Either the flag is off, or the tree ships no lakes file and this device
 *   isn't testing lakes.
 * - "lakes": the tree's lakes file, valid for this content version with its
 *   course-gating file. A testing device on a tree with no lakes file gets a
 *   schedule derived from course-gating instead.
 * - "failClosed": the manifest names a lakes file that is missing or that the
 *   app doesn't understand, or course-gating isn't usable. Only Foundations is
 *   open.
 */
export type LakeScheduleLoad =
  | { readonly mode: "inactive" }
  | { readonly mode: "lakes"; readonly schedule: LakeSchedule }
  | { readonly mode: "failClosed" };

/** A lakes file name the loader will fetch; anything else fails closed. */
export const LAKES_FILE_NAME = /^lakes\.[0-9a-f]{8}\.json$/;

const memo = new Map<string, Promise<LakeScheduleLoad>>();

type LakeResolution = { readonly load: LakeScheduleLoad; readonly keep: boolean };

export async function loadLakeSchedule(
  lang: LanguageCode
): Promise<{ index: ContentIndex; load: LakeScheduleLoad }> {
  const index = await loadIndex(lang);
  if (!nextBuildEnabled()) return { index, load: { mode: "inactive" } };
  const override = nextBuildOverride();
  const key = `${lang}:${index.version}:${override ? "override" : "build"}`;
  let pending = memo.get(key);
  if (!pending) {
    // The slot keeps this promise comparable after it is stored. A failed
    // fetch is dropped so the next check requests the file again; a newer
    // entry for the same key is left alone.
    const slot: { current?: Promise<LakeScheduleLoad> } = {};
    const stored = resolveLakes(lang, index, override).then((resolved) => {
      if (!resolved.keep && memo.get(key) === slot.current) memo.delete(key);
      return resolved.load;
    });
    slot.current = stored;
    pending = stored;
    memo.set(key, pending);
  }
  return { index, load: await pending };
}

/** Every lesson of the tree counts toward the lakes: the path, bonus and
 *  supplemental lessons. */
export function totalLessons(index: ContentIndex): number {
  return index.lessons.length + (index.bonus?.length ?? 0) + (index.supplemental?.length ?? 0);
}

async function resolveLakes(lang: LanguageCode, index: ContentIndex, override: boolean): Promise<LakeResolution> {
  const [file, gatingResult] = await Promise.all([
    lakeFileName(lang, index.version, "lakes"),
    loadCourseGating(lang),
  ]);
  const gatingLoad = gatingResult.load;
  const gatingTransient = gatingLoad.mode === "failClosed" && gatingResult.transient;
  if (file === undefined) return { load: { mode: "failClosed" }, keep: false };
  if (file === null) {
    if (!override || gatingLoad.mode !== "gated") {
      // A transient gating failure must not freeze a derived schedule inactive.
      return { load: { mode: "inactive" }, keep: !(override && gatingTransient) };
    }
    return {
      load: { mode: "lakes", schedule: deriveLakeSchedule(gatingLoad.gating, lang, totalLessons(index)) },
      keep: true,
    };
  }
  if (!LAKES_FILE_NAME.test(file)) return { load: { mode: "failClosed" }, keep: true };
  // Permanent invalid gating stays memoised; only a transport failure retries.
  if (gatingLoad.mode !== "gated") return { load: { mode: "failClosed" }, keep: !gatingTransient };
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
    const schedule = validateLakeSchedule(body, gatingLoad.gating);
    if (schedule) return { load: { mode: "lakes", schedule }, keep: true };
    return { load: { mode: "failClosed" }, keep: true };
  } catch {
    return { load: { mode: "failClosed" }, keep: true };
  }
}

/** Test seam. */
export function clearLakeScheduleMemo(): void {
  memo.clear();
}
