"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";

const ForestBrowseLookProvider = dynamic(
  () => import("./ForestBrowseLook").then((module) => module.ForestBrowseLookProvider),
  { loading: () => null },
);

const LakelandBrowseLookProvider = dynamic(
  () => import("./LakelandBrowseLook").then((module) => module.LakelandBrowseLookProvider),
  { loading: () => null },
);

export function BrowseLookBoundary({ nextBuild, children }: { nextBuild: boolean; children: ReactNode }) {
  return nextBuild
    ? <LakelandBrowseLookProvider>{children}</LakelandBrowseLookProvider>
    : <ForestBrowseLookProvider>{children}</ForestBrowseLookProvider>;
}
