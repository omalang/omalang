"use client";

import styles from "./LakelandReader.module.css";

/**
 * What the colours on the page mean, shown only while they are on.
 *
 * A legend for highlights that are switched off is an explanation of nothing,
 * and a page of coloured words with no key is a page of decoration. So the
 * toggle and this are the same decision seen twice, and both read the one saved
 * setting.
 *
 * The two silent rungs are the ones worth naming: KNOWN carries no highlight at
 * all — that is the fluency reward — and a word with no taught headword is
 * underlined rather than filled, because it cannot be marked and a fill would
 * invite an action that does not exist.
 *
 * `lakeland`: the next build's reading page sets the same key in its own
 * type and role tokens; the swatches are the reader's colours either way.
 */

const SWATCHES: { label: string; fill: string }[] = [
  { label: "New", fill: "var(--reader-new)" },
  { label: "Seen", fill: "var(--reader-seen)" },
  { label: "Learning", fill: "var(--reader-learning)" },
  { label: "Almost", fill: "var(--reader-almost)" },
];

export function HighlightLegend({ id, lakeland = false }: { id?: string; lakeland?: boolean }) {
  if (lakeland) {
    return (
      <p id={id} className={styles.legend}>
        {SWATCHES.map((swatch) => (
          <span key={swatch.label} className={styles.legendItem}>
            <span aria-hidden className={styles.swatch} style={{ background: swatch.fill }} />
            {swatch.label}
          </span>
        ))}
        <span className={styles.legendItem}>
          <span aria-hidden className={`${styles.swatch} ${styles.swatchKnown}`} />
          Known: no highlight
        </span>
        <span className={styles.legendItem}>
          <span aria-hidden className={`${styles.swatch} ${styles.swatchUntaught}`} />
          No taught headword
        </span>
      </p>
    );
  }
  return (
    <p
      id={id}
      className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] font-extrabold text-(--color-text-dim)"
    >
      {SWATCHES.map((swatch) => (
        <span key={swatch.label} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className="inline-block h-2.5 w-2.5 rounded-[3px]"
            style={{ background: swatch.fill }}
          />
          {swatch.label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-[3px] border border-(--color-border-hairline)" />
        Known: no highlight
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden
          className="inline-block h-2.5 w-2.5 border-b-2 border-dotted border-(--color-text-faint)"
        />
        No taught headword
      </span>
    </p>
  );
}
