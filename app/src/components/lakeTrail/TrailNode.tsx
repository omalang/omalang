import type { CSSProperties } from "react";
import {
  BADGE_PATHS,
  BADGE_VIEWBOX,
  GLYPH_PATHS,
  GLYPH_VIEWBOX,
  type GlyphShape,
} from "@/components/ui/visual/glyphPaths";
import styles from "./lakeTrail.module.css";

/**
 * "reached" and "later" are the checkpoints before and after the next one, drawn
 * in the square looks only: Storybook has its lake and its marker there.
 */
export type TrailNodeKind = "done" | "current" | "ahead" | "checkpoint" | "reached" | "later";

export interface TrailNodeProps {
  readonly kind: TrailNodeKind;
  /** A lesson ahead that can be started already: no padlock. */
  readonly open?: boolean;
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
export function TrailNode({ kind, open = false, style }: TrailNodeProps) {
  const stateClass = {
    done: styles.doneDisc,
    current: styles.herePoint,
    ahead: styles.aheadRing,
    checkpoint: styles.checkpointNode,
    reached: `${styles.checkpointNode} ${styles.reachedNode}`,
    later: styles.laterNode,
  }[kind];
  const glyph = kind === "checkpoint" || kind === "reached" || kind === "later" ? "checkpoint" : "lesson";
  const badge = kind === "later" ? null : kind === "done" || kind === "reached" ? "check" : kind === "current" ? "arrow" : kind === "ahead" && open ? null : "lock";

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
      {badge && (
        <span className={styles.nodeBadge} data-trail-badge={badge}>
          <svg viewBox={BADGE_VIEWBOX} aria-hidden="true" focusable="false">
            {BADGE_PATHS[badge].map(shapeElement)}
          </svg>
        </span>
      )}
    </div>
  );
}
