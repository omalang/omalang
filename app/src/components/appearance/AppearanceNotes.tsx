"use client";

import { useAppearanceUnavailable } from "@/hooks/useAppearance";
import { APPEARANCE_COPY } from "@/lib/appearance/copy";
import lk from "../LakelandSettings.module.css";

/** One line when the stored appearance is not one this version has (plan 11, row A11). */
export function AppearanceUnavailableNote() {
  const unavailable = useAppearanceUnavailable();
  if (!unavailable) return null;
  return (
    <p className={lk.note} role="status">
      {APPEARANCE_COPY.appearance.unavailable}
    </p>
  );
}
