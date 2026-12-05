"use client";

import type { ReactNode } from "react";
import {
  FeedbackMark,
  useFeedbackReducedMotion,
  type FeedbackOutcome,
} from "./FeedbackMark";
import styles from "./VisualPrimitives.module.css";

export type FeedbackStatusProps = {
  outcome: FeedbackOutcome;
  label: string;
  restored?: boolean;
  animate?: boolean;
  children?: ReactNode;
  className?: string;
  spark?: boolean;
  variant?: "row" | "banner";
};

export function FeedbackStatus({
  outcome,
  label,
  restored = false,
  animate = true,
  children,
  className,
  spark = false,
  variant = "row",
}: FeedbackStatusProps) {
  const reduced = useFeedbackReducedMotion();
  const entrance = animate && !restored && !reduced;
  // The spark follows only the outcome, a restore and reduced motion;
  // `animate` controls only the entrance class.
  const showSpark = spark && outcome === "correct" && !restored && !reduced;
  const classes = [
    styles.scope,
    styles.feedbackStatus,
    outcome === "correct" ? styles.feedbackCorrect : styles.feedbackWrong,
    variant === "banner" && styles.feedbackBanner,
    entrance &&
      (variant === "banner" ? styles.bannerEntrance : styles.statusEntrance),
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={classes}
      data-ui869-restored={restored ? "" : undefined}
    >
      <FeedbackMark outcome={outcome} restored={restored} />
      {showSpark && (
        <span
          className={styles.feedbackSpark}
          data-ui869-spark=""
          aria-hidden="true"
        >
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
        </span>
      )}
      <span className={styles.feedbackLabel}>{label}</span>
      {children}
    </span>
  );
}
