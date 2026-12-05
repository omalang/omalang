import type { CSSProperties } from "react";
import type { LakeState } from "./LakeMarker";

export interface LakeVignetteProps {
  
  state: LakeState;
  
  fx?: boolean;
  
  width?: number | string;
  className?: string;
  style?: CSSProperties;
}

/** Optional decoration is omitted in the sample release. */
export function LakeVignette(_props: LakeVignetteProps) {
  return null;
}
