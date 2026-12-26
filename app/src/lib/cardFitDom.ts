/**
 * The browser half of the card-fit rule (lib/cardFit.ts holds the rule): draw a face at trial
 * sizes, read what was drawn (its lines, whether a word is wider than the column), set the size
 * the rule picks and check it once more as drawn, and keep it fitted when something that changes
 * its width happens.
 *
 * The browser objects are passed in (as lib/heroWordWatch.ts did before it was
 * removed), so both halves are tested without a DOM.
 */
import { APPEARANCE_CHANGE_EVENT } from "./appearance/runtime";
import { CARD_FIT_MAX_LINES, CARD_FIT_MIN, cardFit, type CardFitDrawn, type CardFitResult } from "./cardFit";

/** A drawn rectangle (the parts a box has are the parts the browser gave). */
export interface CardFitRect {
  width: number;
  top: number;
  left?: number;
  right?: number;
  bottom?: number;
}

/**
 * One word (or one unit: a word with its article) as drawn: its width, and the top of its line. A word of a plain-text face
 * that the browser drew on several lines is one box for each line fragment, all with the same `token`.
 */
export interface CardFitBox extends CardFitRect {
  token?: number;
  /** The word has an explicit hyphen: the browser may break it there (and only there) under normal wrapping. */
  hyphen?: boolean;
}

/** The part of the document the word walk uses (a text face has no unit markup). */
export interface CardFitDocument {
  createTreeWalker(root: Node, whatToShow: number): { nextNode(): Node | null };
  createRange(): {
    setStart(node: Node, offset: number): void;
    setEnd(node: Node, offset: number): void;
    getBoundingClientRect(): CardFitRect;
    /** One rectangle for each line the range is drawn on. */
    getClientRects?(): ArrayLike<CardFitRect>;
  };
}

/** The part of an element the fit reads and writes. */
export interface CardFitNode {
  style: { fontSize: string; lineHeight: string };
  dataset: { fit?: string; fitting?: string };
  querySelectorAll(selector: string): ArrayLike<{
    getBoundingClientRect(): { width: number; top?: number; left?: number; right?: number; bottom?: number };
    getClientRects?(): ArrayLike<{ width: number; top?: number; left?: number; right?: number; bottom?: number }>;
    lastElementChild?: unknown;
  }>;
  /** Present on a real element: a face with no unit markup is measured word by word. */
  ownerDocument?: CardFitDocument | null;
  /** Present on a real element: the face's own allocation, and what sits beside it (the register chip). */
  getBoundingClientRect?(): CardFitRect;
  parentElement?: { children: ArrayLike<{ getBoundingClientRect(): CardFitRect }> } | null;
}

export interface CardFitMetrics {
  /** The size the stylesheet sets, in px: the maximum. */
  fontSize: number;
  /** The word box's minimum height, in px: the line box a one-line word keeps when it shrinks. */
  minHeight: number;
}

/** Each unit is a word (with its article) that is never broken. */
export const CARD_FIT_UNIT = "[data-hero-unit]";

/** A word may pass the edge of its room, or of what sits beside it, by this much (subpixel rounding). Its width against the column has none. */
const TOLERANCE = 0.5;

const SHOW_TEXT = 4; // NodeFilter.SHOW_TEXT

const HYPHEN = /[-\u2010]/;

function pack(rect: CardFitRect, token?: number, hyphen?: boolean): CardFitBox {
  const box: CardFitBox = { width: rect.width, top: rect.top ?? 0 };
  if (rect.left !== undefined) box.left = rect.left;
  if (rect.right !== undefined) box.right = rect.right;
  if (rect.bottom !== undefined) box.bottom = rect.bottom;
  if (token !== undefined) box.token = token;
  if (hyphen) box.hyphen = true;
  return box;
}

/**
 * Each word of a face that is plain text (the English cue, the meaning, the
 * example), as drawn: one box per run of non-space characters, or one for each
 * line fragment when the browser drew a run on several lines (the range's own
 * client rectangles, so a hyphenated compound wrapped at its hyphens is
 * several boxes, never one). Works across inline elements (a bold word in an
 * example), and keeps the markup as it is.
 */
export function wordBoxes(root: Node, doc: CardFitDocument): CardFitBox[] {
  const walker = doc.createTreeWalker(root, SHOW_TEXT);
  const range = doc.createRange();
  const boxes: CardFitBox[] = [];
  let token = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const match of (node.nodeValue ?? "").matchAll(/\S+/g)) {
      range.setStart(node, match.index ?? 0);
      range.setEnd(node, (match.index ?? 0) + match[0].length);
      const fragments = range.getClientRects ? Array.from(range.getClientRects()).filter((rect) => rect.width > 0) : [];
      const hyphen = HYPHEN.test(match[0]);
      for (const rect of fragments.length > 0 ? fragments : [range.getBoundingClientRect()]) boxes.push(pack(rect, token, hyphen));
      token += 1;
    }
  }
  return boxes;
}

