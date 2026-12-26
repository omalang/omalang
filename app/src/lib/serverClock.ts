/** How long the question may hold a press. */
const PATIENCE_MS = 3_000;

/** The question itself; rejects when the request fails. */
async function ask(signal: AbortSignal): Promise<number | null> {
  const before = Date.now();
  // The random part keeps a cache on the way from answering with an old Date. Both service workers let HEAD through.
  const { headers } = await fetch("/omalang-icon.svg?clock=" + crypto.randomUUID(), {
    method: "HEAD", cache: "no-store", credentials: "same-origin", redirect: "manual", signal,
  });
  const after = Date.now();
  if (Number(headers.get("Age") ?? 0) !== 0) return null; // a cache's answer: its Date is old
  const server = Date.parse(headers.get("Date") ?? "");
  return Number.isNaN(server) ? null : (before + after) / 2 - server;
}

/**
 * How far this device's clock is ahead of the server's, in milliseconds (behind: negative), or null when that can't be
 * told: no connection, no answer within 3 seconds, or no usable Date. Any answer with a Date counts, a 404 too. Never throws.
 */
export async function deviceClockError(): Promise<number | null> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The timer answers by itself, so a request that ignores the abort can't hold the press.
  const silence = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
      abort.abort();
    }, PATIENCE_MS);
  });
  try {
    return await Promise.race([ask(abort.signal), silence]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
