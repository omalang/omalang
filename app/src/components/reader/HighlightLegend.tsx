"use client";

import { BARE_KEY_TEXT, MARK_STYLE, MARK_TEXT } from "./levelStyle";
import styles from "./LakelandReader.module.css";

/**
 * What the colours on the page mean, shown only while they are on.
 *
 * A legend for highlights that are switched off is an explanation of nothing,
 * and a page of coloured words with no key is a page of decoration. So the
 * toggle and this are the same decision seen twice, and both read the one saved
 * setting.
 *
 * The silent marks are worth naming too: Known and Already knew carry no
 * highlight at all, which is the fluency reward, and share one empty sample. A
 * word with no taught headword is underlined rather than filled, because it
 * cannot be marked and a fill would invite an action that does not exist.
 *
 * `lakeland`: the next build's reading page sets the same key in its own
 * type and role tokens; the swatches are the reader's colours either way.
 */

const SWATCHES = ["new", "learning"] as const;

export function HighlightLegend({ id, lakeland = false }: { id?: string; lakeland?: boolean }) {
  const item = lakeland ? styles.legendItem : "inline-flex items-center gap-1.5";
  return (
    <p id={id} data-reader-legend="" className={lakeland ? styles.legend :
      "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] font-extrabold text-(--color-text-dim)"}>
      {SWATCHES.map(mark => (
        <span key={mark} className={item}>
          <span className={MARK_STYLE[mark]} data-legend-level={mark}>{MARK_TEXT[mark]}</span>
        </span>
      ))}
      <span className={item}>
        <span aria-hidden className={lakeland ? `${styles.swatch} ${styles.swatchKnown}` :
          "inline-block h-2.5 w-2.5 rounded-[3px] border border-(--color-border-hairline)"} />
        {BARE_KEY_TEXT}
      </span>
      <span className={item}><span className={MARK_STYLE.untaught} data-legend-level="untaught">{MARK_TEXT.untaught}</span></span>
    </p>
  );
}
