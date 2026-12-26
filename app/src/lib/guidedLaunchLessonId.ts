/**
 * Which lesson the Guided choice asks about for a launch. A lesson launch names its lesson in the route (`/session/<lesson>`).
 * The home start buttons launch the daily session instead (`/session/daily:<lang>?review=0&learn=5&lesson=<lesson>`): its route
 * id is `daily:<lang>`, which is no pack lesson, so the choice answered Learn and no Patterns played. A daily launch with no
 * review part (`review=0`) is a learn launch of the one lesson it names, so that lesson is the one asked about. Every other
 * launch, a daily launch with reviews included among them, asks about the route's own id, as before. No React, no state.
 */

import { isDailySessionId } from "./content";

export function guidedLaunchLessonId(
  routeLessonId: string,
  params: Pick<URLSearchParams, "get" | "getAll">
): string {
  if (!isDailySessionId(routeLessonId) || params.get("review") !== "0") return routeLessonId;
  const named = params.getAll("lesson");
  return named.length === 1 && named[0].length > 0 ? named[0] : routeLessonId;
}
