import type { ReactNode } from "react";
import { LakeFeatureGate } from "@/components/LakeFeatureGate";

/** Lake checkpoints: this feature opens at its lake (LAKE-CHECKPOINTS §3). */
export default function Layout({ children }: { children: ReactNode }) {
  return <LakeFeatureGate feature="feature:reader">{children}</LakeFeatureGate>;
}
