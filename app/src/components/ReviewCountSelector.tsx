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
 * Offers lengths of 5, 10, 15 and 20. Settings can also select 40 or All
 * using the same preference. Neither selects a pill here, and the button
 * above still reports the actual count.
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
            className={`min-h-[44px] min-w-[44px] rounded-[9px] px-2 text-xs font-extrabold tabular-nums transition-[background,color,box-shadow,transform] active:translate-y-0.5 ${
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
