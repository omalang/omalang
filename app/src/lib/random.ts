/**
 * Random sampling helpers (Hard product rule 2: random selection is the
 * default for both Learn and Review session composition).
 */

/** Fisher-Yates shuffle, returns a new array (does not mutate input). */
export function shuffle<T>(items: readonly T[]): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Take a random sample of at most `count` items (order randomized). */
export function sample<T>(items: readonly T[], count: number): T[] {
  return shuffle(items).slice(0, Math.min(count, items.length));
}

/** Return true/false with 50/50 odds — used to pick card direction. */
export function coinFlip(): boolean {
  return Math.random() < 0.5;
}
