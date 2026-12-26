import { Capacitor, registerPlugin } from "@capacitor/core";
import { attachAndroidUpdate } from "./androidUpdate";
import { APPEARANCE_CHANGE_EVENT } from "./appearance/runtime";
import { THEME_CHANGE_EVENT } from "./settings";
import { shownGround } from "./themeColor";

const systemBars = registerPlugin<{ setStyle(options: { dark: boolean; color: string }): Promise<void> }>("SystemBars");
export const ANDROID_IME_INSET_EVENT = "omalang:ime-inset";

declare global {
  interface Window {
    __omalangBack?: () => boolean;
    __omalangHasModal?: () => boolean;
    __omalangImeInset?: number;
  }
}

const MODAL = "dialog[open]:modal";

// Android asks this first. It must change nothing: a reply that comes after
// the native timeout is ignored, and Back has already acted. A
// selector match only, so the answer needs no layout.
function hasTopModal(): boolean {
  return document.querySelector(MODAL) !== null;
}

function topModal(): HTMLDialogElement | null {
  const modals = document.querySelectorAll<HTMLDialogElement>(MODAL);
  if (modals.length <= 1) return modals[0] ?? null;
  // Stacked modals: the top dialog or its backdrop receives the hit, even when DOM and top-layer order differ.
  const hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
  return hit?.closest<HTMLDialogElement>(MODAL)
    ?? document.activeElement?.closest<HTMLDialogElement>(MODAL)
    ?? modals[modals.length - 1];
}

// Android calls this only after a timely `true` from hasTopModal.
function closeTopModal(): boolean {
  const dialog = topModal();
  if (!dialog) return false;
  if (typeof dialog.requestClose === "function") dialog.requestClose();
  else if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
  return true;
}

export function installAndroidShell(): (() => void) | undefined {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return;
  const detachUpdate = attachAndroidUpdate();
  const syncBars = () => {
    const root = document.documentElement;
    const dark = root.classList.contains("dark");
    void systemBars.setStyle({ dark, color: shownGround(root) }).catch(() => {});
  };
  window.__omalangHasModal = hasTopModal;
  window.__omalangBack = closeTopModal;
  window.addEventListener(THEME_CHANGE_EVENT, syncBars);
  window.addEventListener(APPEARANCE_CHANGE_EVENT, syncBars);
  syncBars();
  return () => {
    delete window.__omalangHasModal;
    delete window.__omalangBack;
    window.removeEventListener(THEME_CHANGE_EVENT, syncBars);
    window.removeEventListener(APPEARANCE_CHANGE_EVENT, syncBars);
    detachUpdate();
  };
}
