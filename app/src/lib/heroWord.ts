/**
 * The size of the learn card's hero word (tokens-v4 §2): Manrope 54/64.
 *
 * "A word wider than 342px at 54px steps down to 44, then 36, and keeps its
 * 64px line box, so the meaning slot never moves. It is never clipped or
 * wrapped mid-word." 342 px is the column at 390 wide; the app uses the
 * column it actually has.
 *
 * The design stops at 36. Past it (a 20-letter compound such as
 * "tarkoituksenmukainen" is 368 px at 36), a single word takes the largest
 * whole size that fits on its one line. A phrase may instead break between
 * its words, never inside one, when that keeps it larger: at 36, or at the
 * size its longest word fits. A leading article or infinitive marker stays
 * with its word ("en arbetslöshetsförsäkringsavgift" is one unit).
 *
 * Only below the floor, where no size that still reads as the hero fits (a
 * narrow column at 150-200% zoom), does a word break inside itself: the last
 * resort, instead of being clipped.
 */

/** The design's sizes, in order. */
export const HERO_WORD_STEPS = [54, 44, 36] as const;

/** The size the widths are measured at. */
export const HERO_WORD_BASE = 54;

/**
 * Below this a fitted word would stop reading as the hero. No course word
 * comes near it at 100%: the longest, a 34-letter compound, fits a 342 px
 * column at 19. A word that would need less is set at the floor and may break
 * anywhere (the last resort, instead of being clipped).
 */
export const HERO_WORD_FLOOR = 16;

export interface HeroWordMeasure {
  /** The whole word or phrase on one line, at 54 px. */
  width: number;
  /**
   * The widest unit that must not break, at 54 px: the word itself, or a
   * phrase's widest word (with its article, if it leads). Equal to `width`
   * for a single word.
   */
  longest: number;
  /** The column's width. */
  available: number;
  /** The sizes to try, largest first. Default: HERO_WORD_STEPS. */
  steps?: readonly number[];
}

/**
 * Where the word may break across lines:
 * - "none": it stays on its one line;
 * - "words": a phrase breaks between its words, never inside one;
 * - "anywhere": the last resort below the floor, where even a single word
 *   breaks inside itself rather than be clipped.
 */
export type HeroWordWrap = "none" | "words" | "anywhere";

export interface HeroWordLayout {
  /** Font size in px. */
  size: number;
  wrap: HeroWordWrap;
}

const BASE_LAYOUT: HeroWordLayout = { size: HERO_WORD_BASE, wrap: "none" };

/** The largest whole size at which `width` (measured at 54) fits `available`. */
function fittedSize(width: number, available: number): number {
  return Math.floor((HERO_WORD_BASE * available) / width);
}

export function heroWordLayout({ width, longest, available, steps = HERO_WORD_STEPS }: HeroWordMeasure): HeroWordLayout {
  if (!(width > 0) || !(available > 0) || !Number.isFinite(width) || !Number.isFinite(available)) {
    return BASE_LAYOUT;
  }
  for (const size of steps) {
    if ((width * size) / HERO_WORD_BASE <= available) return { size, wrap: "none" };
  }
  const single = fittedSize(width, available);
  const phrase = longest > 0 && longest < width;
  const broken = phrase ? Math.min(steps[steps.length - 1], fittedSize(longest, available)) : 0;
  if (broken > single && broken >= HERO_WORD_FLOOR) return { size: broken, wrap: "words" };
  if (single >= HERO_WORD_FLOOR) return { size: single, wrap: "none" };
  return { size: HERO_WORD_FLOOR, wrap: "anywhere" };
}
