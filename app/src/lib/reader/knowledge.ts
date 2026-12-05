/**
 * Reader display ladder, local compatibility copy for the maturity-constants
 * lane. Unify these values with the scheduler's exported 0-4 ladder constants
 * when that lane merges; Reader must not become a second maturity authority.
 */
export const READER_KNOWLEDGE_INTERVAL_DAYS = {
  familiar: 7,
  strong: 30,
  known: 90,
} as const;

export type ReaderKnowledgeLevel = 0 | 1 | 2 | 3 | 4;
export type ReaderInstanceLevel = 1 | 2 | 3 | 4;

/** Map read-only FSRS scheduled_days to the Reader's five display levels. */
export function readerKnowledgeLevelFromInterval(
  scheduledDays: number | null
): ReaderKnowledgeLevel {
  if (scheduledDays === null) return 0;
  if (scheduledDays >= READER_KNOWLEDGE_INTERVAL_DAYS.known) return 4;
  if (scheduledDays >= READER_KNOWLEDGE_INTERVAL_DAYS.strong) return 3;
  if (scheduledDays >= READER_KNOWLEDGE_INTERVAL_DAYS.familiar) return 2;
  return 1;
}

export function resolveReaderKnowledgeLevel(params: {
  scheduledDays: number | null;
  lemmaKnown?: boolean;
  instanceLevel?: ReaderInstanceLevel;
}): ReaderKnowledgeLevel {
  if (params.instanceLevel !== undefined) return params.instanceLevel;
  if (params.lemmaKnown) return 4;
  return readerKnowledgeLevelFromInterval(params.scheduledDays);
}
