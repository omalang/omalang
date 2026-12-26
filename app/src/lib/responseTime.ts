/** Shared duration limit for answer writers, sync validators and clampLegacyGrammarResponseMs. */
export const MAX_RESPONSE_MS = 600_000;
export function boundedResponseMs(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_RESPONSE_MS, Math.max(0, Math.round(value)));
}

/** Older grammar attempts may carry response_ms over the cap. The client edges clamp
 *  copies (outbound wire, inbound pull), never stored rows and never the server. Returns the same object
 *  when nothing changes, else a shallow copy. */
export function clampLegacyGrammarResponseMs<T>(event: T): T {
  if (typeof event !== "object" || event === null || Array.isArray(event)) return event;
  const record = event as Record<string, unknown>;
  if (record.type !== "grammar_attempt") return event;
  const ms = record.response_ms;
  if (typeof ms !== "number" || !Number.isSafeInteger(ms) || ms <= MAX_RESPONSE_MS) return event;
  return { ...record, response_ms: MAX_RESPONSE_MS } as T;
}
