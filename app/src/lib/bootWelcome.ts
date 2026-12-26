import { accountsConfigured } from "./previewBuild";
import { PRODUCT } from "./product";

/**
 * The mark on <html> of a device that is surely new: the still welcome in the
 * page (components/BootWelcome.tsx) shows only under it. Set before first
 * paint (lib/appearance/boot.ts), taken away when the real welcome opens
 * (components/TrailheadDialog.tsx).
 */
export const FIRST_START_ATTRIBUTE = "data-first-start";

/**
 * Whether this build carries the still welcome: Omalang (it is drawn for that
 * look), and only with accounts. Without them there is no boot shell
 * (AccountLocalStateBoundary draws Home at once, empty until the course is
 * read), so the script sets no mark and Home's first drawing is the server's.
 */
export function carriesBootWelcome(): boolean {
  return PRODUCT.id === "omalang" && accountsConfigured();
}

/** The still welcome never stands longer: whatever hangs, today's screen with its links comes back. */
export const FIRST_START_LIMIT_MS = 20_000;

/** The still welcome has done its work, or what it waits for has failed. */
export function endFirstStart(): void {
  document.documentElement?.removeAttribute(FIRST_START_ATTRIBUTE);
}

/** Whether the still welcome shows now; false on the server. */
export function firstStartMarked(): boolean {
  return carriesBootWelcome() && typeof document !== "undefined" && document.documentElement?.hasAttribute(FIRST_START_ATTRIBUTE) === true;
}
