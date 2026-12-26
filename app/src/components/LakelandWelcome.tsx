"use client";

// The chunk fence at the top of LakelandWelcome.module.css keeps this sheet in
// this chunk's own file (app/chunk-fence.css), wherever it is imported.
import styles from "./LakelandWelcome.module.css";
import { Scene } from "./scene/Scene";
import { TrailheadDialog, type TrailheadClasses, type TrailheadProps } from "./TrailheadDialog";

/** The selected course controls the artwork even before the learner starts. */
export function LakelandWelcome(props: TrailheadProps) {
  return (
    <TrailheadDialog
      {...props}
      lakeland
      classes={styles as unknown as TrailheadClasses}
      art={<Scene place="home" course={props.language} className={styles.scene} />}
      mark={
        // The marker pine of the Lakeland header's wordmark.
        <svg className="lk-art" viewBox="0 0 20 26" aria-hidden="true">
          <path d="M8.8 21.5h2.4V25h-2.4z" style={{ fill: "var(--bark)" }} />
          <path d="M10 1l5.6 8.2h-2.8l4.8 6.6h-3.9l5.3 6.4H1l5.3-6.4H2.4l4.8-6.6H4.4z" style={{ fill: "var(--mark-pine-a)" }} />
          <path d="M10 1l5.6 8.2h-2.8l4.8 6.6h-3.9l5.3 6.4H10z" style={{ fill: "var(--mark-pine-b)" }} />
        </svg>
      }
    />
  );
}
