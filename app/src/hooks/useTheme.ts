"use client";

import { useSyncExternalStore } from "react";
import { getResolvedTheme, subscribeTheme, type Theme } from "@/lib/settings";

/** The server cannot know the theme; the first client render agrees with it. */
function serverTheme(): Theme | null {
  return null;
}

/**
 * The theme shown on <html>, kept current: the header's theme button, the
 * Settings switch and the Reader's page colour all read this one value, so a
 * change made through any of them, or in another tab, reaches the others at
 * once. Changes arrive through subscribeTheme
 * (lib/settings), which setStoredTheme, toggleTheme and applyTheme announce.
 *
 * Hydration-safe: the server and the first client render both see null, so
 * their markup agrees; the boot script (buildThemeBootScript) has already set
 * the class before first paint, and React renders it as soon as hydration
 * ends. A component mounted later, on a client navigation, reads it at once.
 */
export function useTheme(): Theme | null {
  return useSyncExternalStore(subscribeTheme, getResolvedTheme, serverTheme);
}
