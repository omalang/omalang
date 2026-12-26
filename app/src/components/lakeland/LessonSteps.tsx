import type { CSSProperties } from "react";
import { BADGE_PATHS, BADGE_VIEWBOX, GLYPH_PATHS, GLYPH_VIEWBOX } from "@/components/ui/visual/glyphPaths";
import { LakeMarker, type LakeState } from "./LakeMarker";
import { lessonStepsLayout } from "./stepsLayout";
import styles from "./lakeland.module.css";

export interface LessonStepsProps {
  /**
   * Lessons from the last lake to the next: 5 early in the course, then 10.
   * Any positive count draws (the final lake can be nearer).
   */
  total: number;
  /** Lessons completed since the last lake. */
  done: number;
  /** How far into the current lesson, 0..1. Default 0. */
  current?: number;
  /**
   * Fill the step just taken (the one the point stands on) over 240 ms, as the
   * end shows; instant with reduced
   * motion. Default false.
   */
  animate?: boolean;
  /**
   * What the strip starts at: the lake last reached (default), or the
   * trailhead before lake 1, which has nothing to draw: the bars start there.
   */
  start?: "lake" | "trailhead";
  /**
   * A text alternative, e.g. "3 of 5 lessons to the next lake". Without one
   * the strip is decorative, for a screen that says it in words.
   */
  label?: string;
  /** Lake marker width in px (height is half). Default 48; the square looks' square is 28. */
  markerWidth?: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * One end of the strip: the lake, and the Trail's checkpoint square, which the
 * square looks show in its place (lakeland.module.css).
 */
function StepsEnd({ state, width }: { state: LakeState; width: number }) {
  const reached = state === "reached";
  return (
    <>
      <LakeMarker state={state} width={width} className={styles.stepsLake} />
      <span className={styles.stepsSquare} data-lk-square={state} aria-hidden="true">
        <svg
          viewBox={reached ? BADGE_VIEWBOX : GLYPH_VIEWBOX}
          fill="none"
          stroke="currentColor"
          strokeWidth={4}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          {(reached ? BADGE_PATHS.check : GLYPH_PATHS.checkpoint).map(({ d }) => <path key={d} d={d} />)}
        </svg>
      </span>
    </>
  );
}

/**
 * The steps between two lakes, from the ordinary session end: a lake marker
 * (square looks: a checkpoint square) at each end, one segment per lesson, and
 * the one amber point (--lk-lantern-point) where the learner stands. It
 * carries that screen's point: no other on the screen.
 */
export function LessonSteps({
  total,
  done,
  current = 0,
  animate = false,
  start = "lake",
  label,
  markerWidth = 48,
  className,
  style,
}: LessonStepsProps) {
  const layout = lessonStepsLayout({ total, done, current });
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true as const };
  return (
    <div
      className={[styles.steps, className ?? ""].filter(Boolean).join(" ")}
      style={style}
      data-lk-steps={`${layout.done}/${layout.total}`}
      {...a11y}
    >
      {start === "lake" && <StepsEnd state="reached" width={markerWidth} />}
      <div className={styles.track} aria-hidden="true">
        {layout.segments.map((segment) => {
          const hasPoint = layout.point.segment === segment.index;
          const animated = animate && layout.animated === segment.index;
          return (
            <span
              key={segment.index}
              className={[styles.segment, animated ? styles.animate : ""].filter(Boolean).join(" ")}
              data-state={segment.state}
              data-point={hasPoint ? "" : undefined}
              data-animate={animated ? "" : undefined}
              style={{ "--lk-fill": segment.fill } as CSSProperties}
            >
              {segment.fill > 0 ? <span className={styles.fill} /> : null}
              {hasPoint ? (
                <span className={styles.runner}>
                  <span className={styles.point} />
                </span>
              ) : null}
            </span>
          );
        })}
      </div>
      <StepsEnd state="ahead" width={markerWidth} />
    </div>
  );
}
