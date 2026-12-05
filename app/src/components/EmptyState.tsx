/**
 * Designed empty states (design-backlog item 5).
 *
 * ZeroDue: the "done for now" moment for Home/session-zero-due. Reused by
 * both Home's dashboard and (implicitly) the existing session zero-due
 * screen's visual language — Pulse gradient numeral and a title, with a
 * line under it only when it adds something, and
 * explicitly NO streaks/guilt copy ("3-day streak!", "don't break your
 * streak") per the product's stated stance.
 *
 * NoContent: Library's search-less no-content edge (a language with no
 * lessons at all, or — defensively — a corrupt/empty compiled file).
 */

export function ZeroDueState({
  title = "All caught up",
  subtitle,
}: {
  title?: string;
  subtitle?: string;
}) {
  return (
    <div className="flex w-full flex-col items-center gap-3 rounded-[24px] bg-(--color-surface) px-6 py-10 text-center">
      <div
        aria-hidden
        className="flex h-16 w-16 items-center justify-center rounded-full"
        style={{ background: "var(--color-accent-gradient)" }}
      >
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden>
          <path
            d="m5 12.5 4.5 4.5L19 7"
            stroke="var(--color-on-accent, #fff)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      <p className="font-(family-name:--font-display) text-lg font-extrabold">{title}</p>
      {subtitle && <p className="max-w-xs text-sm font-medium text-(--color-text-dim)">{subtitle}</p>}
    </div>
  );
}

export function LibraryEmptyState() {
  return (
    <div className="flex w-full flex-col items-center gap-3 rounded-[24px] bg-(--color-surface) px-6 py-12 text-center">
      <div
        aria-hidden
        className="flex h-16 w-16 items-center justify-center rounded-2xl bg-(--color-surface-raised)"
      >
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden>
          <path
            d="M5 4.5h4.5A2.5 2.5 0 0 1 12 7v13a2 2 0 0 0-2-1.5H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1Z"
            stroke="var(--color-text-faint)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path
            d="M19 4.5h-4.5A2.5 2.5 0 0 0 12 7v13a2 2 0 0 1 2-1.5h5a1 1 0 0 0 1-1V5.5a1 1 0 0 0-1-1Z"
            stroke="var(--color-text-faint)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      <p className="font-(family-name:--font-display) text-lg font-extrabold">
        No lessons yet
      </p>
      <p className="max-w-xs text-sm font-medium text-(--color-text-dim)">
        No lessons for this language yet. Try another language.
      </p>
    </div>
  );
}
