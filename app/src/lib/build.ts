/**
 * This build's identity: the commit it was
 * built from and when. Settings shows it and reports carry it, so a tester's
 * report names the exact build they saw. Set by next.config.ts at build time.
 */
export const BUILD_COMMIT: string = process.env.NEXT_PUBLIC_BUILD_COMMIT || "dev";
export const BUILD_TIME: string = process.env.NEXT_PUBLIC_BUILD_TIME || "";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "6884dc2 · 27 Sep 2026": the date in UTC and a fixed month table, so every
 *  tester's screen and report read the same. */
export function buildLabel(commit: string = BUILD_COMMIT, time: string = BUILD_TIME): string {
  const at = new Date(time);
  if (!Number.isFinite(at.getTime())) return commit;
  return `${commit} · ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}
