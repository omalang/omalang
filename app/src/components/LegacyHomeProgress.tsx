import styles from "@/app/Home.module.css";
import type { LessonCourseState } from "@/lib/courseState";
import {
  PROGRESS_LABEL_ORDER,
  PROGRESS_LABEL_TEXT,
  type ProgressLabel,
} from "@/lib/progressPresentation";
import { ProgressCaption } from "./ProgressExplain";

const PROGRESS_LABEL_TONES: Partial<Record<ProgressLabel, "moss" | "cloudberry">> = {
  known: "moss",
  learning: "cloudberry",
};

/** legacy Home progress: the four labels with captions, plus Reviews completed and Language. */
export function LegacyHomeProgress({
  breakdown,
  languageLabel,
}: {
  breakdown: Pick<LessonCourseState, "labelCounts" | "reviewsCompleted">;
  languageLabel: string;
}) {
  return (
          <details className={styles.statsDetails}>
            <summary>
              <span>Progress</span>
              <span className={styles.statsSummaryHint}>Show counts</span>
            </summary>
            <div className={styles.statsGrid}>
              <StatTile
                label="Reviews completed"
                value={breakdown.reviewsCompleted}
              />
              <StatTile label="Language" value={languageLabel} />
            </div>
            <div className={styles.statsBuckets}>
              {PROGRESS_LABEL_ORDER.map((label) => (
                <StatTile
                  key={label}
                  label={PROGRESS_LABEL_TEXT[label]}
                  value={breakdown.labelCounts[label]}
                  caption={label}
                  tone={PROGRESS_LABEL_TONES[label]}
                />
              ))}
            </div>
          </details>
  );
}

function StatTile({
  label,
  value,
  tone,
  caption,
}: {
  label: string;
  value: string | number;
  tone?: "cloudberry" | "accent-pop" | "moss";
  caption?: ProgressLabel;
}) {
  const toneColor = tone === "cloudberry"
    ? "var(--home-amber)"
    : tone === "moss"
      ? "var(--home-green)"
      : tone === "accent-pop"
        ? "var(--home-green)"
        : undefined;
  return (
    <div className={styles.statTile}>
      <span className={styles.statLabel}>{label}</span>
      <strong className={styles.statValue} style={toneColor ? { color: toneColor } : undefined}>
        {value}
      </strong>
      {caption && (
        <ProgressCaption state={caption} className={styles.statLabel} />
      )}
    </div>
  );
}
