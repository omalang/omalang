import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { APPEARANCE_COPY } from "@/lib/appearance/copy";
import { APPEARANCE_POLICY } from "@/lib/appearance/policy";
import { devTitle } from "@/lib/devMark";
import { PRODUCT } from "@/lib/product";
import AdvancedAppearanceClient from "./AdvancedAppearanceClient";

export const metadata: Metadata = {
  title: { absolute: devTitle(`${APPEARANCE_COPY.advanced.title} · ${PRODUCT.displayName}`) },
};

/** The advanced mode's page. A product with no advanced mode has no such page. */
export default function AdvancedAppearancePage() {
  if (APPEARANCE_POLICY.advanced === "none") notFound();
  return <AdvancedAppearanceClient />;
}
