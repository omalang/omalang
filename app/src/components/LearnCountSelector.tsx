import {
  LEARN_COUNT_OPTIONS,
  setStoredLearnCount,
  type LearnCount,
} from "@/lib/content";

export function selectLearnCount(
  count: LearnCount,
  onChange: (next: LearnCount) => void
): void {
  setStoredLearnCount(count);
  onChange(count);
}

export function LearnCountSelector({
  value,
  onChange,
  tone = "default",
  className = "",
}: {
  value: LearnCount;
  onChange: (next: LearnCount) => void;
  tone?: "default" | "trail";
  className?: string;
}) {
  const trail = tone === "trail";

  return (
    <div
      role="group"
      aria-label="New words per session"
      className={`flex w-fit max-w-full flex-wrap gap-1 rounded-[13px] border p-1 ${
        trail
          ? "border-(--trail-border) bg-(--trail-header)"
          : "chunky-card border-(--color-border-hairline) bg-(--color-surface-raised)"
      } ${className}`}
    >
      {LEARN_COUNT_OPTIONS.map((count) => {
        const selected = count === value;
        return (
          <button
            key={count}
            type="button"
            aria-label={`Learn ${count} new words`}
            aria-pressed={selected}
            onClick={() => selectLearnCount(count, onChange)}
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
