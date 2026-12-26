// auth-js removes the stored session on every refresh error except
// AuthRetryableFetchError, so a non-retryable refresh error cannot succeed on
// retry.

export type SyncFailureClass = "offline" | "needs-sign-in" | "error";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function classifySyncFailure(
  error: unknown,
  online: boolean | undefined,
): SyncFailureClass {
  if (isObject(error) && error.name === "AccountError") {
    if (error.retryable === true) {
      return "offline";
    }
    if (error.code === "not_configured") {
      return "error";
    }
    return "needs-sign-in";
  }

  if (online === false) {
    return "offline";
  }

  // An HTTP refusal from the sync server is not a network failure.
  if (isObject(error) && error.name === "SyncHttpError") {
    return "error";
  }

  if (isObject(error) && error.retryable === true) {
    return "offline";
  }

  if (
    isObject(error) &&
    (error.name === "TypeError" ||
      error.name === "AbortError" ||
      error.name === "TimeoutError" ||
      error.name === "ChunkLoadError")
  ) {
    return "offline";
  }

  return "error";
}

export const SYNC_BUDGET_PAUSE_COPY = "Sync paused for today; your progress is safe on this device";

export class SyncBudgetPausedError extends Error {
  readonly retryable = false;

  readonly until: number;
  readonly elapsedDeadline?: number;
  constructor(until: number, elapsedDeadline?: number) {
    super(SYNC_BUDGET_PAUSE_COPY);
    this.until = until;
    this.elapsedDeadline = elapsedDeadline;
    this.name = "SyncBudgetPausedError";
  }
}
