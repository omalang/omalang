import styles from "./LakelandHeader.module.css";

/**
 * Pieces of the Lakeland lesson header (tokens-v4 §3, Phone Lesson v3): the
 * mini trail with the word count, and the × and ⋯ icons. SessionStageBar
 * and SessionExitControl draw them for the next build.
 */

export type MiniTrailNodeState = "done" | "current" | "ahead";

export interface MiniTrailLayout {
  /** SVG width; the height is 18. */
  readonly width: number;
  /** One node per word, or null for the continuous strip of a long session. */
  readonly nodes: readonly { readonly x: number; readonly state: MiniTrailNodeState }[] | null;
  /** Where the trail starts and ends. */
  readonly start: number;
  readonly end: number;
  /** Where the amber point stands: the done line runs from `start` to here. */
  readonly point: number;
}

/** Node centres from the design: 9, 23, 37, 51, 65 for five words. */
const START = 9;
const STEP = 14;
/** Up to ten words get a node each; the strip never grows past this length. */
const MAX_NODES = 10;
const MAX_LENGTH = 112;

export function miniTrailLayout(completed: number, total: number): MiniTrailLayout {
  const count = Math.max(1, Math.floor(Number.isFinite(total) ? total : 1));
  const done = Math.min(count, Math.max(0, Math.floor(Number.isFinite(completed) ? completed : 0)));
  if (count > MAX_NODES) {
    const end = START + MAX_LENGTH;
    return { width: end + START, nodes: null, start: START, end, point: START + (MAX_LENGTH * done) / count };
  }
  const step = count <= 5 ? STEP : Math.min(STEP, MAX_LENGTH / (count - 1));
  const x = (index: number) => START + index * step;
  // The learner stands on the next word's node; with every word done, on the last.
  const at = Math.min(done, count - 1);
  const nodes = Array.from({ length: count }, (_, index) => ({
    x: x(index),
    state: (index === at ? "current" : index < done ? "done" : "ahead") as MiniTrailNodeState,
  }));
  return { width: x(count - 1) + START, nodes, start: START, end: x(count - 1), point: x(at) };
}

/**
 * One point of the trail, its middle at `at`: a circle in Storybook, a square in the square looks
 * (app/appearance/look-retro.css sets rx to 0 in every mini trail).
 */
export function TrailPoint({ at, r, className }: { at: number; r: number; className: string }) {
  return <rect className={className} x={at - r} y={9 - r} width={2 * r} height={2 * r} rx={r} />;
}

/** What the count counts, in the singular (a total of 1) and the plural. */
export interface MiniTrailUnit {
  readonly label?: string;
  readonly one: string;
  readonly other: string;
}

const WORDS: MiniTrailUnit = { one: "word", other: "words" };

/** The visible position follows the amber point. The progressbar value counts completed words. */
export function LessonMiniTrail({
  completed,
  total,
  unit: units = WORDS,
}: {
  completed: number;
  total: number;
  unit?: MiniTrailUnit;
}) {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeCompleted = Math.min(safeTotal, Math.max(0, Math.floor(completed)));
  const layout = miniTrailLayout(safeCompleted, safeTotal);
  const label = units.label ?? units.one[0].toUpperCase() + units.one.slice(1);
  const position = safeTotal === 0 ? 0 : Math.min(safeCompleted + 1, safeTotal);
  return (
    <div className={styles.trail} data-lk-mini-trail={`${safeCompleted}/${safeTotal}`}>
      <div className={styles.lead}>
        <div
          className={styles.strip}
          role="progressbar"
          aria-label="Session progress"
          aria-valuemin={0}
          aria-valuenow={safeCompleted}
          aria-valuemax={safeTotal}
          aria-valuetext={`${label} ${position} of ${safeTotal}, ${safeCompleted} complete`}
        >
          <svg width={layout.width} height="18" viewBox={`0 0 ${layout.width} 18`} aria-hidden="true" focusable="false">
            <line className={styles.lineAhead} x1={layout.start} y1="9" x2={layout.end} y2="9" />
            {layout.point > layout.start && (
              <line className={styles.lineDone} x1={layout.start} y1="9" x2={layout.point} y2="9" />
            )}
            {layout.nodes
              ? layout.nodes.map((node) =>
                  node.state === "current" ? null : (
                    <TrailPoint key={node.x} className={node.state === "done" ? styles.nodeDone : styles.nodeAhead} at={node.x} r={3} />
                  ),
                )
              : (
                  <>
                    {layout.point > layout.start && <TrailPoint className={styles.nodeDone} at={layout.start} r={3} />}
                    <TrailPoint className={styles.nodeAhead} at={layout.end} r={3} />
                  </>
                )}
            <TrailPoint className={styles.halo} at={layout.point} r={8.5} />
            <TrailPoint className={styles.point} at={layout.point} r={4.3} />
          </svg>
        </div>
        <span aria-hidden="true" className={styles.count}>
          {label} {position}
        </span>
      </div>
      <span aria-hidden="true" className={styles.unit}>{" "}of {safeTotal}</span>
    </div>
  );
}

export function LakelandCloseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </svg>
  );
}

export function LakelandMoreIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor">
      <circle cx="5.5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="18.5" cy="12" r="1.7" />
    </svg>
  );
}
