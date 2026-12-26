/**
 * The passage's keyboard model, kept out of the component so it can be tested
 * without a DOM and reasoned about on its own.
 *
 * A chapter is tens of thousands of tokens, so a passage cannot be tens of
 * thousands of Tab stops: the passage takes ONE stop and the arrows move inside
 * it. That means two things have to be cheap. The lexical order is computed
 * once per section and reused, rather than re-read from the DOM on every arrow
 * press; and a move is a lookup in that order, not a scan.
 *
 * Reading order is block order, then token order within the block, which is
 * exactly the order the blocks render in. Punctuation is skipped because it is
 * not vocabulary and has no panel to open. A word the file marks as a proper
 * name is a stop even when it is not lexical: its panel says what it is.
 */

import {
  TOKEN_COLUMNS,
  tokensByBlock,
  type SectionPayload,
} from "@/lib/reader/section";
import { PROPER_NAME_TAG } from "@/lib/reader/wordPanel";

/** What a key press means inside the passage, or nothing at all. */
export type ReaderKeyCommand = "previous" | "next" | "first" | "last" | "activate";

/** The parts of a keyboard event this model needs. */
export interface ReaderKeyState {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

/**
 * A modified press is never ours. Ctrl+Right is a word jump, Alt+Left is
 * history, Shift+Right extends a selection, and a reader that swallows those to
 * move its own cursor has broken the browser to add a feature.
 */
export function readerKeyCommand(event: ReaderKeyState): ReaderKeyCommand | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  switch (event.key) {
    case "ArrowRight":
      return "next";
    case "ArrowLeft":
      return "previous";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "Enter":
    case " ":
    // Legacy engines report the space bar this way; harmless to accept.
    case "Spacebar":
      return "activate";
    default:
      return null;
  }
}

/**
 * The key that says the word: a plain `h`, once per press. Caps Lock is not a
 * modifier, so an unshifted "H" counts too.
 */
export function isHearWordKey(event: ReaderKeyState & { repeat?: boolean; isComposing?: boolean }): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return !event.repeat && !event.isComposing && event.key.toLowerCase() === "h";
}

/** Where a letter belongs to the control: typing, or a list that jumps to it. */
export const TEXT_FIELD_SELECTOR =
  "input:not([type='button'], [type='checkbox'], [type='radio'], [type='range'], [type='reset'], [type='submit']), " +
  "textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";

/**
 * Token indices the reader can open, in reading order: the lexical ones and the
 * marked proper names.
 *
 * Reads the lexical column directly instead of materialising a token object per
 * index: this runs over every token in the section, and the whole point of the
 * column layout is that a pass like this stays a numeric loop.
 */
export function lexicalOrder(
  section: SectionPayload,
  grouped: number[][] = tokensByBlock(section)
): number[] {
  const names = new Set<number>();
  section.morphs.forEach((morph, index) => { if (morph.p === PROPER_NAME_TAG) names.add(index); });
  const order: number[] = [];
  for (const indices of grouped) {
    for (const index of indices) {
      const base = index * section.stride;
      if (section.tokens[base + TOKEN_COLUMNS.lexical] === 1 ||
          names.has(section.tokens[base + TOKEN_COLUMNS.morph])) order.push(index);
    }
  }
  return order;
}

/** Token index to its place in the lexical order, for O(1) movement. */
export function lexicalPositions(order: number[]): Map<number, number> {
  const positions = new Map<number, number>();
  for (let position = 0; position < order.length; position += 1) positions.set(order[position], position);
  return positions;
}

/**
 * Where a movement command lands, clamped at both ends.
 *
 * Clamping rather than wrapping: a passage has a first and a last word, and
 * silently jumping from the end of a chapter back to its title is a worse
 * surprise than simply not moving.
 */
export function moveTarget(
  order: number[],
  positions: Map<number, number>,
  current: number,
  command: Exclude<ReaderKeyCommand, "activate">
): number | null {
  if (order.length === 0) return null;
  if (command === "first") return order[0];
  if (command === "last") return order[order.length - 1];
  const position = positions.get(current);
  if (position === undefined) return null;
  const next = command === "next" ? position + 1 : position - 1;
  if (next < 0 || next >= order.length) return current;
  return order[next];
}

/**
 * The single token that carries the passage's Tab stop.
 *
 * The learner's own last position when there is one, the first word otherwise,
 * and nothing at all in a passage with no words. A remembered index from a
 * previous section is discarded rather than trusted.
 */
export function entryToken(
  order: number[],
  positions: Map<number, number>,
  remembered: number | null
): number | null {
  if (remembered !== null && positions.has(remembered)) return remembered;
  return order.length > 0 ? order[0] : null;
}

/** The visible instruction, and the description of the passage's Tab stop. */
export const READER_KEYBOARD_INSTRUCTION =
  "Use Left and Right to move between words. Press Enter or Space for details. Home and End move to the first and last word.";

export interface Box { top: number; bottom: number; left: number; right: number }

/**
 * How far the page must move so that `word` lies fully between `top` and
 * `bottom`: 0 when it does already, else just that far, in whole pixels. A word
 * taller than the room shows its beginning.
 */
export function sightDelta(word: Pick<Box, "top" | "bottom">, top: number, bottom: number): number {
  if (word.top < top) return Math.floor(word.top - top);
  if (word.bottom > bottom) return Math.min(Math.ceil(word.bottom - bottom), Math.max(0, Math.floor(word.top - top)));
  return 0;
}

/** The free part of the screen beside `panel` for a word there: all of it when they stand side by side, else the larger part above or below. */
export function freeBand(word: Pick<Box, "left" | "right">, panel: Box | null, top: number, bottom: number): [top: number, bottom: number] {
  if (!panel || word.right <= panel.left || word.left >= panel.right) return [top, bottom];
  return panel.top - top >= bottom - panel.bottom ? [top, panel.top] : [panel.bottom, bottom];
}
