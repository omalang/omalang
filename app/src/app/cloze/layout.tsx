"use client";

import { useLayoutEffect, useState, type ReactNode } from "react";
import { GuestStudyEntry } from "@/components/GuestStudyEntry";
import { LakeFeatureGate } from "@/components/LakeFeatureGate";
import { SENTENCES_HOME, sentencesReturnTarget } from "@/lib/sessionNavigation";

/** Lake checkpoints: this feature opens at its lake. */
export default function Layout({ children }: { children: ReactNode }) {
  // The address is read after the first render, as the page reads it: useSearchParams would need a Suspense
  // boundary and take the page out of the static export's HTML.
  const [exitTarget, setExitTarget] = useState(SENTENCES_HOME);
  useLayoutEffect(() => setExitTarget(sentencesReturnTarget(new URLSearchParams(window.location.search))), []);
  return <GuestStudyEntry entry="cloze" requested={null} exitTarget={exitTarget}><LakeFeatureGate feature="feature:sentences">{children}</LakeFeatureGate></GuestStudyEntry>;
}
