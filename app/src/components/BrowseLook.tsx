"use client";

import { createContext, useContext } from "react";

export interface BrowseLook {
  /** Class names by role: ForestBrowse's, or LakelandBrowse's. */
  readonly styles: Readonly<Record<string, string>>;
  /** The next build's look. */
  readonly lakeland: boolean;
}

export const BrowseLookContext = createContext<BrowseLook | null>(null);

export function useBrowseLook(): BrowseLook {
  const look = useContext(BrowseLookContext);
  if (look === null) throw new Error("useBrowseLook needs a BrowseLookProvider");
  return look;
}
