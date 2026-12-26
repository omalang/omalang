/**
 * Skeleton shimmer for lists (design-backlog item 5). Used while lessons /
 * stats are loading on Home, Path, and Library so first paint isn't a bare
 * "Loading…" string. Pure CSS shimmer (no JS), respects the app's existing
 * surface/radius tokens.
 */

export function SkeletonRow({ className = "" }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-2xl bg-(--color-surface) px-4 py-3.5 ${className}`}
    >
      <div className="mb-2 h-4 w-2/3 rounded-full bg-(--color-surface-raised)" />
      <div className="h-3 w-1/3 rounded-full bg-(--color-surface-raised)" />
    </div>
  );
}

export function SkeletonList({ rows = 5 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-label="Loading" aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <SkeletonRow key={i} className={i % 2 === 1 ? "opacity-70" : ""} />
      ))}
    </div>
  );
}

export function SkeletonTile() {
  return (
    <div className="animate-pulse rounded-2xl bg-(--color-surface) px-4 py-4">
      <div className="mb-2 h-3 w-1/2 rounded-full bg-(--color-surface-raised)" />
      <div className="h-6 w-1/3 rounded-full bg-(--color-surface-raised)" />
    </div>
  );
}
