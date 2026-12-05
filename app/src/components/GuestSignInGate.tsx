"use client";

import Link from "next/link";
import styles from "@/components/ForestSettings.module.css";
import lk from "@/components/LakelandSettings.module.css";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import { GUEST_SIGN_IN_GATE_COPY } from "./guestSignInGateCopy";

/** G1: shown instead of a screen the guest may not use (another language,
 *  word search). Sign-in is the way on; Back returns to the screen before. */
export function GuestSignInGate({ nextBuild, onBack, message }: { nextBuild: boolean; onBack: () => void; message?: string }) {
  return (
    <main
      className={nextBuild ? `${lk.page} ${lk.surface}` : [styles.page, styles.languagePage].join(" ")}
      data-guest-language-gate
    >
      <div className={nextBuild ? lk.column : undefined}>
        <button type="button" aria-label="Back" onClick={onBack} className={nextBuild ? lk.back : styles.backLink}>
          {nextBuild ? <BackChevron /> : "←"}
        </button>
        <p role="status">{message ?? GUEST_SIGN_IN_GATE_COPY.language}</p>
        <Link href="/login">{GUEST_SIGN_IN_GATE_COPY.signIn}</Link>
      </div>
    </main>
  );
}
