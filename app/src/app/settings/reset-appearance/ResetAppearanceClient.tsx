"use client";

import Link from "next/link";
import { useState } from "react";
import styles from "@/components/appearance/AppearanceControls.module.css";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";
import { APPEARANCE_COPY as COPY } from "@/lib/appearance/copy";
import { APPEARANCE_POLICY } from "@/lib/appearance/policy";
import { resetAppearance } from "@/lib/appearance/runtime";

/** What the reset clears: "advanced mode goes off" only where the product has that switch. */
const RESETS: readonly string[] = [
  ...COPY.reset.resets,
  APPEARANCE_POLICY.advanced === "switch" ? COPY.reset.switchesWithAdvanced : COPY.reset.switches,
];

/**
 * The reset page. The script that runs before paint and the app both resolve
 * this address without the stored mode, appearance and fonts (resolve.ts,
 * safePage), so nothing stored can make it unreadable. The action clears the
 * appearance choices and nothing else: the course and all progress stay.
 */
export default function ResetAppearanceClient() {
  const [done, setDone] = useState(false);

  return (
    <main className={`${lk.page} ${lk.surface}`} data-lk-screen="settings">
      <div className={lk.column}>
        <Link href="/settings" aria-label={COPY.reset.back} className={lk.back}>
          <BackChevron />
        </Link>
        <h1 className={lk.title}>{COPY.reset.title}</h1>
        <p className={lk.lead}>{COPY.reset.intro}</p>

        <section className={lk.section} aria-labelledby="reset-clears">
          <h2 id="reset-clears" className={lk.sectionTitle}>
            {COPY.reset.resetsTitle}
          </h2>
          <ul className={styles.plainList}>
            {RESETS.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>

        <section className={lk.section} aria-labelledby="reset-keeps">
          <h2 id="reset-keeps" className={lk.sectionTitle}>
            {COPY.reset.staysTitle}
          </h2>
          <ul className={styles.plainList}>
            {COPY.reset.stays.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>

        <div className={styles.resetActions}>
          <button
            type="button"
            className={styles.action}
            onClick={() => {
              resetAppearance();
              setDone(true);
            }}
          >
            {COPY.reset.action}
          </button>
          <Link href="/settings" className={lk.secondary}>
            {done ? COPY.reset.back : COPY.reset.cancel}
          </Link>
        </div>
        <p className={styles.resetStatus} role="status">
          {done ? COPY.reset.done : ""}
        </p>
      </div>
    </main>
  );
}
