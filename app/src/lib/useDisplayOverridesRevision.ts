"use client";

import { useSyncExternalStore } from "react";
import { displayOverridesRevision, subscribeDisplayOverrides } from "./displayOverrides";

/** Re-renders a card when an override lands. Members are edited in place, so
 *  a component that holds one only needs a reason to render again. Kept out of
 *  displayOverrides.ts, which content.ts (and so the proxy) imports. */
export function useDisplayOverridesRevision(): number {
  return useSyncExternalStore(subscribeDisplayOverrides, displayOverridesRevision, () => 0);
}
