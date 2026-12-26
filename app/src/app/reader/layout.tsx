import type { ReactNode } from "react";
import { ReaderAccess } from "@/components/reader/ReaderAccess";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { PRODUCT } from "@/lib/product";
import { isReaderAvailable } from "@/lib/reader/language";

/** Lake checkpoints: this feature opens at its lake. */
export default function Layout({ children }: { children: ReactNode }) {
  if (PRODUCT.id === "omalang" && !isReaderAvailable()) return <ReaderUnavailable />;
  return <ReaderAccess>{children}</ReaderAccess>;
}
