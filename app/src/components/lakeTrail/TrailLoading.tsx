import Link from "next/link";
import type { ReactNode } from "react";
import { COURSE_MAP_NAME, COURSE_MAP_PURPOSE } from "@/lib/courseMapNames";
import styles from "./lakeTrail.module.css";

/**
 * The new screens before the lake state is known: their frame, nothing
 * invented. Kept apart from the screens, which load on demand, so a build
 * without the flag carries none of their art.
 */
export function LakeTrailLoading() {
  return (
    <main className={styles.screen} aria-busy="true">
      <div className={styles.column}>
        <header className={styles.header}>
          <h1 className={styles.title}>{COURSE_MAP_NAME}</h1>
          <p className={styles.purpose} data-course-map-purpose>{COURSE_MAP_PURPOSE}</p>
          <p className={styles.subtitle} />
        </header>
        <div className={`${styles.trailArea} ${styles.placeholder}`} />
      </div>
    </main>
  );
}

/** Back to the trail: the Pathways tab. */
export function BackToTrail() {
  return (
    <Link href="/pathways" className={`${styles.textButton} ${styles.back}`}>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M14.5 6l-6 6 6 6" />
      </svg>
      {COURSE_MAP_NAME}
    </Link>
  );
}

/** The pathway's page with a card in place of the pathway. */
export function PathwayNotice({ children }: { children: ReactNode }) {
  return (
    <main className={`${styles.screen} ${styles.page}`}>
      <div className={styles.column}>
        <BackToTrail />
        <div className="-mt-2 flex flex-col gap-5 px-6">{children}</div>
      </div>
    </main>
  );
}

export function PathwayLoading() {
  return (
    <main className={`${styles.screen} ${styles.page}`} aria-busy="true">
      <div className={styles.column}>
        <BackToTrail />
      </div>
    </main>
  );
}
