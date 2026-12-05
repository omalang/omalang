/**
 * r3 A200: how far to scroll so a revealed choice sits fully above
 * the sticky actions group that covers the lower part of the screen at large
 * text. Pure; the caller measures (viewport coordinates) and scrolls.
 *
 * - Already visible (bottom + margin <= coverTop): 0, so no scroll at all.
 * - Otherwise the delta that brings bottom + margin to coverTop, capped so the
 *  choice's top stays at least `margin` below `minTop` (the sticky header's
 *  bottom, or 0). A choice taller than the space gets its top aligned to
 *  minTop + margin.
 * - Never negative; any non-finite input gives 0.
 */
export function revealScrollDelta(input: {
  choiceTop: number;
  choiceBottom: number;
  coverTop: number;
  minTop: number;
  margin?: number;
}): number {
  const { choiceTop, choiceBottom, coverTop, minTop } = input;
  const rawMargin = input.margin ?? 8;
  const margin = Number.isFinite(rawMargin) ? Math.max(0, rawMargin) : 8;
  if (![choiceTop, choiceBottom, coverTop, minTop].every(Number.isFinite)) return 0;
  const need = choiceBottom + margin - coverTop;
  if (need <= 0) return 0;
  const room = choiceTop - (minTop + margin);
  if (room <= 0) return 0;
  const delta = Math.min(need, room);
  return delta > 0 ? delta : 0;
}