/** The units of a face: the marked units when it has them (the hero word), else its words. */
export function faceBoxes(word: CardFitNode): CardFitBox[] {
  // A marked unit is one box for each line it is drawn on (a unit broken inside itself, the last resort, is several).
  const marked = Array.from(word.querySelectorAll(CARD_FIT_UNIT)).flatMap((unit) => {
    const fragments = unit.getClientRects ? Array.from(unit.getClientRects()).filter((rect) => rect.width > 0) : [];
    return (fragments.length > 0 ? fragments : [unit.getBoundingClientRect()]).map((rect) => pack(rect as CardFitRect));
  });
  // A unit broken inside itself (the last resort, 'data-fit="break"') is counted by the text fragments of its word (its last
  // element: the article before it sits on the first line, a little off its top), as a plain-text face is.
  if (marked.length > 0 && word.dataset.fit === "break" && word.ownerDocument) {
    const doc = word.ownerDocument;
    return Array.from(word.querySelectorAll(CARD_FIT_UNIT)).flatMap((unit) => wordBoxes((unit.lastElementChild ?? unit) as unknown as Node, doc));
  }
  if (marked.length > 0 || !word.ownerDocument) return marked;
  return wordBoxes(word as unknown as Node, word.ownerDocument);
}

/** The lines the boxes sit on: a box starts a new line when its top is more than half a font size below the line's. */
export function countLines(boxes: readonly CardFitBox[], size: number): number {
  let lines = 0;
  let lineTop = 0;
  for (const box of boxes) {
    if (lines === 0 || box.top > lineTop + size / 2) {
      lines += 1;
      lineTop = box.top;
    }
  }
  return lines;
}

/**
 * A word without a hyphen drawn on more than one line (its fragments' tops differ by more than half a font size): it was broken
 * inside itself, which only the marked last resort allows. A hyphenated compound may be drawn on several lines at its hyphens
 * (the browser breaks it nowhere else); its fragments are lines, and the two-line limit counts them.
 */
function splitWord(boxes: readonly CardFitBox[], size: number): boolean {
  const tops = new Map<number, [number, number]>();
  for (const box of boxes) {
    if (box.token === undefined || box.hyphen) continue;
    const seen = tops.get(box.token);
    tops.set(box.token, seen ? [Math.min(seen[0], box.top), Math.max(seen[1], box.top)] : [box.top, box.top]);
  }
  return [...tops.values()].some(([low, high]) => high - low > size / 2);
}

/**
 * A word of a plain-text face drawn outside the space the face has: past its own allocation, or over what sits beside it
 * (a flex row's register chip). The room is read from the drawn rectangles each time, not from the row's width.
 */
function outsideItsRoom(word: CardFitNode, boxes: readonly CardFitBox[]): boolean {
  const own = word.getBoundingClientRect?.();
  if (own?.right !== undefined && boxes.some((box) => box.right !== undefined && box.right > own.right! + TOLERANCE)) return true;
  for (const sibling of Array.from(word.parentElement?.children ?? [])) {
    if ((sibling as unknown) === word) continue;
    const other = sibling.getBoundingClientRect();
    if (!(other.width > 0) || other.left === undefined || other.right === undefined || other.bottom === undefined) continue;
    const clash = boxes.some(
      (box) =>
        box.left !== undefined && box.right !== undefined && box.bottom !== undefined &&
        box.left < other.right! - TOLERANCE && box.right > other.left! + TOLERANCE &&
        box.top < other.bottom! - TOLERANCE && box.bottom > other.top + TOLERANCE,
    );
    if (clash) return true;
  }
  return false;
}

/**
 * What is drawn now: the lines, and whether the face is not drawn as it must be: a unit wider than the column, a word of a
 * plain-text face broken across lines (before the marked last resort), or a word outside its own room.
 */
function drawnNow(word: CardFitNode, available: number, size: number): CardFitDrawn {
  const boxes = faceBoxes(word);
  const words = boxes.some((box) => box.token !== undefined);
  const wide =
    Math.max(0, ...boxes.map((box) => box.width)) > available || // no tolerance: at 0.2 px too wide the browser breaks the word
    (words && (splitWord(boxes, size) || outsideItsRoom(word, boxes)));
  return { lines: countLines(boxes, size), wide };
}

