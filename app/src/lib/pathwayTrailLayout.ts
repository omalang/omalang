/**
 * Geometry for scrolling the pathway trail in either direction.
 *
 * Every lesson has a fixed-height row, so any lesson's position is arithmetic
 * and only the rows near the viewport are rendered, however long the pathway
 * is. The trail runs uphill: the first lesson is
 * the bottom row and the path climbs from there. The lesson list runs top
 * down in reading order.
 */

export type TrailView = "trail" | "lessons";

export interface TrailGeometry {
  readonly view: TrailView;
  readonly count: number;
  /** Height of one lesson row. */
  readonly row: number;
  /** Space above the first rendered row (the trail's end sign). */
  readonly padTop: number;
  /** Space below the last rendered row (the trail's start sign). */
  readonly padBottom: number;
}

/**
 * Trail row height at the default 16 px root size; matches the forest scenery
 * (ten rows plus pads = one tile). Every size here is in rem in the CSS and is
 * multiplied by `scale` (root font size / 16) here, so larger text keeps room.
 */
export const TRAIL_ROW = 150;
export const TRAIL_PAD = 80;
/** One scenery tile covers ten lessons and the two pads, as a stage used to. */
export const SCENERY_TILE = TRAIL_PAD * 2 + TRAIL_ROW * 10;
/** Lesson list: a 96 px row and an 8 px gap. */
export const LIST_ROW = 104;
export const LIST_PAD = 20;
/** Rows rendered beyond each viewport edge. */
export const OVERSCAN = 3;
/** Where a lesson sits when the trail opens on it: 46% down the viewport. */
export const DEFAULT_ANCHOR_OFFSET = 0.46;

export function trailGeometry(view: TrailView, count: number, scale = 1): TrailGeometry {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return view === "trail"
    ? { view, count, row: TRAIL_ROW * k, padTop: TRAIL_PAD * k, padBottom: TRAIL_PAD * k }
    : { view, count, row: LIST_ROW * k, padTop: LIST_PAD * k, padBottom: LIST_PAD * k };
}

/** One scenery tile: ten rows and the two pads, at this geometry's scale. */
export function sceneryTileHeight(g: TrailGeometry): number {
  return g.padTop + g.padBottom + g.row * 10;
}

export function contentHeight(g: TrailGeometry): number {
  return g.padTop + g.count * g.row + g.padBottom;
}

/** Visual slot of a lesson, counted from the top. */
export function slotOf(g: TrailGeometry, index: number): number {
  return g.view === "trail" ? g.count - 1 - index : index;
}

export function indexAtSlot(g: TrailGeometry, slot: number): number {
  return g.view === "trail" ? g.count - 1 - slot : slot;
}

export function rowTop(g: TrailGeometry, index: number): number {
  return g.padTop + slotOf(g, index) * g.row;
}

export function maxScrollTop(g: TrailGeometry, viewport: number): number {
  return Math.max(0, contentHeight(g) - viewport);
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/**
 * Lessons whose rows meet the viewport, plus the overscan, as an inclusive
 * index range in ascending lesson order. Empty pathways give first > last.
 */
export function visibleRange(
  g: TrailGeometry,
  scrollTop: number,
  viewport: number,
  overscan = OVERSCAN
): { first: number; last: number } {
  if (g.count === 0) return { first: 0, last: -1 };
  const top = Math.floor((scrollTop - g.padTop) / g.row) - overscan;
  const bottom = Math.ceil((scrollTop + viewport - g.padTop) / g.row) + overscan;
  const slotA = clamp(top, 0, g.count - 1);
  const slotB = clamp(bottom, 0, g.count - 1);
  const a = indexAtSlot(g, slotA);
  const b = indexAtSlot(g, slotB);
  return { first: Math.min(a, b), last: Math.max(a, b) };
}

/** The scroll position that puts a lesson's row top at `offset` of the viewport. */
export function scrollTopForAnchor(
  g: TrailGeometry,
  index: number,
  offset: number,
  viewport: number
): number {
  return clamp(Math.round(rowTop(g, index) - offset * viewport), 0, maxScrollTop(g, viewport));
}

/**
 * The lesson nearest the middle of the viewport and where its row top sits,
 * as a fraction of the viewport. Restoring this anchor survives a different
 * screen height, which a raw scrollTop would not.
 */
export function anchorAt(
  g: TrailGeometry,
  scrollTop: number,
  viewport: number
): { index: number; offset: number } | null {
  if (g.count === 0) return null;
  const middle = scrollTop + viewport / 2;
  const slot = clamp(Math.floor((middle - g.padTop) / g.row), 0, g.count - 1);
  const index = indexAtSlot(g, slot);
  return { index, offset: (rowTop(g, index) - scrollTop) / Math.max(1, viewport) };
}

/** Trail markers alternate sides: odd lessons on the left third, even on the right. */
export function markerX(index: number, width: number): number {
  return width * ((index + 1) % 2 ? 0.32 : 0.68);
}

export function markerY(g: TrailGeometry, index: number): number {
  return rowTop(g, index) + g.row / 2;
}

/**
 * The route ribbon as one path per stretch between neighbouring lessons, for
 * the stretches meeting `first..last` plus one past each end, so the trail runs
 * off-screen without a gap. Each stretch is fixed to its two lessons, so its
 * dashes do not crawl as the rendered window moves. The final lesson gets a
 * lead-in from above and the first a tail to the start sign below.
 */
export function routeSegments(
  g: TrailGeometry,
  first: number,
  last: number,
  width: number
): { key: string; d: string }[] {
  if (g.count === 0 || last < first) return [];
  const point = (index: number) => ({ x: markerX(index, width), y: markerY(g, index) });
  const curve = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    "M " + a.x + " " + a.y + " C " + a.x + " " + (a.y + 75) + ", " + b.x + " " + (b.y - 75) + ", " + b.x + " " + b.y;
  const top = Math.min(g.count - 1, last + 1);
  const bottom = Math.max(0, first - 1);
  const segments: { key: string; d: string }[] = [];
  if (top === g.count - 1) {
    const end = point(top);
    segments.push({ key: "lead", d: curve({ x: end.x, y: end.y - 65 }, end) });
  }
  for (let index = top; index > bottom; index -= 1) {
    segments.push({ key: String(index), d: curve(point(index), point(index - 1)) });
  }
  if (bottom === 0) {
    const start = point(0);
    const end = contentHeight(g);
    segments.push({ key: "tail", d: "M " + start.x + " " + start.y + " C " + start.x + " " + (start.y + 75) + ", " + width / 2 + " " + (end - 35) + ", " + width / 2 + " " + (end - 25) });
  }
  return segments;
}

/**
 * Scenery tiles meeting the viewport, counted from the bottom of the trail so
 * tile 0 always sits behind the first lessons.
 */
export function sceneryTiles(
  g: TrailGeometry,
  scrollTop: number,
  viewport: number
): { tile: number; top: number }[] {
  const height = contentHeight(g);
  const size = sceneryTileHeight(g);
  const tiles: { tile: number; top: number }[] = [];
  const count = Math.ceil(height / size);
  for (let tile = 0; tile < count; tile += 1) {
    const top = height - (tile + 1) * size;
    if (top + size < scrollTop - size / 4) continue;
    if (top > scrollTop + viewport + size / 4) continue;
    tiles.push({ tile, top });
  }
  return tiles;
}
