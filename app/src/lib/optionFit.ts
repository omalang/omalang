/**
 * How the options of one "choose the meaning" question fit their buttons.
 *
 * 1. The style sheet's size if every option fits on one line, else smaller by whole pixels, never under OPTION_FIT_MIN.
 *    All options of a question take the same size.
 * 2. Still too long at the smallest size: meanings are left out from the end, never the first one. Options that would
 *    then read the same are shown whole, on two lines. (Each option already keeps as many meanings as fit, so "one
 *    meaning more" never fits on the line.)
 * 3. A single meaning that is too long even so wraps between its words.
 *
 * Pure: the caller measures. It decides what is drawn only; checking, the stored answer and screen readers use the whole
 * meaning.
 */

/** The smallest size of an option, in px. */
export const OPTION_FIT_MIN = 16;

const SEPARATOR = " \u00b7 ";

/** The meanings of an option as displayGloss joins them. */
export function optionMeanings(text: string): string[] {
  return text.split(SEPARATOR);
}

/** Meanings on one line. The dot holds on to the meaning before it, so a line never begins with a dot. */
export function optionLine(meanings: readonly string[]): string {
  return meanings.join("\u00a0\u00b7 ");
}

export interface OptionFit {
  /** The size of all the options, in px. */
  size: number;
  /** How many meanings of each option are drawn, from the first. */
  kept: number[];
}

export function fitOptions({
  options,
  max,
  min = OPTION_FIT_MIN,
  fits,
}: {
  /** The meanings of each option. A word that must never be cut is one meaning. */
  options: readonly (readonly string[])[];
  /** The style sheet's size, in px. Under `min` (a small root size), `min` is taken. */
  max: number;
  min?: number;
  /** Whether the first `count` meanings of an option fit on one line at `size`. */
  fits: (option: number, count: number, size: number) => boolean;
}): OptionFit {
  const whole = options.map((meanings) => meanings.length);
  let size = Math.max(max, min);
  for (;;) {
    if (options.every((_, option) => fits(option, whole[option], size))) return { size, kept: whole };
    const next = Math.ceil(size) - 1;
    if (next < min) break;
    size = next;
  }
  const kept = options.map((_, option) => {
    let count = whole[option];
    while (count > 1 && !fits(option, count, size)) count -= 1;
    return count;
  });
  const reads = (option: number) => optionLine(options[option].slice(0, kept[option])).toLowerCase();
  // An option shown whole again can read as another one that is cut, so look until nothing changes.
  for (let changed = true; changed; ) {
    changed = false;
    const texts = options.map((_, option) => reads(option));
    texts.forEach((text, option) => {
      if (kept[option] < whole[option] && texts.some((other, index) => index !== option && other === text)) {
        kept[option] = whole[option];
        changed = true;
      }
    });
  }
  return { size, kept };
}
