/**
 * Why a lesson or search row can't be started (UX07 §3). Answers are derived
 * from the state passed in; this module keeps no cache.
 */
import { FOUNDATIONS_PATHWAY } from "./courseGating";
import type { CourseGatingState } from "./courseGatingState";
import { pathwayMapHref } from "./courseMapLinks";
import { OPEN_COURSE_MAP } from "./courseMapNames";
import { lakeOpening } from "./lakeGating";
import type { Lake, LakeUnlock } from "./lakeSchedule";
import type { SearchGroup, SearchPlacement } from "./searchIdentity";

/** Approved UX07 §3 copy. The Reader-off body is owned elsewhere. */
export const LOCK_COPY = {
  opensAtLake: (lakeIndex: number) => `Opens at lake ${lakeIndex}.`,
  opensAtLakeShort: (lakeIndex: number) => `Opens at lake ${lakeIndex}`,
  lessonsToGo: (lessonsRemaining: number) => `${lessonsRemaining} more lessons to go.`,
  comesLaterIn: (label: string) => `Comes later in ${label}.`,
  laterIn: (label: string) => `Later in ${label}`,
  continuePathway: (label: string) => `Continue ${label}`,
  notScheduled: "Comes later in your course.",
  notScheduledShort: "Later in your course",
  checking: "Checking…",
  checkFailed: "Couldn’t check what’s open.",
  checkFailedShort: "Couldn’t check",
  wordLoadFailed: "Couldn’t add this word.",
  meaningFailed: "Couldn’t resolve this meaning.",
  meaningFailedShort: "Couldn’t load this meaning",
  meaningUnavailable: "Meaning resolution is unavailable for this content version.",
  tryAgain: "Try again",
  retry: "Retry",
  foundationsFallback: "Foundations",
  featureUnknown: (feature: string) => `Couldn’t check whether ${feature} is open.`,
  backToHome: "Back to Home",
  backToHomeLower: "Back to home",
  readerUnavailable: "Reader is not available",
} as const;

export type LockReason =
  | { kind: "lake"; lakeIndex: number; lessonsRemaining: number }
  | { kind: "foundations-later" }
  | { kind: "not-scheduled" }
  | { kind: "checking" }
  | { kind: "check-failed" }
  | { kind: "word-load-failed" }
  | { kind: "meaning-failed"; message: string | null }
  | { kind: "meaning-unavailable" };

/** The lake that opens a closed topic pathway; same rule as lessonLake. */
function closedPathwayLake(state: CourseGatingState, lessonId: string): Lake | null {
  const pathwayId = state.evaluation?.pathwayOf(lessonId);
  const lakes = state.lakes;
  if (!lakes || !pathwayId || pathwayId === FOUNDATIONS_PATHWAY) return null;
  const unlock: LakeUnlock = `pathway:${pathwayId}`;
  return lakes.access.has(unlock) ? null : lakeOpening(lakes.schedule, unlock);
}

function foundationsLabel(labels: ReadonlyMap<string, string>): string {
  return labels.get(FOUNDATIONS_PATHWAY) ?? LOCK_COPY.foundationsFallback;
}

function placedLessonIds(placements: readonly SearchPlacement[]): string[] {
  const lessonIds: string[] = [];
  for (const placement of placements) {
    const meta = placement.meta as { id?: unknown } | undefined;
    if (typeof meta?.id === "string" && meta.id.length > 0) lessonIds.push(meta.id);
  }
  return lessonIds;
}

function hiddenPlacementReason(
  state: CourseGatingState,
  failed: boolean,
  lessonIds: readonly string[],
): LockReason {
  let nearestLake: Extract<LockReason, { kind: "lake" }> | null = null;
  let foundationsLater = false;
  let checkFailed = false;
  for (const lessonId of lessonIds) {
    const reason = lessonLockReason({ state, failed, lessonId });
    if (reason?.kind === "lake") {
      if (nearestLake === null || reason.lakeIndex < nearestLake.lakeIndex) nearestLake = reason;
    } else if (reason?.kind === "foundations-later") {
      foundationsLater = true;
    } else if (reason?.kind === "check-failed") {
      checkFailed = true;
    }
  }
  if (nearestLake) return nearestLake;
  if (foundationsLater) return { kind: "foundations-later" };
  if (checkFailed) return { kind: "check-failed" };
  return { kind: "not-scheduled" };
}

