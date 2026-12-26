/**
 * The optional page after Foundations lessons 50 and 100: when it is due, and
 * the note on this device that it has been opened. Nothing else in the course
 * reads any of it. These are not the lakes, which other files also call
 * checkpoints: those count all finished lessons and open pathways.
 */
import { SUPPORTED_LANGUAGES, type LanguageCode } from "./content";
import { canDoLines, type CourseCheckpointAt } from "./courseCheckpointLines";
import type { CourseGatingState } from "./courseGatingState";
import { isFullCuratedCourse } from "./lastPathway";
import { accountOwnedStorageKey } from "./localNamespace";

const seenKey = (language: string) => `polku-course-checkpoint:${language}`;

/** The guest's key for each language. */
export function courseCheckpointKeys(): string[] {
  return SUPPORTED_LANGUAGES.map(seenKey);
}

export const courseCheckpointHref = (at: CourseCheckpointAt) => `/lake?lesson=${at}`;

/** The last of the two lessons finished with every Foundations lesson before it, or null. Reads nothing from the device. */
export function reachedCourseCheckpoint(
  state: CourseGatingState | null,
  language: string,
  lines: typeof canDoLines = canDoLines,
): CourseCheckpointAt | null {
  if (state?.mode !== "gated" || !state.evaluation || state.lakes?.mode !== "lakes" || !isFullCuratedCourse(state.index)) return null;
  const n = state.evaluation.frontierIndex;
  const at = n >= 100 ? 100 : n >= 50 ? 50 : null;
  return at !== null && lines(language, at).length > 0 ? at : null;
}

/** 0 when there is no usable note, or it is from before `epoch`, the last progress reset. */
export function readSeenCheckpoint(language: string, epoch: string): 0 | CourseCheckpointAt {
  try {
    const note: unknown = JSON.parse(window.localStorage.getItem(accountOwnedStorageKey(seenKey(language))) ?? "null");
    if (!note || typeof note !== "object") return 0;
    const { at, ts } = note as Record<string, unknown>;
    if ((at !== 50 && at !== 100) || typeof ts !== "string" || Number.isNaN(Date.parse(ts))) return 0;
    return epoch && ts < epoch ? 0 : at;
  } catch {
    return 0;
  }
}

/** Opening 50 again after 100 keeps 100. A note from before the last reset is replaced. */
export function writeSeenCheckpoint(language: LanguageCode, at: CourseCheckpointAt, epoch: string): void {
  if (readSeenCheckpoint(language, epoch) >= at) return;
  try {
    window.localStorage.setItem(accountOwnedStorageKey(seenKey(language)), JSON.stringify({ at, ts: new Date().toISOString() }));
  } catch {
    // Without the note the page is offered again.
  }
}

/** The page to offer: reached, and not opened since the last progress reset. */
export function dueCourseCheckpoint(
  state: CourseGatingState | null,
  language: string,
  lines?: typeof canDoLines,
): CourseCheckpointAt | null {
  const at = reachedCourseCheckpoint(state, language, lines);
  return at !== null && at > readSeenCheckpoint(language, state!.lakes!.epoch) ? at : null;
}
