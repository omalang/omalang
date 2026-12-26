import {
  REVIEW_LENGTH_OPTIONS,
  setStoredReviewCount,
  type ReviewCount,
} from "@/lib/content";

export function selectReviewCount(
  count: ReviewCount,
  onChange: (next: ReviewCount) => void
): void {
  setStoredReviewCount(count);
  onChange(count);
}

/** How many cards a review session will actually contain: the chosen length,
 *  capped by what is genuinely due. "all" (settable from Settings) means every
 *  due card. */
export function reviewSessionSize(
  reviewCount: ReviewCount,
  totalDue: number
): number {
  if (reviewCount === "all") return totalDue;
  return Math.min(reviewCount, totalDue);
}

/**
 * Review session length — the review-side analogue of LearnCountSelector,
 * deliberately built to the same shape so the two rows read as one control
 * family on Home.
 *
 * Offers the four lengths (5/10/15/20). Settings still
 * exposes 40 and "All" against the SAME stored preference; when one of those
 * is active no pill is selected here, which is honest — the button above
 * reports the real count either way.
 */
export function ReviewCountSelector({
  value,
  onChange,
  tone = "default",
  className = "",
}: {
  value: ReviewCount;
  onChange: (next: ReviewCount) => void;
  tone?: "default" | "trail";
  className?: string;
}) {
  const trail = tone === "trail";

  return (
    <div
      role="group"
      aria-label="Reviews per session"
      className={`flex w-fit max-w-full flex-wrap gap-1 rounded-[13px] border p-1 ${
        trail
          ? "border-(--trail-border) bg-(--trail-header)"
          : "chunky-card border-(--color-border-hairline) bg-(--color-surface-raised)"
      } ${className}`}
    >
      {REVIEW_LENGTH_OPTIONS.map((count) => {
        const selected = count === value;
        return (
          <button
            key={count}
            type="button"
            aria-label={`Review ${count} words`}
            aria-pressed={selected}
            onClick={() => selectReviewCount(count, onChange)}
            className={`min-h-[44px] min-w-[44px] rounded-[9px] px-2 text-xs font-extrabold tabular-nums transition-[background,color,box-shadow,transform] active:translate-y-0.5 motion-reduce:active:translate-none ${
              selected
                ? trail
                  ? "bg-(--trail-primary) text-(--trail-on-blue) [box-shadow:0_3px_0_var(--trail-primary-shadow)]"
                  : "bg-(--color-accent) text-(--color-on-accent) shadow-(--shadow-primary)"
                : trail
                  ? "text-(--trail-muted-dark) hover:bg-(--trail-card)"
                  : "text-(--color-text-dim) hover:bg-(--color-surface)"
            }`}
          >
            {count}
          </button>
        );
      })}
    </div>
  );
}
