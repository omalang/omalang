import type { Metadata } from "next";
import { PRODUCT } from "@/lib/product";
import { AttributionsView } from "./AttributionsView";

export const metadata: Metadata = { title: `Sources and credits · ${PRODUCT.displayName}` };

/** Credits for the open data and software the app is built on. */
export default function AttributionsPage() {
  return <AttributionsView />;
}
