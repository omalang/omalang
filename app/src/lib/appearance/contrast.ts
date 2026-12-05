/**
 * Colour arithmetic for the appearance audit: WCAG 2 contrast on sRGB hex
 * values, opaque mixes, and the repair that moves a colour just far enough to
 * meet a floor. Pure; no palette lookups.
 */

export type Rgb = readonly [number, number, number];

export function parseHex(hex: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Not a #rrggbb colour: "${hex}"`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex(rgb: Rgb): string {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.floor(c + 0.5))).toString(16).padStart(2, "0")).join("");
}

/** Relative luminance (WCAG 2.x). */
export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio of two opaque colours, unrounded. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The opaque sRGB mix of `base` with `tint` at fraction f (0 = base, 1 = tint). */
export function mix(base: string, tint: string, f: number): string {
  const a = parseHex(base);
  const b = parseHex(tint);
  return toHex([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]);
}

/** A colour with alpha, composited over an opaque ground. */
export function over(ground: string, color: string, alpha: number): string {
  return mix(ground, color, alpha);
}

export const BLACK = "#000000";
export const WHITE = "#ffffff";

/**
 * The least move of `color` away from `against` that reaches `floor` against
 * every colour in `grounds`: an interpolation in sRGB toward black or white,
 * whichever lies further from the grounds, in steps of 1%. Returns the colour
 * unchanged when it already passes, and null when even the extreme fails.
 */
export function repair(color: string, grounds: readonly string[], floor: number): string | null {
  const passes = (c: string) => grounds.every((g) => contrast(c, g) >= floor);
  if (passes(color)) return color;
  const mean = grounds.reduce((sum, g) => sum + luminance(g), 0) / grounds.length;
  // Dark grounds need a lighter colour, light grounds a darker one.
  const extreme = mean < 0.18 ? WHITE : BLACK;
  for (let step = 1; step <= 100; step++) {
    const candidate = mix(color, extreme, step / 100);
    if (passes(candidate)) return candidate;
  }
  return null;
}
