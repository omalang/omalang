import type { CSSProperties } from "react";

export type LakeSceneVariant = "ahead" | "arrival";

export interface LakeSceneProps {
  
  variant?: LakeSceneVariant;
  
  point?: boolean;
  
  arrive?: boolean;
  
  fx?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** Optional decoration is omitted in the sample release. */
export function LakeScene(_props: LakeSceneProps) {
  return null;
}
