/**
 * The Already-knew scheduling choices as Settings shows them: each label and
 * its help name the interval the scheduler actually seeds, so they can't
 * disagree. The longest tier is stored as "never" but seeds a first review in
 * ten years, so it reads "10 years", not "Never".
 */
import { ALREADY_KNOWN_SEED_INTERVAL_DAYS } from "./scheduler";
import { ALREADY_KNOWN_SCHEDULING_OPTIONS, type AlreadyKnownScheduling } from "./settings";

export interface AlreadyKnownTier {
  readonly value: AlreadyKnownScheduling;
  /** "90 days", "10 years". */
  readonly label: string;
  /** "Schedules the first review in about 90 days." */
  readonly consequence: string;
}

/** An interval in days as a label: whole years from two years up, else days. */
export function intervalLabel(days: number): string {
  if (days >= 730 && days % 365 === 0) return `${days / 365} years`;
  return `${days} ${days === 1 ? "day" : "days"}`;
}

export const ALREADY_KNOWN_TIERS: readonly AlreadyKnownTier[] = ALREADY_KNOWN_SCHEDULING_OPTIONS.map((value) => {
  const label = intervalLabel(ALREADY_KNOWN_SEED_INTERVAL_DAYS[value]);
  return { value, label, consequence: `Schedules the first review in about ${label}.` };
});
