/**
 * Optional content overlays (beginner, foundations polish, core injections)
 * are absent in every shipped tree, so /pathways paid three 404s on every
 * visit (a11y/perf audit PERF-4). A miss is remembered for the exact content
 * version, so a new tree that ships the file is fetched again.
 */
const KEY = "polku-missing-overlays";

function read(): Record<string, true> {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function overlayKnownMissing(file: string, language: string, contentVersion: string): boolean {
  if (typeof window === "undefined") return false;
  return read()[`${language}:${contentVersion}:${file}`] === true;
}

export function rememberOverlayMissing(file: string, language: string, contentVersion: string): void {
  if (typeof window === "undefined") return;
  try {
    const next = Object.fromEntries(
      Object.entries(read()).filter(([key]) => key.split(":")[1] === contentVersion)
    );
    next[`${language}:${contentVersion}:${file}`] = true;
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Best effort: a blocked store only costs the request.
  }
}