/** Why a lesson can't be started now; null when it can (or the tree is ungated, or owner mode). */
export function lessonLockReason(input: {
  state: CourseGatingState | null;
  failed: boolean;
  lessonId: string;
}): LockReason | null {
  const { state, failed, lessonId } = input;
  if (state === null) return failed ? { kind: "check-failed" } : { kind: "checking" };
  const evaluation = state.evaluation;
  if (evaluation === null) return null;
  if (evaluation.canStart(lessonId)) return null;
  if (evaluation.failClosed || state.mode === "failClosed") return { kind: "check-failed" };
  const lakes = state.lakes;
  if (lakes?.mode === "lakes") {
    const lake = closedPathwayLake(state, lessonId);
    if (lake) {
      return {
        kind: "lake",
        lakeIndex: lake.index,
        lessonsRemaining: Math.max(0, lake.at - lakes.n),
      };
    }
  }
  if (evaluation.pathwayOf(lessonId) === FOUNDATIONS_PATHWAY) return { kind: "foundations-later" };
  if (lakes?.mode === "failClosed") return { kind: "check-failed" };
  return { kind: "not-scheduled" };
}

/** A search result's word-level reason; null when some placement lets the word be learned. */
export function searchResultLock(input: {
  group: Pick<SearchGroup, "status" | "error" | "placements" | "learnNow">;
  inCustom: boolean;
  state: CourseGatingState | null;
  failed: boolean;
}): LockReason | null {
  const { group, inCustom, state, failed } = input;
  if (inCustom) return null;
  if (group.status === "error") return { kind: "meaning-failed", message: group.error ?? null };
  if (group.status === "unavailable") return { kind: "meaning-unavailable" };
  if (state === null) return failed ? { kind: "check-failed" } : { kind: "checking" };
  const evaluation = state.evaluation;
  if (evaluation === null) return group.learnNow.available ? null : { kind: "word-load-failed" };

  const lessonIds = placedLessonIds(group.placements);
  if (lessonIds.some((lessonId) => evaluation.canStart(lessonId))) {
    return group.learnNow.available ? null : { kind: "word-load-failed" };
  }
  return hiddenPlacementReason(state, failed, lessonIds);
}

export function lockCopy(
  reason: LockReason,
  labels: ReadonlyMap<string, string>,
): { line: string; detail: string | null; short: string } {
  switch (reason.kind) {
    case "lake":
      return {
        line: LOCK_COPY.opensAtLake(reason.lakeIndex),
        detail: reason.lessonsRemaining > 0 ? LOCK_COPY.lessonsToGo(reason.lessonsRemaining) : null,
        short: LOCK_COPY.opensAtLakeShort(reason.lakeIndex),
      };
    case "foundations-later": {
      const label = foundationsLabel(labels);
      return { line: LOCK_COPY.comesLaterIn(label), detail: null, short: LOCK_COPY.laterIn(label) };
    }
    case "not-scheduled":
      return { line: LOCK_COPY.notScheduled, detail: null, short: LOCK_COPY.notScheduledShort };
    case "checking":
      return { line: LOCK_COPY.checking, detail: null, short: LOCK_COPY.checking };
    case "check-failed":
      return { line: LOCK_COPY.checkFailed, detail: null, short: LOCK_COPY.checkFailedShort };
    case "word-load-failed":
      return { line: LOCK_COPY.wordLoadFailed, detail: null, short: LOCK_COPY.wordLoadFailed };
    case "meaning-failed":
      return {
        line: reason.message ?? LOCK_COPY.meaningFailed,
        detail: null,
        short: LOCK_COPY.meaningFailedShort,
      };
    case "meaning-unavailable":
      return { line: LOCK_COPY.meaningUnavailable, detail: null, short: LOCK_COPY.meaningUnavailable };
  }
}

export function lockAction(
  reason: LockReason,
  input: { labels: ReadonlyMap<string, string>; lakeland: boolean },
): { kind: "link"; label: string; href: string } | { kind: "retry"; label: string } | null {
  switch (reason.kind) {
    case "lake":
    case "not-scheduled":
      return { kind: "link", label: OPEN_COURSE_MAP, href: "/pathways" };
    case "foundations-later":
      return {
        kind: "link",
        label: LOCK_COPY.continuePathway(foundationsLabel(input.labels)),
        href: pathwayMapHref({ pathwayId: FOUNDATIONS_PATHWAY, visible: true, lakeland: input.lakeland }),
      };
    case "check-failed":
    case "word-load-failed":
      return { kind: "retry", label: LOCK_COPY.tryAgain };
    case "meaning-failed":
      return { kind: "retry", label: LOCK_COPY.retry };
    case "checking":
    case "meaning-unavailable":
      return null;
  }
}
