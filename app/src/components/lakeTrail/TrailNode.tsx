import type { CSSProperties } from "react";
import {
  BADGE_PATHS,
  BADGE_VIEWBOX,
  GLYPH_PATHS,
  GLYPH_VIEWBOX,
  type GlyphShape,
} from "@/components/ui/visual/glyphPaths";
import styles from "./lakeTrail.module.css";

export type TrailNodeKind = "done" | "current" | "ahead" | "checkpoint";

export interface TrailNodeProps {
  readonly kind: TrailNodeKind;
  readonly style?: CSSProperties;
}

function shapeElement(shape: GlyphShape, key: number) {
  switch (shape.tag) {
    case "path":
      return <path key={key} d={shape.d} />;
    case "circle":
      return <circle key={key} cx={shape.cx} cy={shape.cy} r={shape.r} />;
    case "rect":
      return (
        <rect
          key={key}
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.rx}
        />
      );
  }
}

/** Decorative art only: the scene's labels provide the accessible trail. */
export function TrailNode({ kind, style }: TrailNodeProps) {
  const stateClass = {
    done: styles.doneDisc,
    current: styles.herePoint,
    ahead: styles.aheadRing,
    checkpoint: styles.checkpointNode,
  }[kind];
  const glyph = kind === "checkpoint" ? "checkpoint" : "lesson";
  const badge = kind === "done" ? "check" : kind === "current" ? "arrow" : "lock";

  return (
    <div
      className={`${styles.trailNode} ${stateClass}`}
      style={style}
      aria-hidden="true"
      data-trail-node={kind}
    >
      {kind === "current" && <span className={styles.nodePulse} data-trail-pulse="" />}
      <svg
        className={styles.nodeGlyph}
        viewBox={GLYPH_VIEWBOX}
        aria-hidden="true"
        focusable="false"
        data-trail-glyph={glyph}
      >
        {GLYPH_PATHS[glyph].map(shapeElement)}
      </svg>
      <span className={styles.nodeBadge} data-trail-badge={badge}>
        <svg viewBox={BADGE_VIEWBOX} aria-hidden="true" focusable="false">
          {BADGE_PATHS[badge].map(shapeElement)}
        </svg>
      </span>
    </div>
  );
}
