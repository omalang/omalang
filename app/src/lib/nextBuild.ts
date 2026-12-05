/**
 * The "next build" flag is a constant-default compatibility surface: the next
 * build and its tokens are always on. The old env kill switch, device override
 * and change event are retired; their exports stay callable so unchanged
 * callers keep compiling.
 *
 * <html> carries NEXT_BUILD_ATTRIBUTE before first paint, and React reads the
 * constant through useNextBuild (hooks/useNextBuild.ts). No storage,
 * environment or event lookup is part of the look any more.
 */
import { syncThemeColor } from "./themeColor";

export const NEXT_BUILD_STORAGE_KEY = "polku-next-build";

/**
 * Set on <html> while the next build is on. The Lakeland tokens
 * (app/lakeland.css) exist only under it.
 */
export const NEXT_BUILD_ATTRIBUTE = "data-next-build";

/** Retained for import compatibility. The constant flag never changes. */
export const NEXT_BUILD_CHANGE_EVENT = "polku-next-build-change";

/** Constant-default compatibility export: always true, with no env lookup. */
export function nextBuildFromEnv(): boolean {
  return true;
}

/** Retired testing override: always false and never reads storage. */
export function nextBuildOverride(): boolean {
  return false;
}

/** Constant-default compatibility export: always true. */
export function nextBuildEnabled(): boolean {
  return true;
}

/** Keep <html data-next-build> present; the tokens are always on. */
export function syncNextBuildAttribute(): boolean {
  if (typeof document !== "undefined") {
    document.documentElement.toggleAttribute(NEXT_BUILD_ATTRIBUTE, true);
    syncThemeColor();
  }
  return true;
}

/**
 * Compatibility no-op that only cleans up the retired device override. It
 * cannot turn the look off, write an override, or notify listeners; the
 * attribute is always kept on.
 */
export function setNextBuildOverride(_on: boolean): void {
  void _on;
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(NEXT_BUILD_STORAGE_KEY);
  } catch {
    // Storage blocked: cleanup is best-effort only.
  }
  syncNextBuildAttribute();
}

/** Lake checkpoint events may sync: the constant default is enabled. */
export function lakeEventsSyncEnabled(): boolean {
  return true;
}
