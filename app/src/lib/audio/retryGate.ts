/**
 * Bounded, demand-driven retry. No timers: an attempt only happens when a
 * caller asks, at most once per window. 2 s, 10 s, 30 s, then 60 s for every later failure.
 */
export const RETRY_DELAYS_MS: readonly number[] = [2_000, 10_000, 30_000, 60_000];

export interface RetryGate {
  /** True when an attempt may start now. */
  open(): boolean;
  /** A transient failure: closes the gate for the next delay. */
  fail(): void;
  /** Any definitive answer or success: back to open. */
  succeed(): void;
}

// Read Date.now() at call time (not a captured reference) so a faked Date applies.
export function createRetryGate(now: () => number = (): number => Date.now()): RetryGate {
  let failures = 0;
  let failedAt = 0;
  let until = 0;
  return {
    open: (): boolean => {
      if (failures === 0) return true;
      const at = now();
      // A clock that stepped back past the last failure must not stall recovery.
      return at >= until || at < failedAt;
    },
    fail: (): void => {
      failures += 1;
      const step = Math.min(failures, RETRY_DELAYS_MS.length) - 1;
      failedAt = now();
      until = failedAt + (RETRY_DELAYS_MS[step] ?? 60_000);
    },
    succeed: (): void => {
      failures = 0;
      failedAt = 0;
      until = 0;
    },
  };
}
