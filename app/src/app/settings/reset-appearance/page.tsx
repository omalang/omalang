import type { Metadata } from "next";
import { APPEARANCE_COPY } from "@/lib/appearance/copy";
import { devTitle } from "@/lib/devMark";
import { PRODUCT } from "@/lib/product";
import ResetAppearanceClient from "./ResetAppearanceClient";

export const metadata: Metadata = {
  title: { absolute: devTitle(`${APPEARANCE_COPY.reset.title} · ${PRODUCT.displayName}`) },
};

/**
 * Reset appearance (plan 11 2.8): a fixed address that is always drawn in the
 * product's default colours and fonts, whatever is stored, so a learner who
 * can no longer read the app can still read this page.
 */
export default function ResetAppearancePage() {
  return <ResetAppearanceClient />;
}
