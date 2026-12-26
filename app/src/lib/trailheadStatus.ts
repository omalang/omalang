/** Where the welcome stands: the first lesson's download, or `settled` (loaded, nothing new to start). */
export type TrailheadStatus = "preparing" | "slow" | "failed" | "ready" | "settled";

/** Inputs of the welcome's status (app/page.tsx). */
export interface TrailheadStatusInput {
  /** A language write from the welcome is still pending. */
  readonly writing: boolean;
  /** Home's data is loaded and current (`ready` in page.tsx, which implies `data`). */
  readonly loaded: boolean;
  /** New words left in the course (`data.totalNew`). */
  readonly totalNew: number;
  /** Home names a lesson to start (`data.dailySelection?.lessonId` is non-empty). */
  readonly hasLesson: boolean;
  /** Home has an error. */
  readonly failed: boolean;
  /** Lesson 1 can start from its own file (no course read yet). */
  readonly lessonOne?: boolean;
  /** The 10 s fallback fired. */
  readonly slow: boolean;
}

/**
 * The welcome's status. Loaded data always settles: "ready" only when Start can
 * open a lesson with new words, otherwise "settled" (Continue to Home). A loaded
 * course never stays on "preparing".
 */
export function trailheadStatus(input: TrailheadStatusInput): TrailheadStatus {
  if (input.writing) return "preparing";
  if (input.loaded) return input.totalNew > 0 && input.hasLesson ? "ready" : "settled";
  if (input.lessonOne) return "ready";
  if (input.failed) return "failed";
  if (input.slow) return "slow";
  return "preparing";
}
