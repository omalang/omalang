import { Suspense, type ReactNode } from "react";
import { GuestStudyEntry } from "@/components/GuestStudyEntry";
import { LakeFeatureGate, OmalangGrammarFeatureGate } from "@/components/LakeFeatureGate";
import { GrammarEntry } from "./GrammarReference";
import { PRODUCT } from "@/lib/product";

/** Lake checkpoints: this feature opens at its lake. */
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<p role="status">Loading grammar…</p>}>
      <GrammarEntry>
        {PRODUCT.id === "omalang" ? (
          <Suspense fallback={null}>
            <OmalangGrammarFeatureGate>{children}</OmalangGrammarFeatureGate>
          </Suspense>
        ) : (
          <GuestStudyEntry entry="grammar" requested={null}>
            <LakeFeatureGate feature="feature:grammar">{children}</LakeFeatureGate>
          </GuestStudyEntry>
        )}
      </GrammarEntry>
    </Suspense>
  );
}
