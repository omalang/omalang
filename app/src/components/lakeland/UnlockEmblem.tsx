import type { CSSProperties } from "react";
import { EMBLEMS, EMBLEM_VIEWBOX } from "./emblems.generated";
import type { UnlockEmblemKind } from "./emblemKinds";
import styles from "./lakeland.module.css";

export interface UnlockEmblemProps {
  /** What the lake opens: a feature, a pathway id, or "reward" (the pennant). */
  kind: UnlockEmblemKind;
  /**
   * Before its lake the emblem is a --sil silhouette (decorative; the label
   * says what it is); at the lake and afterwards, in full.
   */
  silhouette: boolean;
  /** Width and height in px. Default 40. */
  size?: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * An unlock emblem (tokens-v4 §7.3, Lake Sheet): 40 x 40, 2–3 flat tones and
 * one 1.25px line, no punamulta and no amber. Decorative: always pair it with
 * the unlock's name in text.
 */
export function UnlockEmblem({ kind, silhouette, size, className, style }: UnlockEmblemProps) {
  const body = silhouette ? EMBLEMS[kind].silhouette : EMBLEMS[kind].full;
  const html = `<svg viewBox="${EMBLEM_VIEWBOX}" width="40" height="40" focusable="false" aria-hidden="true" style="overflow:visible">${body}</svg>`;
  return (
    <span
      className={["lk-art", styles.art, styles.emblem, className ?? ""].filter(Boolean).join(" ")}
      aria-hidden="true"
      data-lk-emblem={kind}
      data-lk-silhouette={silhouette ? "" : undefined}
      style={size === undefined ? style : { width: size, height: size, ...style }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
