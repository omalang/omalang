import { customSessionId, readingSessionId, type ContentIndex } from "./content";
import { deriveCustomStaging, buildNidLocationMap, resolveCustomSessionLesson } from "./customLesson";
import { dueNids, filterReported, filterReportedLite, knownSet } from "./scheduler";
import { schedulingToday } from "./clock";
import { buildSessionUrl } from "./sessionNavigation";
import { reviewModeFromExerciseTypes, type ExerciseTypeSelection } from "./exerciseTypes";

export type LearnNowSource = "search" | "reader";
export interface LearnNowCounts {
  staged: number;   // staged entries for this source
  held: number;     // staged entries with no course placement, before filtering reports
  ready: number;    // placed entries remaining after filtering reports
  newCount: number; // ready entries not in knownSet (the session's learn pool)
  dueCount: number; // ready entries in dueNids (the session's review pool)
  knownCount: number;             // v3: ready entries in knownSet (the practice pool)
  knownNids: ReadonlySet<string>; // v3: those entries (the Search note, K8)
}
export type LearnNowLaunch =
  | { mode: "learn"; learnCount: number; shown: number }
  | { mode: "review"; shown: number }
  | { mode: "practice"; shown: number }; // v3

export async function learnNowCounts(
  index: ContentIndex, source: LearnNowSource, options?: { exact?: boolean }
): Promise<LearnNowCounts> {
  const lang = index.language;
  let staged: number;
  let held = 0;
  let nids: string[];
  if (options?.exact) {
    const lessonId = source === "search" ? customSessionId(lang) : readingSessionId(lang);
    const lesson = await resolveCustomSessionLesson(index, lessonId);
    const members = await filterReported(lesson?.members ?? [], lang);
    nids = [...new Set(members.map(m => m.nid))];
    staged = nids.length;
  } else {
    const entries = await deriveCustomStaging({ source, lang });
    staged = entries.length;
    if (!staged) return { staged, held, ready: 0, newCount: 0, dueCount: 0, knownCount: 0, knownNids: new Set() };
    const locations = buildNidLocationMap(index);
    const triples = entries.flatMap(({ nid }) => {
      const location = locations.get(nid);
      return location ? [location.triple] : [];
    });
    held = staged - triples.length;
    nids = [...new Set((await filterReportedLite(triples, lang)).map(t => t[0]))];
  }
  const known = await knownSet(nids, lang);
  const due = new Set(await dueNids(nids, schedulingToday(), lang));
  const knownNids = new Set(nids.filter(n => known.has(n)));
  return {
    staged, held, ready: nids.length, newCount: nids.length - knownNids.size,
    dueCount: nids.filter(n => due.has(n)).length, knownCount: knownNids.size, knownNids,
  };
}

export function learnNowLaunch(
  counts: Pick<LearnNowCounts, "newCount" | "dueCount" | "knownCount">, learnCount: number
): LearnNowLaunch | null {
  const { newCount, dueCount, knownCount } = counts;
  if (newCount > 0) return { mode: "learn", learnCount, shown: Math.min(newCount, learnCount) };
  if (dueCount > 0) return { mode: "review", shown: dueCount };
  if (knownCount > 0) return { mode: "practice", shown: knownCount };
  return null;
}

export function learnNowHref(launch: LearnNowLaunch, opts: {
  lang: string; source: LearnNowSource; origin: "home" | "search" | "reader";
  returnTo: string; exerciseTypes?: ExerciseTypeSelection;
}): string {
  const { lang, source, origin, returnTo, exerciseTypes } = opts;
  const lessonId = source === "search" ? customSessionId(lang) : readingSessionId(lang);
  if (launch.mode === "learn") {
    return buildSessionUrl({ lessonId, mode: "learn", count: launch.learnCount, origin, returnTo });
  }
  return buildSessionUrl({
    lessonId, mode: "review", count: "all", origin, returnTo,
    ...(launch.mode === "practice" ? { scope: "practice" } : {}),
    ...(exerciseTypes ? { exerciseTypes, rmode: reviewModeFromExerciseTypes(exerciseTypes) } : {}),
  });
}

export function learnNowStageView(launch: LearnNowLaunch | null | undefined) {
  if (launch === undefined) return "busy" as const;
  if (!launch) return "none" as const;
  return { count: launch.shown, mode: launch.mode };
}
