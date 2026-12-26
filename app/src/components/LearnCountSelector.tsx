import { showToast } from "@/lib/toast";
import {
  LEARN_COUNT_OPTIONS,
  getStoredLearnCount,
  setStoredLearnCount,
  type LearnCount,
} from "@/lib/content";

export function selectLearnCount(
  count: LearnCount,
  onChange: (next: LearnCount) => void
): void {
  const write = setStoredLearnCount(count);
  if (!write) {
    onChange(count);
    return;
  }
  void write.then(() => onChange(getStoredLearnCount())).catch(() => {
    showToast({ message: "Couldn’t save the Learn size. Try again." });
  });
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
