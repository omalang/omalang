import styles from "@/components/ForestStudy.module.css";
import stageStyles from "@/components/SessionStage.module.css";

import { normalizedProgress, type SessionProgress } from "@/lib/sessionProgress";
export { normalizedProgress, reviewSessionProgress, dailySessionProgress, type SessionProgress } from "@/lib/sessionProgress";

export function SessionProgressBar({
  completed,
  total,
  variant = "full",
  partial = 0,
  unit,
}: SessionProgress & {
  /** "bar": the stage bar's slim track with a count. */
  variant?: "full" | "bar";
  /** Fraction (0..1) of the current word already done, for step-level motion. */
  partial?: number;
  /** What the count counts ("item"/"items" for a Learn sitting): shown after the count and in the accessible text. */
  unit?: { one: string; other: string };
}) {
  const progress = normalizedProgress(completed, total);
  const unitWord = unit ? (progress.total === 1 ? unit.one : unit.other) : null;
  const valueText = unitWord
    ? `${progress.completed} of ${progress.total} ${unitWord} complete`
    : `${progress.completed} of ${progress.total} complete`;
  if (variant === "bar") {
    const fraction = progress.total === 0 ? 0
      : Math.min(1, (progress.completed + Math.max(0, Math.min(0.999, partial))) / progress.total);
    return (
      <div className={stageStyles.track}>
        <div
          role="progressbar"
          aria-label="Session progress"
          aria-valuemin={0}
          aria-valuenow={progress.completed}
          aria-valuemax={progress.total}
          aria-valuetext={valueText}
          className={stageStyles.trackRail}
        >
          <div className={stageStyles.trackFill} style={{ transform: `scaleX(${fraction})` }} />
        </div>
        <span aria-hidden className={stageStyles.trackCount}>
          {progress.completed}/{progress.total}
          {unitWord ? ` ${unitWord}` : null}
        </span>
      </div>
    );
  }
  const percent =
    progress.total === 0 ? 0 : (progress.completed / progress.total) * 100;

  return (
    <div className={`${styles.progress} flex min-w-0 flex-1 flex-col gap-1.5`}>
      <div className={`${styles.progressLabel} flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs font-bold`}>
        <span className="max-w-full text-(--color-text-dim)">Session progress</span>
        <span className="max-w-full tabular-nums text-(--color-text-faint)">
          {valueText}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Session progress"
        aria-valuemin={0}
        aria-valuenow={progress.completed}
        aria-valuemax={progress.total}
        aria-valuetext={valueText}
        className={`${styles.progressTrack} h-[5px] overflow-hidden rounded-full bg-(--color-surface-raised)`}
      >
        <div
          className={`${styles.progressFill} h-full rounded-full transition-[width] duration-300 ease-out`}
          style={{
            width: `${percent}%`,
            background: "var(--color-accent-gradient)",
          }}
        />
      </div>
    </div>
  );
}
