/**
 * --app-banner-height: the height of everything the shell draws above a page (the guest strip or line, and in
 * the dev channel the DEV banner). Full-height screens subtract it (ForestPathway, ForestStudy, LakelandLesson).
 * Each source reports its own part and the variable is the sum, so the sources need not know about each other:
 * with one part the value is exactly that part, and with none the property is removed, as before.
 */
const parts = new Map<string, number>();

export function setAppBannerPart(id: string, height: number | null): void {
  if (typeof document === "undefined") return;
  if (height === null) parts.delete(id);
  else parts.set(id, height);
  const root = document.documentElement;
  if (parts.size === 0) {
    root.style.removeProperty("--app-banner-height");
    return;
  }
  let total = 0;
  for (const part of parts.values()) total += part;
  root.style.setProperty("--app-banner-height", total + "px");
}
