/**
 * How big a card's face text may be so that it fits the card (CARD-FIT, CARD-FIT-2LINE).
 *
 * The rule: the size the stylesheet sets is the MAXIMUM, so a short
 * face never grows past it and an untouched face keeps that exact size; a word is never broken inside
 * itself; the font shrinks until the LONGEST SINGLE WORD fits the column. A face takes ONE line when
 * that fits at a readable size (CARD_FIT_ONE_LINE_RATIO of the maximum), otherwise at most
 * CARD_FIT_MAX_LINES (2) lines between its words, and shrinks further rather than take a third; only
 * at CARD_FIT_MIN does a face that still needs more take more lines. A shrunk face is a whole px size
 * (never below CARD_FIT_MIN). If a word is still wider than the column at the minimum, the face is
 * the last resort: the minimum size, and the word may break inside itself.
 *
 * Pure: it does not estimate. The caller draws a trial size and reports what was drawn (the lines,
 * and whether a word is wider than the column), so the answer is the drawn one (cardFitDom.ts).
 */

/** The smallest size a face is fitted to, in px. Below it the last resort applies. */
export const CARD_FIT_MIN = 18;

/** The most lines a face may take before it shrinks further. */
export const CARD_FIT_MAX_LINES = 2;

/**
 * A face stays on one line while its one-line size is at least this share of the maximum; below that,
 * two lines at a larger size read better.
 */
export const CARD_FIT_ONE_LINE_RATIO = 0.8;

/** What a trial size draws. */
export interface CardFitDrawn {
  /** The lines the face takes at the trial size (0 for an empty face). */
  lines: number;
  /** A word is wider than the column at the trial size. */
  wide: boolean;
}

export interface CardFitInput {
  /** The size the stylesheet sets, in px (may be fractional): the largest the face may be. */
  max: number;
  min?: number;
  maxLines?: number;
  /** A one-line size at least this share of `max` is preferred to two lines at a larger size. */
  oneLineRatio?: number;
  /** Draws the face at `size` and says what it drew. Called with `max` itself first, then whole sizes below it. */
  draw: (size: number) => CardFitDrawn;
}

export interface CardFitResult {
  /** `max` itself, or a whole px size below it, never below the minimum (a `max` under the minimum is kept as it is). */
  size: number;
  /** The lines drawn at `size`. */
  lines: number;
  /** A word is still wider than the column at the minimum: it may break inside itself. */
  lastResort: boolean;
}

export function cardFit({
  max,
  min = CARD_FIT_MIN,
  maxLines = CARD_FIT_MAX_LINES,
  oneLineRatio = CARD_FIT_ONE_LINE_RATIO,
  draw,
}: CardFitInput): CardFitResult {
  if (!(max > 0) || !Number.isFinite(max)) return { size: Number.isFinite(max) && max > 0 ? max : 0, lines: 1, lastResort: false };
  const floor = Math.min(min, max);
  const oneLineFloor = Math.max(floor, Math.ceil(max * oneLineRatio));
  const fits = (drawn: CardFitDrawn) => !drawn.wide && drawn.lines <= maxLines;
  // The exact stylesheet size first, then each whole size below it, from the largest down: the first size
  // that fits, and the first size that fits on one line (only while it is still readable).
  let within: CardFitResult | null = null;
  let last: CardFitDrawn = { lines: 1, wide: false };
  for (let size = max; size >= floor; size = size === max ? (Number.isInteger(max) ? max - 1 : Math.floor(max)) : size - 1) {
    last = draw(size);
    if (fits(last)) {
      within ??= { size, lines: last.lines, lastResort: false };
      if (last.lines <= 1) return size >= oneLineFloor ? { size, lines: last.lines, lastResort: false } : within;
    }
    if (within !== null && size <= oneLineFloor) return within;
  }
  return within ?? { size: floor, lines: last.lines, lastResort: last.wide };
}