/**
 * Fits one face (a word, a cue, a meaning, an example) to `available` px. Clears what an earlier fit set
 * first, so the first trial is the stylesheet's own size (the maximum). Every trial size is drawn and
 * read back; the size the rule picks is set and read back once more, and its drawn line count decides
 * the line box (a one-line face that shrank keeps the stylesheet's line box) and the marks. Returns
 * the result, or null when there is no column to fit (hidden, or not laid out yet).
 */
export function fitCardWord(
  word: CardFitNode,
  available: number,
  metrics: () => CardFitMetrics,
): CardFitResult | null {
  word.dataset.fitting = "";
  try {
    word.style.fontSize = "";
    word.style.lineHeight = "";
    delete word.dataset.fit;
    if (!(available > 0)) return null;
    const { fontSize: max, minHeight } = metrics();
    const set = (size: number) => {
      word.style.fontSize = size === max ? "" : `${size}px`;
    };
    const floor = Math.min(CARD_FIT_MIN, max);
    let result = cardFit({
      max,
      draw: (size) => {
        set(size);
        return drawnNow(word, available, size);
      },
    });
    // The size is set, and what is drawn is read again: it must fit (no unit too wide, no more lines than the rule
    // allows), else one px smaller, down to the minimum. A last resort breaks inside a word, so mark it first.
    let size = result.size;
    let lastResort = result.lastResort;
    for (;;) {
      set(size);
      if (lastResort) word.dataset.fit = "break";
      const drawn = drawnNow(word, available, size);
      result = { size, lines: drawn.lines, lastResort };
      if (lastResort || (!drawn.wide && drawn.lines <= CARD_FIT_MAX_LINES)) break;
      if (size <= floor) {
        if (!drawn.wide) break; // too many lines at the minimum: the minimum, wrapped
        lastResort = true; // a word still wider than the column at the minimum may break inside itself
        continue;
      }
      size = Math.max(floor, size === max ? (Number.isInteger(max) ? max - 1 : Math.floor(max)) : size - 1);
    }
    if (result.size < max) {
      word.dataset.fit ??= "shrunk";
      // A one-line face that shrank keeps the line box it has at full size, so it stays centred in the same space.
      word.style.lineHeight = result.lines === 1 && !result.lastResort && minHeight > 0 ? `${minHeight}px` : "";
    }
    return result;
  } finally {
    delete word.dataset.fitting;
  }
}

interface SizeObserver {
  observe(target: Element): void;
  disconnect(): void;
}

export interface CardFitWatchEnv {
  ResizeObserver?: new (callback: () => void) => SizeObserver;
  fonts?: {
    ready: Promise<unknown>;
    addEventListener?: (type: "loadingdone", listener: () => void) => void;
    removeEventListener?: (type: "loadingdone", listener: () => void) => void;
  };
  /** Calls back when an attribute of the page's root element that sets a face size changes (the on-screen keyboard); returns the stop. */
  rootAttributes?: (callback: () => void) => () => void;
  /** The window: where the appearance runtime announces a change. */
  events?: {
    addEventListener: (type: string, listener: () => void) => void;
    removeEventListener: (type: string, listener: () => void) => void;
  };
}

export function browserCardFitEnv(): CardFitWatchEnv {
  return {
    ResizeObserver: typeof ResizeObserver === "undefined" ? undefined : ResizeObserver,
    fonts: typeof document === "undefined" ? undefined : document.fonts,
    events: typeof window === "undefined" ? undefined : window,
    rootAttributes:
      typeof MutationObserver === "undefined" || typeof document === "undefined"
        ? undefined
        : (callback) => {
            const observer = new MutationObserver(callback);
            observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-lk-keyboard"] });
            return () => observer.disconnect();
          },
  };
}

/**
 * Fits again when the column changes width (`resize`, which the caller may
 * skip when the width is the same), when a web font finishes loading, and when
 * the applied font or appearance changes (`change`: a face that is already
 * loaded gives no `loadingdone`, and the column keeps its width). Returns the
 * stop function. The first fit is the caller's.
 */
export function watchCardFit(
  slot: Element,
  on: { resize: () => void; change: () => void },
  env: CardFitWatchEnv = browserCardFitEnv(),
): () => void {
  const observer = env.ResizeObserver ? new env.ResizeObserver(on.resize) : null;
  observer?.observe(slot);
  void env.fonts?.ready.then(on.change);
  env.fonts?.addEventListener?.("loadingdone", on.change);
  env.events?.addEventListener(APPEARANCE_CHANGE_EVENT, on.change);
  const stopRoot = env.rootAttributes?.(on.change);
  return () => {
    stopRoot?.();
    observer?.disconnect();
    env.fonts?.removeEventListener?.("loadingdone", on.change);
    env.events?.removeEventListener(APPEARANCE_CHANGE_EVENT, on.change);
  };
}
