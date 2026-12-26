"use client";

import type { ReactNode } from "react";
import { BrowseLookContext, type BrowseLook } from "./BrowseLook";
import forest from "./ForestBrowse.module.css";

export const forestBrowseLook: BrowseLook = { styles: forest, lakeland: false };

export function ForestBrowseLookProvider({ children }: { children: ReactNode }) {
  return <BrowseLookContext.Provider value={forestBrowseLook}>{children}</BrowseLookContext.Provider>;
}
