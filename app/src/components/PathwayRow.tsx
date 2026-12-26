import type { ReactNode } from "react";
import { LockIcon } from "@/components/icons/Icons";
import { emblemKindForUnlock } from "@/components/lakeland/emblemKinds";
import { UnlockEmblem } from "@/components/lakeland/UnlockEmblem";
import { FOUNDATIONS_PATHWAY } from "@/lib/courseGating";
import styles from "./PathwayRow.module.css";

export interface PathwayRowProps {
  readonly id: string;
  readonly label: ReactNode;
  /** The second line: how far the learner is, or when the pathway opens. */
  readonly meta?: ReactNode;
  readonly open: boolean;
  /** The Library's list of lessons under this row is unfolded: its arrow points down. */
  readonly expanded?: boolean;
  /** Open: a third line under the text, such as a meter. Closed: Open it now, at the end in place of the lock. */
  readonly children?: ReactNode;
}

/** The Trail tab's own mark, for Foundations, which no checkpoint opens. */
function TrailGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.glyph}>
      <path d="M5.5 20c4.2 0 5.2-2.3 5.8-4.7.6-2.5 2.1-3.9 5.2-4.3" />
      <circle cx="18.3" cy="7.4" r="2.6" />
      <circle cx="5.5" cy="20" r=".9" />
    </svg>
  );
}

/**
 * The one form of a pathway in a list, open or closed: its
 * drawing, its name over a second line, and an arrow, a lock or, for a
 * Self-directed learner, Open it now. The element
 * around it (a link, a button, a list item) decides what can be pressed.
 * Drawing, arrow and lock are silent. A pathway without a drawing of its own
 * keeps the place for one, empty.
 */
export function PathwayRow({ id, label, meta, open, expanded = false, children }: PathwayRowProps) {
  const kind = emblemKindForUnlock(`pathway:${id}`);
  const action = !open && !!children;
  return (
    <span className={action ? `${styles.row} ${styles.withAction}` : styles.row}>
      <span className={styles.art} aria-hidden="true">
        {kind ? <UnlockEmblem kind={kind} silhouette={!open} size={26} className={styles.emblem} />
          : id === FOUNDATIONS_PATHWAY ? <TrailGlyph /> : null}
      </span>
      <span className={styles.name}>{label}</span>
      {meta && <span className={styles.meta}>{meta}</span>}
      {action ? <span className={styles.action}>{children}</span> : (
        <span className={styles.end} aria-hidden="true" data-pathway-end={open ? "arrow" : "lock"}>
          {open ? (
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={expanded ? `${styles.arrow} ${styles.expanded}` : styles.arrow}>
              <path d="M9.5 6l6 6-6 6" />
            </svg>
          ) : <LockIcon size={16} />}
        </span>
      )}
      {open && children && <span className={styles.extra}>{children}</span>}
    </span>
  );
}
