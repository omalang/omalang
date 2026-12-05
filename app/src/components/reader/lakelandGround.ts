/**
 * The grounds the Reader's screens take in the Lakeland look (next build),
 * published to the header with usePageGround so the two meet with no seam
 * (lib/shellRoutes lakelandGround, app/lakeland.css). They are the role
 * tokens themselves, so they follow the app theme; usePageGround writes
 * nothing with the flag off.
 *
 * - canvas: the Reader's hub, the shelf of texts (a threshold, like Home and
 *   the trail);
 * - surface: every page inside it, where a text is chosen, imported or read
 *   (the reading page takes the reader's own page colour once the section is
 *   there).
 */
export const LAKELAND_CANVAS_GROUND = "var(--lk-canvas)";
// G1: one canvas everywhere; the name stays so callers need no change.
export const LAKELAND_SURFACE_GROUND = "var(--lk-canvas)";
