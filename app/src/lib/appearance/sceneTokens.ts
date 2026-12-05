/**
 * The scene token rule: the 16 colours a drawing may use, derived from a
 * palette's colour roles. It is the design hand-off's rule, value for value
 * (design-fable-v1/tools/build_tokens.py, function `scene`), so a palette
 * added later gets its scenery colours without a hand-set table.
 *
 * Storybook's scene tokens are hand-set in the record and do not follow this
 * rule. sceneTokens.test.ts holds the rule equal to the record for every
 * Retro palette, in both modes.
 */
import type { SceneTokens } from "./tokens";

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hex(c: Rgb): string {
  return "#" + c.map((v) => Math.max(0, Math.min(255, Math.floor(v + 0.5))).toString(16).padStart(2, "0")).join("");
}

/** The opaque sRGB mix of `base` with `x` at fraction f (0 = base, 1 = x). */
function mix(x: string, base: string, f: number): string {
  const a = rgb(x);
  const b = rgb(base);
  return hex([b[0] + (a[0] - b[0]) * f, b[1] + (a[1] - b[1]) * f, b[2] + (a[2] - b[2]) * f]);
}

/** A colour's hue at a given lightness, with at least `minSat` saturation (HLS). */
function tone(color: string, light: number, minSat = 0): string {
  const [r, g, b] = rgb(color).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const range = max - min;
  let h = 0;
  let s = 0;
  if (range !== 0) {
    const l = (max + min) / 2;
    s = l <= 0.5 ? range / (max + min) : range / (2 - max - min);
    const rc = (max - r) / range;
    const gc = (max - g) / range;
    const bc = (max - b) / range;
    h = r === max ? bc - gc : g === max ? 2 + rc - bc : 4 + gc - rc;
    h = (((h / 6) % 1) + 1) % 1;
  }
  const sat = Math.max(s, minSat);
  if (sat === 0) return hex([light * 255, light * 255, light * 255]);
  const m2 = light <= 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const m1 = 2 * light - m2;
  const channel = (hue: number) => {
    const t = ((hue % 1) + 1) % 1;
    if (t < 1 / 6) return m1 + (m2 - m1) * t * 6;
    if (t < 0.5) return m2;
    if (t < 2 / 3) return m1 + (m2 - m1) * (2 / 3 - t) * 6;
    return m1;
  };
  return hex([channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255]);
}

/** The roles the rule reads. */
export type SceneSource = Readonly<
  Record<"bg" | "surface" | "inset" | "text" | "correct" | "warning" | "hint" | "wrong", string>
>;

export function sceneTokens(p: SceneSource, mode: "light" | "dark"): SceneTokens {
  const dark = mode === "dark";
  return {
    sky: p.bg,
    "sky-2": mix(p.text, p.bg, 0.07),
    far: mix(p.hint, p.bg, 0.24),
    mid: mix(p.correct, p.bg, 0.34),
    ground: mix(p.correct, p.bg, 0.13),
    "ground-2": mix(p.warning, p.bg, 0.32),
    water: mix(p.hint, p.bg, 0.4),
    "water-line": p.hint,
    leaf: mix(p.correct, p.bg, 0.8),
    "leaf-2": mix(p.correct, p.bg, 0.52),
    trunk: mix(p.warning, mix(p.text, p.bg, 0.45), 0.35),
    pale: dark ? p.text : p.surface,
    roof: mix(p.text, p.bg, dark ? 0.34 : 0.74),
    warm: dark ? tone(p.wrong, 0.56, 0.58) : tone(p.wrong, 0.44, 0.62),
    glow: dark ? p.warning : tone(p.warning, 0.6, 0.85),
    ink: dark ? p.inset : p.text,
  };
}
