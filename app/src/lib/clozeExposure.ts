/**
 * Read-only exposure counters for the cloze debug hook.
 *
 * Derived from the same answered-attempt evidence the sentence selector uses:
 * lemmas by card, sentences by sentence_id, and realizations by (card, surface)
 * for attempts that carry a surface. Ranking never consumes these counters;
 * they exist to observe realization coverage.
 */
import { progressSince, resetEpochFor } from "@/lib/progressBoundary";
import { loadEventLog } from "./events";

export interface ClozeExposureSnapshot {
  lemmas: Record<string, number>;
  sentences: Record<string, number>;
  realizations: { card: string; surface: string; served: number }[];
}

/** Answered cloze attempts on one card: the diagnostic-forms ramp input. */
export async function clozeLemmaExposures(language: string, card: string): Promise<number> {
  const log = await loadEventLog();
  let count = 0;
  for (const event of progressSince(log.attempts, resetEpochFor(log.progressResets, language))) {
    if (event.lang === language && event.concept === card && event.payload.context === "cloze") count++;
  }
  return count;
}

export async function clozeExposureSnapshot(
  language: string
): Promise<ClozeExposureSnapshot> {
  const log = await loadEventLog();
  const lemmas = new Map<string, number>();
  const sentences = new Map<string, number>();
  const realizations = new Map<string, { card: string; surface: string; served: number }>();
  for (const event of progressSince(log.attempts, resetEpochFor(log.progressResets, language))) {
    const payload = event.payload;
    if (event.lang !== language || payload.context !== "cloze") continue;
    lemmas.set(event.concept, (lemmas.get(event.concept) ?? 0) + 1);
    if (typeof payload.sentence_id === "string") {
      sentences.set(payload.sentence_id, (sentences.get(payload.sentence_id) ?? 0) + 1);
    }
    if (typeof payload.surface === "string" && payload.surface) {
      const key = `${event.concept}\u0000${payload.surface}`;
      const current = realizations.get(key);
      if (current) current.served++;
      else realizations.set(key, { card: event.concept, surface: payload.surface, served: 1 });
    }
  }
  return {
    lemmas: Object.fromEntries([...lemmas].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    sentences: Object.fromEntries([...sentences].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    realizations: [...realizations.values()].sort((a, b) =>
      a.card !== b.card ? (a.card < b.card ? -1 : 1) : a.surface < b.surface ? -1 : a.surface > b.surface ? 1 : 0
    ),
  };
}
