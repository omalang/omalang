import type { Metadata } from "next";
import { PRODUCT } from "@/lib/product";
import { AttributionsView } from "./AttributionsView";

export const metadata: Metadata = { title: `Sources and credits · ${PRODUCT.displayName}` };

/** Credit the Omalang sample pack. */
export default function AttributionsPage() {
  return <AttributionsView />;
}
