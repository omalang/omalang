"use client";

import Link from "next/link";
import styles from "@/components/reader/ForestReaderSupport.module.css";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import { usePageGround } from "@/hooks/usePageGround";

/**
 * Flag-off state for the Reader surface. The Reader is an unfinished paid
 * feature; when `NEXT_PUBLIC_POLKU_READER` is not enabled the routes still
 * exist (so a stray link does not hard-crash) but present a plain "not
 * available" page rather than the library.
 */
export function ReaderUnavailable({ languages }: { languages?: string[] } = {}) {
  // The next build draws this page on the surface; the header takes it.
  usePageGround(LAKELAND_SURFACE_GROUND);
  return (
    <main className={`${styles.page} ${styles.unavailable}`}>
      <p className={styles.eyebrow}>Reader</p>
      <h1 className={styles.pageTitle}>
        Reader is not available
      </h1>
      <p className={styles.pageIntro}>
        {languages ? `Public texts are available in ${languages.join(" and ")}.` : "The Reader is turned off for now."}
      </p>
      {!languages && <Link
        href="/"
        className={`${styles.secondaryAction} ${styles.unavailableAction}`}
        data-look-action="second"
      >
        Back to home
      </Link>}
    </main>
  );
}
