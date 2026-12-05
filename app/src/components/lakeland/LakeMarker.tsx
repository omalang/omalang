import type { CSSProperties } from "react";

export type LakeState = "ahead" | "reached";

export interface LakeMarkerProps {
  /** "reached" adds the sauna chimney and its wisp; "ahead" is lake and cabin. */
  state: LakeState;
  /** Width in px; the height is half. Default 48 (48 x 24). */
  width?: number;
  className?: string;
  style?: CSSProperties;
}

/** Optional decoration is omitted in the sample release. */
export function LakeMarker(_props: LakeMarkerProps) {
  return null;
}
