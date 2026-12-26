import type { CanonicalForm } from "../lib/content";
import { TargetText } from "./TargetText";

export function FormChips({
  forms,
  lang,
  centered = true,
}: {
  forms: readonly CanonicalForm[];
  lang?: string;
  centered?: boolean;
}) {
  if (forms.length === 0) return null;
  // Inline chips wrap awkwardly on desktop, so the
  // alternate forms stack one above another from `sm:` up. Mobile keeps the
  // inline wrapping row unchanged. The chips are `inline-flex` with no width,
  // so the column needs an explicit cross-axis alignment (`items-center` /
  // `items-start`) — otherwise flex's default `stretch` would blow each chip
  // out to the full container width. `sm:flex-nowrap` guarantees one single
  // column rather than letting a height-constrained parent (GauntletCard's
  // `min-h-[280px]`) wrap the stack into a second column.
  return (
    <div
      className={`flex flex-wrap gap-1.5 sm:flex-col sm:flex-nowrap ${
        centered ? "justify-center sm:items-center" : "sm:items-start"
      }`}
    >
      {forms.map((form, index) => (
        <span
          key={`${form.label}:${form.value}:${index}`}
          className="inline-flex items-baseline gap-1 rounded-xl bg-(--color-surface-raised) px-3 py-1.5 text-sm"
        >
          <span className="text-[11px] font-bold text-(--color-text-faint)">
            {form.label}:
          </span>
          <TargetText
            lang={lang}
            text={form.value}
            className="font-semibold text-(--color-text)"
          />
        </span>
      ))}
    </div>
  );
}
