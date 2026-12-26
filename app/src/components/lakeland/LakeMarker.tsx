import type { CSSProperties } from "react";
import { MARKER_AHEAD, MARKER_REACHED, MARKER_VIEWBOX } from "./marks.generated";
import styles from "./lakeland.module.css";

/** A lake on the trail: reached (smoke rises from the sauna) or still ahead. */
export type LakeState = "ahead" | "reached";

const svg = (body: string) =>
  `<svg viewBox="${MARKER_VIEWBOX}" width="48" height="24" focusable="false" aria-hidden="true" style="overflow:visible">${body}</svg>`;

const MARKUP: Record<LakeState, string> = { reached: svg(MARKER_REACHED), ahead: svg(MARKER_AHEAD) };

export interface LakeMarkerProps {
  /** "reached" adds the sauna chimney and its wisp; "ahead" is lake and cabin. */
  state: LakeState;
  /** Width in px; the height is half. Default 48 (48 x 24). */
  width?: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * The lake at marker size (Lake Sheet, 48 x 24): water and a red cabin with
 * white trim. Self-contained (no sprite needed) and decorative.
 */
export function LakeMarker({ state, width, className, style }: LakeMarkerProps) {
  return (
    <span
      className={["lk-art", styles.art, styles.marker, className ?? ""].filter(Boolean).join(" ")}
      aria-hidden="true"
      data-lk-marker={state}
      style={width === undefined ? style : { width, ...style }}
      dangerouslySetInnerHTML={{ __html: MARKUP[state] }}
    />
  );
}
