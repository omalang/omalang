"use client";

import { useId, useMemo, type CSSProperties } from "react";
import { SCENE_AHEAD, SCENE_ARRIVAL, SCENE_VIEWBOX } from "./art.generated";
import { instanceIdPrefix, scopeIds } from "./ids";
import { LakelandSprite } from "./LakelandSprite";
import styles from "./lakeland.module.css";

/**
 * - "ahead": Home. The next lake, not yet reached: no smoke, and the amber
 *   point on the path just before the shore.
 * - "arrival": the lake moment. The lake reached: sauna smoke, the trail
 *   drawn to the laituri, and the point at its end.
 */
export type LakeSceneVariant = "ahead" | "arrival";

export interface LakeSceneProps {
  /** Default "ahead" (Home). */
  variant?: LakeSceneVariant;
  /**
   * Draw the amber "you are here" point. Default true. Exactly one point per
   * screen: leave it out when the screen already has one.
   */
  point?: boolean;
  /**
   * Play the arrival once ("arrival" only; tokens-v4 §7.4): the trail draws in
   * 600 ms with the point riding its tip, smoke fades up from 350 ms, and the
   * fireflies (dark) or glint (light) shimmer from 350 ms (lakeland.css). It settles on the
   * static scene; reduced motion shows that at once. Default false (a revisit,
   * or another device, sees the scene still).
   */
  arrive?: boolean;
  /** Draw the fireflies (dark) or the water glint (light). Default true. */
  fx?: boolean;
  className?: string;
  style?: CSSProperties;
}

/**
 * The full Lakeland scene (Phone Home v3 / Phone Lake Moment, 390 x 200). It
 * fills its container's width and keeps its aspect ratio. Its near shore is
 * drawn in the canvas colour, so set it on a var(--lk-canvas) background.
 * Decorative: hidden from assistive tech; the screen's text carries the news.
 */
export function LakeScene({ variant = "ahead", point = true, arrive = false, fx = true, className, style }: LakeSceneProps) {
  const prefix = instanceIdPrefix(useId());
  const scene = variant === "arrival" ? SCENE_ARRIVAL : SCENE_AHEAD;
  const svg = useMemo(
    () =>
      `<svg viewBox="${SCENE_VIEWBOX}" width="390" height="200" focusable="false" aria-hidden="true">${scopeIds(
        scene.body + (point ? scene.point : ""),
        prefix
      )}</svg>`,
    [scene, point, prefix]
  );
  const arriving = arrive && variant === "arrival";
  const classes = ["lk-art", styles.art, styles.scene, arriving ? styles.arrive : "", fx ? "" : styles.noFx, className ?? ""];
  const trail: CSSProperties | undefined = arriving
    ? ({
        "--lk-trail-path": `path("${SCENE_ARRIVAL.trailPath}")`,
        "--lk-trail-end": `${SCENE_ARRIVAL.trailEnd[0]}px ${SCENE_ARRIVAL.trailEnd[1]}px`,
      } as CSSProperties)
    : undefined;
  return (
    <div
      className={classes.filter(Boolean).join(" ")}
      aria-hidden="true"
      data-lk-scene={variant}
      data-lk-arrive={arriving ? "" : undefined}
      style={trail || style ? { ...trail, ...style } : undefined}
    >
      <LakelandSprite />
      <div className={styles.frame} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}
