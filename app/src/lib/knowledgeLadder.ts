/**
 * Canonical interval ladder for learner knowledge. The reader color gradient
 * and every maturity decision should consume this ordered data directly.
 * Level 0 is the absence of a scheduled card; later levels are inclusive
 * lower bounds measured in scheduled interval days.
 */
export const KNOWLEDGE_LADDER = [
  { level: 0, key: "unseen", minIntervalDays: null },
  { level: 1, key: "learning", minIntervalDays: 0 },
  { level: 2, key: "familiar", minIntervalDays: 7 },
  { level: 3, key: "known", minIntervalDays: 30 },
  { level: 4, key: "mature", minIntervalDays: 90 },
] as const;
