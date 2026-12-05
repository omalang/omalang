import type { ReactNode } from "react";
import { GuestStudyEntry } from "@/components/GuestStudyEntry";
import { LakeFeatureGate } from "@/components/LakeFeatureGate";

/** Lake checkpoints: this feature opens at its lake (LAKE-CHECKPOINTS §3). */
export default function Layout({ children }: { children: ReactNode }) {
  return <GuestStudyEntry entry="cloze" requested={null}><LakeFeatureGate feature="feature:sentences">{children}</LakeFeatureGate></GuestStudyEntry>;
}
