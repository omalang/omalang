"use client";

import { useSyncExternalStore } from "react";
import type { AppearanceId, FontPair, FontPreset, LookFamily, Mode } from "@/lib/appearance/ids";
import {
  APPEARANCE_CHANGE_EVENT,
  appearancePick,
  appearanceUnavailable,
  courseLanguage,
  currentResolution,
  getAdvancedMode,
  getAppearanceChoice,
  getModeChoice,
  getFontPreset,
  shownAppearance,
  shownFontPreset,
  type AppearanceChoice,
  type ModeChoice,
} from "@/lib/appearance/runtime";
import { THEME_CHANGE_EVENT } from "@/lib/settings";

/**
 * Every way the look on <html> can change: a Settings control or another tab
 * (the appearance event), and the header's or the Reader's mode toggle (the
 * theme event). One subscribe for every reader below.
 */
function subscribeLook(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(APPEARANCE_CHANGE_EVENT, onChange);
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener(APPEARANCE_CHANGE_EVENT, onChange);
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
  };
}

/** The server cannot know a stored choice; the first client render agrees with it. */
const unknown = () => null;
const never = () => false;

/** The learner's mode choice: light, dark or "device". null until hydrated. */
export function useModeChoice(): ModeChoice | null {
  return useSyncExternalStore(subscribeLook, getModeChoice, unknown);
}

/** The appearance <html> shows now. null until hydrated. */
export function useShownAppearance(): AppearanceId | null {
  return useSyncExternalStore(subscribeLook, shownAppearance, unknown);
}

/** The mode <html> shows now. null until hydrated. */
export function useShownMode(): Mode | null {
  return useSyncExternalStore(subscribeLook, () => currentResolution().mode, unknown);
}

/** The learner's stored appearance choice, or "default" when none is stored. null until hydrated. */
export function useAppearanceChoice(): AppearanceChoice | "default" | null {
  return useSyncExternalStore(subscribeLook, () => getAppearanceChoice() ?? "default", unknown);
}

/** The card Settings checks: "language" while the palette follows the course. null until hydrated. */
export function useAppearancePick(): AppearanceChoice | null {
  return useSyncExternalStore(subscribeLook, appearancePick, unknown);
}

/** true when a stored appearance cannot be shown by this version. false until hydrated. */
export function useAppearanceUnavailable(): boolean {
  return useSyncExternalStore(subscribeLook, appearanceUnavailable, never);
}

/** Whether scenery is on. null until hydrated. */
export function useSceneryOn(): boolean | null {
  return useSyncExternalStore(subscribeLook, () => currentResolution().scenery, unknown);
}

/** The advanced mode's switch, as stored. null until hydrated. */
export function useAdvancedSwitch(): boolean | null {
  return useSyncExternalStore(subscribeLook, getAdvancedMode, unknown);
}

/** Whether the advanced choices apply now. null until hydrated. */
export function useAdvancedApplies(): boolean | null {
  return useSyncExternalStore(subscribeLook, () => currentResolution().advanced, unknown);
}

/** The "Reading font" preset whose pair shows now; "none" when it is no preset's. null until hydrated. */
export function useShownFontPreset(): FontPreset | "none" | null {
  return useSyncExternalStore(subscribeLook, () => shownFontPreset() ?? "none", unknown);
}

/** The look family <html> shows now. null until hydrated. */
export function useShownLookFamily(): LookFamily | null {
  return useSyncExternalStore(subscribeLook, () => currentResolution().lookFamily, unknown);
}

/** The course language recorded on this device. null until hydrated, or when none is recorded. */
export function useCourseLanguage(): string | null {
  return useSyncExternalStore(subscribeLook, courseLanguage, unknown);
}

/** "serif/sans"-style key, so the snapshot is a stable primitive. */
function shownFontsKey(): string {
  const fonts = currentResolution().fonts;
  return `${fonts.target}/${fonts.meaning}`;
}

/** The font pair that shows now. null until hydrated. */
export function useShownFonts(): FontPair | null {
  const key = useSyncExternalStore(subscribeLook, shownFontsKey, unknown);
  if (key === null) return null;
  const [target, meaning] = key.split("/") as [FontPair["target"], FontPair["meaning"]];
  return { target, meaning };
}

/** The stored Reading font preset (not the shown one). null until hydrated and when none is stored. */
export function useStoredFontPreset(): FontPreset | null {
  return useSyncExternalStore(subscribeLook, getFontPreset, unknown);
}
