"use client";

import { useSyncExternalStore } from "react";
import styles from "./VisualPrimitives.module.css";

export type FeedbackOutcome = "correct" | "wrong";

export type FeedbackMarkProps = {
  outcome: FeedbackOutcome;
  size?: 20 | 24;
  className?: string;
  pop?: boolean;
  restored?: boolean;
};

function reducedMotionSnapshot(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function subscribeToReducedMotion(listener: () => void): () => void {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => undefined;
  }

  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

function serverMotionSnapshot(): boolean {
  return false;
}

/** CSS also suppresses motion before hydration. */
export function useFeedbackReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeToReducedMotion,
    reducedMotionSnapshot,
    serverMotionSnapshot,
  );
}

export function FeedbackMark({
  outcome,
  size = 24,
  className,
  pop = false,
  restored = false,
}: FeedbackMarkProps) {
  const reduced = useFeedbackReducedMotion();
  const classes = [
    styles.scope,
    styles.feedbackMark,
    size === 20 && styles.feedbackMarkSmall,
    pop && !restored && !reduced && styles.markPop,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <svg
      className={classes}
      data-mark={outcome === "correct" ? "right" : "wrong"}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      data-ui869-restored={restored ? "" : undefined}
    >
      {outcome === "correct" ? (
        <>
          <rect width="24" height="24" rx="12" />
          <path d="M7.4 12.3l3.1 3.1 6.2-6.6" />
        </>
      ) : (
        <>
          <rect width="24" height="24" rx="12" />
          <path d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8" />
        </>
      )}
    </svg>
  );
}
