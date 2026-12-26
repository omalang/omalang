import type { ReactElement } from "react";
import {
  BADGE_PATHS,
  BADGE_VIEWBOX,
  GLYPH_PATHS,
  GLYPH_VIEWBOX,
  type ActivityKind,
  type GlyphShape,
} from "./glyphPaths";
import styles from "./VisualPrimitives.module.css";

export type { ActivityKind } from "./glyphPaths";

export type ActivityState =
  | "available"
  | "current"
  | "complete"
  | "upcoming";

export type ActivityGlyphProps = {
  kind: ActivityKind;
  state?: ActivityState;
  size?: "normal" | "compact";
  className?: string;
} & (
  | { decorative?: true; label?: never }
  | { decorative: false; label: string }
);

const stateClasses: Record<ActivityState, string> = {
  available: styles.glyphAvailable,
  current: styles.glyphCurrent,
  complete: styles.glyphComplete,
  upcoming: styles.glyphUpcoming,
};

function renderShape(shape: GlyphShape, index: number): ReactElement {
  switch (shape.tag) {
    case "path":
      return <path key={index} d={shape.d} />;
    case "circle":
      return (
        <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} />
      );
    case "rect":
      return (
        <rect
          key={index}
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.rx}
        />
      );
  }
}

export function ActivityGlyph({
  kind,
  state = "available",
  size = "normal",
  className,
  decorative = true,
  label,
}: ActivityGlyphProps): ReactElement {
  const compact = size === "compact";
  // Compact tiles have no amber/current variant.
  const effectiveState = compact && state === "current" ? "available" : state;
  const checkpoint = kind === "checkpoint";
  const lake =
    checkpoint &&
    (effectiveState === "available" || effectiveState === "upcoming");
  const drawingSize = compact ? 32 : effectiveState === "current" ? 54 : 48;
  const badge =
    effectiveState === "complete"
      ? "check"
      : effectiveState === "current"
        ? "arrow"
        : effectiveState === "upcoming"
          ? "lock"
          : undefined;
  const combinedClasses = [
    styles.scope,
    styles.glyph,
    stateClasses[effectiveState],
    checkpoint ? styles.glyphCheckpoint : undefined,
    lake ? styles.glyphLake : undefined,
    compact ? styles.glyphCompact : undefined,
    className,
  ].filter(Boolean).join(" ");

  return (
    <span
      className={combinedClasses}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : label}
      data-activity-kind={kind}
      data-activity-state={effectiveState}
      data-activity-size={size}
    >
      <svg
        className={styles.glyphDrawing}
        data-activity-drawing=""
        viewBox={GLYPH_VIEWBOX}
        width={drawingSize}
        height={drawingSize}
        fill="none"
        stroke="currentColor"
        strokeWidth={4}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {GLYPH_PATHS[kind].map(renderShape)}
      </svg>
      {badge !== undefined && (
        <span
          className={[
            styles.glyphBadge,
            badge === "lock" ? styles.glyphBadgeLock : undefined,
          ].filter(Boolean).join(" ")}
          data-activity-badge={badge}
          aria-hidden="true"
        >
          <svg
            viewBox={BADGE_VIEWBOX}
            width="100%"
            height="100%"
            fill="none"
            stroke="currentColor"
            strokeWidth={4}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            {BADGE_PATHS[badge].map(renderShape)}
          </svg>
        </span>
      )}
    </span>
  );
}
