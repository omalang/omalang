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
 * not vocabulary and has no panel to open.
 */

import {
  TOKEN_COLUMNS,
  tokensByBlock,
  type SectionPayload,
} from "@/lib/reader/section";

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
 * Lexical token indices in reading order.
 *
 * Reads the lexical column directly instead of materialising a token object per
 * index: this runs over every token in the section, and the whole point of the
 * column layout is that a pass like this stays a numeric loop.
 */
export function lexicalOrder(
  section: SectionPayload,
  grouped: number[][] = tokensByBlock(section)
): number[] {
  const order: number[] = [];
  for (const indices of grouped) {
    for (const index of indices) {
      if (section.tokens[index * section.stride + TOKEN_COLUMNS.lexical] === 1) order.push(index);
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
