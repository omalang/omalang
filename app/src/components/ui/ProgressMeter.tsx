/**
 * A progress meter: decoration beside words that already say the same
 * ("5 of 21 learned"), so it is hidden from assistive technology.
 *
 * One component and one DOM for both look families (reskin spec r4 5.2,
 * form 1): Storybook joins the cells into a bar, Retro draws them as square
 * cells (app/appearance/look-*.css, [data-meter]). A cell stands for one item
 * up to MAX_CELLS; a longer total is drawn in TENTHS.
 */

const MAX_CELLS = 24;
const TENTHS = 10;

/** How many cells to draw, and how many of them are filled. */
export function meterCells(value: number, total: number): { cells: number; on: number } {
  if (!(total > 0) || !Number.isFinite(total)) return { cells: 0, on: 0 };
  const done = Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), total);
  if (total <= MAX_CELLS) return { cells: Math.round(total), on: Math.round(done) };
  const share = done / total;
  // Some progress always shows a cell; a full meter only when it is complete.
  const on = done === 0 ? 0 : done === total ? TENTHS : Math.min(TENTHS - 1, Math.max(1, Math.round(share * TENTHS)));
  return { cells: TENTHS, on };
}

export function ProgressMeter({ value, total, className }: { value: number; total: number; className?: string }) {
  const { cells, on } = meterCells(value, total);
  if (cells === 0) return null;
  return (
    <span aria-hidden="true" data-meter="" className={className}>
      {Array.from({ length: cells }, (_, index) => (
        <span key={index} data-on={index < on ? "" : undefined} />
      ))}
    </span>
  );
}
