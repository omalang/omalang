"use client";

import type { ReactNode } from "react";
import { BrowseLookContext, type BrowseLook } from "./BrowseLook";
import lk from "./LakelandBrowse.module.css";

export const lakelandBrowseLook: BrowseLook = { styles: lk, lakeland: true };

export function LakelandBrowseLookProvider({ children }: { children: ReactNode }) {
  return <BrowseLookContext.Provider value={lakelandBrowseLook}>{children}</BrowseLookContext.Provider>;
}
