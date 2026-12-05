import type { Metadata } from "next";
import { COURSE_MAP_NAME } from "@/lib/courseMapNames";
import { devTitle } from "@/lib/devMark";
import { PRODUCT } from "@/lib/product";
import PathwaysPageClient from "./PathwaysPageClient";

export const metadata: Metadata = {
  title: { absolute: devTitle(`${COURSE_MAP_NAME} · ${PRODUCT.displayName}`) },
};

export default function PathwaysPage() {
  return <PathwaysPageClient />;
}
