"use client";

import type { ReactNode } from "react";

/**
 * Shared surfaces for the reader's library and contents pages.
 *
 * The card look is a system, not a set of one-off styles: a two-pixel border,
 * a generous radius, and a hard offset shadow with no blur. That last part is
 * what gives the cards their weight — a blurred shadow reads as floating glass,
 * a solid offset reads as a physical thing sitting on the page, which is the
 * whole character of the palette.
 *
 * Collected here rather than repeated inline so the two pages cannot drift
 * apart, which is exactly what happened while the reader itself was restyled
 * and these were left behind.
 */

export const CARD =
  "rounded-2xl border-2 border-(--color-border-hairline) bg-(--color-surface) " +
  "shadow-[0_3px_0_color-mix(in_srgb,var(--color-text)_6%,transparent)]";

export const SECTION_LABEL =
  "text-[10px] font-black tracking-[.14em] text-(--color-text-faint)";

/**
 * A spruce treeline along the bottom edge of a surface.
 *
 * Decoration, but load-bearing decoration: it is the one place the forest
 * theme is literal rather than implied, and it marks the surfaces that hold a
 * whole document — the library's empty shelf and a book's header. Kept low
 * opacity and `pointer-events-none` so it never competes with the text above
 * or interferes with a tap.
 */
export function Treeline({ className = "" }: { className?: string }) {
  // A repeating sawtooth of varying heights. Drawn once at a fixed width and
  // stretched, because at this opacity the distortion is invisible and one
  // path is cheaper than tiling.
  const peaks = [
    [-10, 30, 8, 10, 26], [26, 30, 44, 18, 62], [62, 30, 80, 6, 98],
    [98, 30, 116, 16, 134], [134, 30, 152, 8, 170], [170, 30, 188, 18, 206],
    [206, 30, 224, 4, 242], [242, 30, 260, 14, 278], [278, 30, 296, 8, 314],
    [314, 30, 332, 17, 350], [350, 30, 368, 6, 386], [386, 30, 404, 14, 422],
    [422, 30, 440, 8, 458], [458, 30, 476, 18, 494], [494, 30, 512, 4, 530],
    [530, 30, 548, 16, 566], [566, 30, 584, 7, 602], [602, 30, 620, 17, 638],
  ];
  return (
    <svg
      viewBox="0 0 640 30"
      preserveAspectRatio="none"
      aria-hidden
      className={`pointer-events-none absolute inset-x-0 bottom-0 h-7 w-full opacity-10 ${className}`}
      fill="var(--color-accent)"
    >
      {peaks.map(([x1, y1, x2, y2, x3], index) => (
        <path key={index} d={`M${x1} ${y1} L${x2} ${y2} L${x3} ${y1} Z`} />
      ))}
    </svg>
  );
}

/** The language tag beside a title. */
export function LanguageBadge({ lang }: { lang: string }) {
  return (
    <span className="shrink-0 rounded-md bg-[color-mix(in_srgb,var(--color-accent)_10%,transparent)] px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[.08em] text-(--color-accent)">
      {lang}
    </span>
  );
}

/** The primary chunky action button, with its solid dropped shadow. */
export function PrimaryAction({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-(--color-accent) px-6 py-2.5 text-[13px] font-black text-(--color-on-accent) shadow-[0_4px_0_color-mix(in_srgb,var(--color-accent)_55%,black)] ${className}`}
    >
      {children}
    </span>
  );
}
