// The last checkpoint in the interface.
export const CURATED_FULL = 100;
export const CURATED_COUNTS: readonly number[] = [30, CURATED_FULL];
export const patternAllowed = (position: number, count: number) => count === CURATED_FULL || position <= 20;
