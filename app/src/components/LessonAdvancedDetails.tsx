function metricOrDash(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function LessonAdvancedDetails({
  systemPlacement,
  conceptualPriority,
  pooledFrequency,
  termFrequency,
}: {
  systemPlacement: number | null | undefined;
  conceptualPriority?: number | null;
  pooledFrequency?: number | null;
  termFrequency?: number | null;
}) {
  return (
    <details className="group rounded-2xl border border-(--color-border-hairline) bg-(--color-surface-sunken)">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 text-sm font-extrabold text-(--color-text-dim) [&::-webkit-details-marker]:hidden">
        <span>Advanced</span>
        <span
          aria-hidden
          className="text-(--color-text-faint) transition-transform group-open:rotate-90"
        >
          ›
        </span>
      </summary>
      <div className="flex flex-col gap-2 border-t border-(--color-border-hairline) px-4 py-3">
        <AdvancedMetricRow label="P" name="System placement" value={metricOrDash(systemPlacement)} />
        <AdvancedMetricRow label="C" name="Conceptual priority" value={metricOrDash(conceptualPriority)} />
        <AdvancedMetricRow label="G" name="Pooled frequency" value={metricOrDash(pooledFrequency)} />
        <AdvancedMetricRow label="F" name="Term frequency" value={metricOrDash(termFrequency)} />
      </div>
    </details>
  );
}

function AdvancedMetricRow({ label, name, value }: { label: string; name: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-xs" aria-label={`${name} ${value}`}>
      <span className="flex min-w-0 items-baseline gap-2">
        <span aria-hidden className="w-4 flex-none font-extrabold text-(--color-text-mid)">{label}</span>
        <span aria-hidden className="font-medium text-(--color-text-faint)">{name}</span>
      </span>
      <span aria-hidden className="flex-none font-bold tabular-nums text-(--color-text)">{value}</span>
    </div>
  );
}
