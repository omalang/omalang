import type { Metadata } from "next";
import { LIBRARY_NAME } from "@/lib/courseMapNames";
import { devTitle } from "@/lib/devMark";
import { PRODUCT } from "@/lib/product";
import LibraryPageClient from "./LibraryPageClient";

export const metadata: Metadata = {
  title: { absolute: devTitle(`${LIBRARY_NAME} · ${PRODUCT.displayName}`) },
};

export default function LibraryPage() {
  return <LibraryPageClient />;
}
