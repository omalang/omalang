import type { CSSProperties } from "react";
import type { UnlockEmblemKind } from "./emblemKinds";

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

/** Optional decoration is omitted in the sample release. */
export function UnlockEmblem(_props: UnlockEmblemProps) {
  return null;
}
