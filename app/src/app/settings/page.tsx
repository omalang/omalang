import type { Metadata } from "next";
import { devTitle } from "@/lib/devMark";
import { PRODUCT } from "@/lib/product";
import SettingsPageClient from "./SettingsPageClient";

export const metadata: Metadata = {
  title: { absolute: devTitle(`Settings · ${PRODUCT.displayName}`) },
};

export default function SettingsPage() {
  return <SettingsPageClient />;
}
