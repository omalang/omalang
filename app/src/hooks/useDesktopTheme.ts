"use client";

import { useEffect, useSyncExternalStore } from "react";
import { RESET_APPEARANCE_PATH } from "@/lib/appearance/ids";
import { isDesktopShell } from "@/lib/desktopShell";
import { PRODUCT } from "@/lib/product";
import { localStore } from "@/lib/safeStorage";

const STORAGE_KEY = "polku-desktop-system-theme";
const PREFERENCE_CHANGE = "polku-desktop-system-theme-change";

function eligible(): boolean {
  return PRODUCT.id === "omalang" && isDesktopShell() && window.navigator.platform.startsWith("Linux");
}

function snapshot(): boolean | null {
  if (!eligible()) return null;
  return localStore().getItem(STORAGE_KEY) !== "off";
}

function subscribe(update: () => void): () => void {
  if (!eligible()) return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) update();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(PREFERENCE_CHANGE, update);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(PREFERENCE_CHANGE, update);
  };
}

export function storeFollowSystemTheme(enabled: boolean): void {
  if (snapshot() === null) return;
  if (enabled) localStore().removeItem(STORAGE_KEY);
  else localStore().setItem(STORAGE_KEY, "off");
  window.dispatchEvent(new Event(PREFERENCE_CHANGE));
}

/** The device-local switch, available in the Omalang desktop app on Linux. */
export function useFollowSystemTheme(): boolean | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

export function useDesktopTheme(pathname: string): void {
  const follow = useFollowSystemTheme();
  const reset = pathname.startsWith(RESET_APPEARANCE_PATH);
  useEffect(() => {
    if (!follow || reset) return;
    const link = document.createElement("link");
    link.id = "polku-system-theme";
    link.rel = "stylesheet";
    link.href = "/__desktop/theme.css";
    document.head.append(link);
    return () => link.remove();
  }, [follow, reset]);
}
