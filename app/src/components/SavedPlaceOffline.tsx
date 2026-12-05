"use client";

import { useEffect, useRef } from "react";
import styles from "@/components/ForestStudy.module.css";
import { SessionExitControl } from "@/components/SessionExitControl";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";

export function SavedPlaceOffline({ target }: { target: SessionReturnTarget }) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <main className={`${styles.page} mx-auto flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-8 text-center`} data-settled="session-saved-place">
      <h1 ref={headingRef} tabIndex={-1} className="text-xl font-bold text-(--color-text)">
        Your place is saved. Reconnect to continue this lesson.
      </h1>
      <SessionExitControl target={target} statusText="Saved in this browser." />
    </main>
  );
}
