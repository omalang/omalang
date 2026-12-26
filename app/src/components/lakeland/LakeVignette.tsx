"use client";

import { useId, useMemo, type CSSProperties } from "react";
import { VIGNETTE_AHEAD, VIGNETTE_REACHED, VIGNETTE_VIEWBOX } from "./art.generated";
import { instanceIdPrefix, scopeIds } from "./ids";
import { LakelandSprite } from "./LakelandSprite";
import type { LakeState } from "./LakeMarker";
import styles from "./lakeland.module.css";

export interface LakeVignetteProps {
  /**
   * "reached": mökki, sauna with its smoke, laituri and boat.
   * "ahead": the next lake, water and a cabin (tokens-v4 §7.2).
   */
  state: LakeState;
  /**
   * Draw the fireflies (dark) or the water glint (light). Default true, as in
   * the sheet; a trail with several vignettes should keep them on one only
   * (tokens-v4 §5: two fireflies at most, so the amber point stays the light).
   */
  fx?: boolean;
  /** CSS width; the height follows (220 x 70 by default). */
  width?: number | string;
  className?: string;
  style?: CSSProperties;
}

/** The trail-size lake (Lake Sheet, 220 x 70). Decorative. */
export function LakeVignette({ state, fx = true, width, className, style }: LakeVignetteProps) {
  const prefix = instanceIdPrefix(useId());
  const svg = useMemo(
    () =>
      `<svg viewBox="${VIGNETTE_VIEWBOX}" width="220" height="70" focusable="false" aria-hidden="true">${scopeIds(
        state === "reached" ? VIGNETTE_REACHED : VIGNETTE_AHEAD,
        prefix
      )}</svg>`,
    [state, prefix]
  );
  const classes = ["lk-art", styles.art, styles.vignette, fx ? "" : styles.noFx, className ?? ""];
  return (
    <div
      className={classes.filter(Boolean).join(" ")}
      aria-hidden="true"
      data-lk-vignette={state}
      style={width === undefined ? style : { width, ...style }}
    >
      <LakelandSprite />
      <div className={styles.frame} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}
