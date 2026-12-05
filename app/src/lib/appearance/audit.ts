/**
 * The contrast audit over colour roles (reskin spec r4 2.6; plan 11 2.5).
 *
 * Floors: text, status text, accent text, on-fill labels, selection text and
 * disabled labels 4.5:1; meaningful UI edges, fills and the focus mark 3:1.
 * --t-border is a decorative separator and is exempt. Ratios are unrounded.
 *
 * A pair names a foreground role and a ground role. Text never sits on scene
 * art, so every ground here is an opaque role.
 */
import { contrast, over } from "./contrast";

export type Roles = Readonly<Record<string, string>>;

export interface Pair {
  readonly fg: string;
  readonly bg: string;
  readonly floor: 4.5 | 3;
  /** For a see-through fill: the opaque ground it lies over. */
  readonly over?: string;
}

const text = (fg: string, ...grounds: string[]): Pair[] => grounds.map((bg) => ({ fg, bg, floor: 4.5 }));
const ui = (fg: string, ...grounds: string[]): Pair[] => grounds.map((bg) => ({ fg, bg, floor: 3 }));

export const PAIRS: readonly Pair[] = [
  ...text("text", "bg", "surface", "raised", "inset"),
  ...text("text-secondary", "bg", "surface", "raised", "inset"),
  ...text("text-muted", "bg", "surface", "raised", "inset"),
  ...text("accent-text", "bg", "surface", "raised", "inset"),
  ...text("on-accent", "accent"),
  // A label on the wrong-tone button, on the "here" fill and on the checkpoint
  // fill, where a look family draws those in the plain role (Retro does).
  ...text("on-accent", "wrong", "warning", "hint"),
  ...text("correct", "bg", "surface", "correct-bg"),
  ...text("wrong", "bg", "surface", "wrong-bg"),
  ...text("warning", "bg", "surface", "warning-bg"),
  ...text("hint", "bg", "surface", "hint-bg"),
  ...text("disabled", "disabled-bg"),
  ...text("selection-text", "selection-bg"),
  ...text("on-current", "current"),
  ...text("on-current-bg", "current-bg"),
  ...text("on-wrong-fill", "wrong-fill"),
  ...text("on-lake", "lake"),
  ...text("text", "accent-bg", "correct-bg", "wrong-bg", "warning-bg", "hint-bg"),
  // Words on a level highlight (the Reader): the fill lies over the page surface.
  { fg: "text", bg: "level-new", floor: 4.5, over: "surface" },
  { fg: "text", bg: "level-seen", floor: 4.5, over: "surface" },
  { fg: "text", bg: "level-learning", floor: 4.5, over: "surface" },
  { fg: "text", bg: "level-almost", floor: 4.5, over: "surface" },
  ...ui("border-strong", "bg", "surface", "raised"),
  ...ui("focus", "bg", "surface", "raised", "inset"),
  ...ui("accent", "bg", "surface"),
  ...ui("lake", "bg", "surface"),
  ...ui("wrong-fill", "bg", "surface"),
  ...ui("progress", "progress-track"),
  ...ui("chart-1", "surface"),
  ...ui("chart-2", "surface"),
  ...ui("chart-3", "surface"),
  // Not a pair, by design: the amber "current" fill is bright on a pale ground
  // in Storybook light. A component that draws it gives it an edge in --t-text
  // or --t-border-strong, which carries the 3:1, and says the value in words.
];

/** "#rrggbb", or a see-through fill: "rgb(r g b / a)" (the role files) or "rgba(r,g,b,a)" (the record). */
export function parseColor(value: string): { hex: string; alpha: number } {
  const v = value.trim().toLowerCase();
  if (v.startsWith("#")) return { hex: v, alpha: 1 };
  const m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)\s*(?:[\/,]\s*([\d.]+))?\s*\)$/.exec(v);
  if (!m) throw new Error(`Unreadable colour: "${value}"`);
  const hex = "#" + [m[1], m[2], m[3]].map((c) => Number(c).toString(16).padStart(2, "0")).join("");
  return { hex, alpha: m[4] === undefined ? 1 : Number(m[4]) };
}

export interface AuditRow extends Pair {
  readonly ratio: number;
  readonly pass: boolean;
}

/** `roles` maps a role name without the --t- prefix to its value. */
export function auditRoles(roles: Roles): AuditRow[] {
  return PAIRS.map((pair) => {
    const fg = parseColor(roles[pair.fg]);
    const bg = parseColor(roles[pair.bg]);
    const ground = pair.over ? over(parseColor(roles[pair.over]).hex, bg.hex, bg.alpha) : bg.hex;
    const ratio = contrast(fg.hex, ground);
    return { ...pair, ratio, pass: ratio >= pair.floor };
  });
}

export const failures = (rows: readonly AuditRow[]) => rows.filter((row) => !row.pass);

export const describeRow = (row: AuditRow) =>
  `${row.fg} on ${row.bg}${row.over ? ` over ${row.over}` : ""}: ${row.ratio.toFixed(2)} (floor ${row.floor})`;
