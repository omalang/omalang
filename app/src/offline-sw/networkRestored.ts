export const NETWORK_RESTORED_MESSAGE = 'polku-network-restored';
export const NETWORK_FAILURE_WINDOW_MS = 60_000;

export function trackNetwork<F extends (...args: never[]) => Promise<unknown>>(
  fetcher: F,
  deps: { now(): number; notify(): void },
): F {
  let failureAt: number | null = null;

  const tracked = (...args: never[]): Promise<unknown> => {
    return fetcher(...args).then(
      (response) => {
        if (failureAt !== null) {
          const elapsed = deps.now() - failureAt;
          failureAt = null;
          if (elapsed <= NETWORK_FAILURE_WINDOW_MS) {
            try {
              deps.notify();
            } catch {
              // Notification failures must not affect the response.
            }
          }
        }
        return response;
      },
      (error) => {
        failureAt = deps.now();
        throw error;
      },
    );
  };

  return tracked as unknown as F;
}
