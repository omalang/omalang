import type { ReactElement } from "react";
import type { HomeGlyph } from "@/lib/homeRecommendation";
import {
  GLYPH_PATHS,
  GLYPH_VIEWBOX,
  type GlyphShape,
} from "./ui/visual/glyphPaths";
import styles from "./LakelandHome.module.css";

function renderShape(shape: GlyphShape, index: number): ReactElement {
  switch (shape.tag) {
    case "path":
      return <path key={index} d={shape.d} />;
    case "circle":
      return <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} />;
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

/** Home owns the tile CSS; only pure geometry crosses the visual boundary. */
export function HomeCardGlyph({ kind }: { readonly kind: HomeGlyph }): ReactElement {
  return (
    <span
      className={styles.homeGlyph}
      data-home-glyph=""
      data-activity-state="available"
      data-activity-size="compact"
      aria-hidden="true"
    >
      <svg
        className={styles.homeGlyphDrawing}
        data-activity-drawing=""
        viewBox={GLYPH_VIEWBOX}
        width={32}
        height={32}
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
    </span>
  );
}
