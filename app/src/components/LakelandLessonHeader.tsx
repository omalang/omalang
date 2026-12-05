import styles from "./LakelandHeader.module.css";

/**
 * Pieces of the Lakeland lesson header: the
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

/** What the count counts, in the singular (a total of 1) and the plural. */
export interface MiniTrailUnit {
  readonly one: string;
  readonly other: string;
}

const WORDS: MiniTrailUnit = { one: "word", other: "words" };

/**
 * The lesson header's progress: the mini trail and "0/5 words". It counts the
 * words done (learned, already known or reported), like the bar it replaces,
 * and keeps that bar's progressbar semantics. The amber point is the screen's
 * one "you are here".
 *
 * The count names its unit (redraw/session): the step label above the word
 * counts that word's steps ("Step 5 of 5 · Type it") while this counts the
 * session's words, so "0/5" beside "Step 5 of 5" read as the same thing.
 * A lesson counts words (the default); Sentences counts its set's sentences.
 *
 * It fits the header at any zoom or text size. When the row between × and ⋯
 * can't hold all of it (150-200 % zoom, larger text, a small phone), the unit
 * word goes first, leaving "0/5": it is its own span after the number, and
 * the progressbar's valuetext keeps "0 of 5 words complete". Then the strip
 * gives way, drawn smaller, so the number and the amber point stay. At 100 %
 * on a phone nothing changes (LakelandHeader.module.css).
 */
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
  const unit = safeTotal === 1 ? units.one : units.other;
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
          aria-valuetext={`${safeCompleted} of ${safeTotal} ${unit} complete`}
        >
          <svg width={layout.width} height="18" viewBox={`0 0 ${layout.width} 18`} aria-hidden="true" focusable="false">
            <line className={styles.lineAhead} x1={layout.start} y1="9" x2={layout.end} y2="9" />
            {layout.point > layout.start && (
              <line className={styles.lineDone} x1={layout.start} y1="9" x2={layout.point} y2="9" />
            )}
            {layout.nodes
              ? layout.nodes.map((node) =>
                  node.state === "current" ? null : (
                    <circle
                      key={node.x}
                      className={node.state === "done" ? styles.nodeDone : styles.nodeAhead}
                      cx={node.x}
                      cy="9"
                      r="3"
                    />
                  ),
                )
              : (
                  <>
                    {layout.point > layout.start && <circle className={styles.nodeDone} cx={layout.start} cy="9" r="3" />}
                    <circle className={styles.nodeAhead} cx={layout.end} cy="9" r="3" />
                  </>
                )}
            <circle className={styles.halo} cx={layout.point} cy="9" r="8.5" />
            <circle className={styles.point} cx={layout.point} cy="9" r="4.3" />
          </svg>
        </div>
        <span aria-hidden="true" className={styles.count}>
          {safeCompleted}/{safeTotal}
        </span>
      </div>
      {/* The space and the word as two text nodes, as they were in the one
          count: each is placed on its own, so at 100 % every glyph lands where
          it did before, to the pixel. */}
      <span aria-hidden="true" className={styles.unit}>
        {" "}
        {unit}
      </span>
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
