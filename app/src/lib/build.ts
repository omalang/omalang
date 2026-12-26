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

const FULL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** Words for the first ten updates of a day; 1 is written as the date alone. */
const UPDATE_WORDS = [
  "", "", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
];

const RELEASE_NAME = /^omalang-(?:alpha|dev)-(\d{4})(\d{2})(\d{2})-([1-9]\d*)$/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * The quiet version line: the product, its own package version, and the date
 * and update number read from the release name. Without a well-formed release
 * name and a real calendar date it says "test version". Nothing here reads
 * today's clock; an installed app shows its own package.
 */
export function versionLine(name: string, version: string, release?: string | null): string {
  if (typeof version !== "string" || version.trim() === "") {
    throw new Error("versionLine needs a version");
  }
  const head = `${name} ${version.trim()} · `;
  const match = typeof release === "string" ? RELEASE_NAME.exec(release) : null;
  if (!match) return `${head}test version`;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const update = Number(match[4]);
  if (
    !Number.isSafeInteger(update) || update < 1 ||
    year < 1 || month < 1 || month > 12 ||
    day < 1 || day > daysInMonth(year, month)
  ) {
    return `${head}test version`;
  }
  const date = `${day} ${FULL_MONTHS[month - 1]}`;
  if (update === 1) return `${head}${date}`;
  const updateText = update <= 10 ? `${UPDATE_WORDS[update]} update` : `update ${update}`;
  return `${head}${date}, ${updateText}`;
}
