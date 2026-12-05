// auth-js removes the stored session on every refresh error except
// AuthRetryableFetchError, so a non-retryable refresh error cannot succeed on
// retry; see `docs/offline-auth-errors.md`.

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

  // an HTTP refusal from the sync server is not a network failure.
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
