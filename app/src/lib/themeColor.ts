import { APPEARANCES, isAppearanceId } from "./appearance/ids";
import { devThemeColor } from "./devMark";

/** Storybook's page ground per mode; the other appearances' are in APPEARANCES. */
export const THEME_COLORS = {
  light: "#f3f6ec",
  dark: "#0e1a14",
} as const;

/** The retired boolean is kept for manifest/caller compatibility and ignored. */
export function themeColorFor(theme: "light" | "dark", _lakeland: boolean): string {
  void _lakeland;
  return THEME_COLORS[theme];
}

/** The page ground of the appearance and mode that <html> shows. */
export function shownGround(root: HTMLElement): string {
  const mode = root.classList.contains("dark") ? "dark" : "light";
  const id = typeof root.getAttribute === "function" ? root.getAttribute("data-appearance") : null;
  return isAppearanceId(id) ? APPEARANCES[id].bg[mode] : themeColorFor(mode, true);
}

export function syncThemeColor(): string | null {
  if (typeof document === "undefined" || !document.head) return null;
  const root = document.documentElement;
  const color = devThemeColor(shownGround(root));
  let meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.content = color;
  return color;
}

export const THEME_COLOR_BOOT_SCRIPT: string = `try{var c=${JSON.stringify(THEME_COLORS)},r=document.documentElement,t=r.classList.contains("dark")?"dark":"light",m=document.head.querySelector('meta[name="theme-color"]');if(!m){m=document.createElement("meta");m.name="theme-color";document.head.appendChild(m)}m.content=c[t]}catch(e){}`;
