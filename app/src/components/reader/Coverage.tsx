"use client";

import type { Coverage } from "@/lib/reader/coverage";
import { LEVELS } from "@/lib/reader/theme";

/**
 * The three-band coverage bar: unseen, learning, known.
 *
 * Replaces "% resolved", which described our dictionary rather than the
 * reader. This describes the reader.
 *
 * The bands are ordered known → learning → unseen, so progress fills from the
 * left and the bar grows the way a progress bar is expected to.
 *
 * RESPONSIVE BY MEANING, not by fitting. All three figures show on a wide
 * screen; a narrow one shows only KNOWN, because that is the single number a
 * learner wants at a glance and three shrunken labels in a row is worse than
 * one legible one. The bar itself keeps all three segments at every width --
 * it costs no space and carries the same information without any text.
 */
export function CoverageBar({
  coverage,
  compact = false,
}: {
  coverage: Coverage;
  compact?: boolean;
}) {
  if (coverage.countable === 0) {
    return (
      <div className="text-[11px] font-extrabold text-(--color-text-dim)">
        Not started
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2.5">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--color-text)_8%,transparent)]">
        <div className="flex h-full w-full">
          <div
            style={{
              width: `${coverage.knownPercent}%`,
              background: "var(--reader-known)",
            }}
          />
          <div
            style={{
              width: `${coverage.learningPercent}%`,
              background: LEVELS[3].swatch,
            }}
          />
        </div>
      </div>
      {compact ? (
        <span className="whitespace-nowrap text-[11px] font-black text-(--color-accent)">
          {coverage.knownPercent}% known
        </span>
      ) : (
        <span className="flex shrink-0 items-baseline gap-2 whitespace-nowrap text-[11px] font-black">
          {/* Only the known figure survives to narrow screens; the other two
              are hidden rather than shrunk, because three cramped labels read
              worse than one clear one. */}
          <span className="hidden text-(--color-text-dim) sm:inline">
            {coverage.unseenPercent}% unseen
          </span>
          <span className="hidden text-(--color-text-dim) sm:inline">
            {coverage.learningPercent}% learning
          </span>
          <span className="text-(--color-accent)">
            {coverage.knownPercent}% known
          </span>
        </span>
      )}
    </div>
  );
}
