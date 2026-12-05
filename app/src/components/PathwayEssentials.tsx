import { prettifyLibraryTheme, themeLabelFromTitles } from "@/lib/libraryGrouping";
import type { UtilityFamily } from "@/lib/pathwayPreview";

const UTILITY_LABELS: Readonly<Record<UtilityFamily, string>> = {
  quantity_time_measurement: "Quantity, time & measurement",
  high_utility_lexis: "High-utility language",
  grammar_pattern: "Grammar patterns",
  social_convention: "Social conventions",
  clarification_repair: "Clarification & repair",
  discourse_relation: "Connecting ideas",
  stance_emotion: "Stance & emotion",
  communication_language: "Communication language",
  pronunciation_spelling_learning_tool: "Pronunciation & learning tools",
};

/** A theme's label as its lessons' titles carry it ("Greetings & Politeness"), else its key as a title. */
function themeLabel(theme: string, titles: readonly string[] = []): string {
  return themeLabelFromTitles(titles) ?? prettifyLibraryTheme(theme);
}

export function PathwayEssentials({
  themes,
  lessonCount,
  titles = {},
}: {
  themes: Readonly<Record<string, UtilityFamily>>;
  lessonCount: number;
  /** Each theme's lesson titles, which carry its label. */
  titles?: Readonly<Record<string, readonly string[]>>;
}) {
  const entries = Object.entries(themes);
  if (entries.length === 0) return null;

  return (
    <section
      aria-labelledby="pathway-essentials-heading"
      className="overflow-hidden rounded-[24px] border border-(--color-border-hairline) bg-(--color-surface) shadow-sm"
    >
      <div className="flex items-start justify-between gap-4 border-b border-(--color-border-hairline) px-5 py-4">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-(--color-accent-pop)">
            Shared core
          </p>
          <h2
            id="pathway-essentials-heading"
            className="mt-0.5 font-(family-name:--font-display) text-lg font-extrabold"
          >
            Essentials
          </h2>
        </div>
        <span className="shrink-0 rounded-full bg-(--color-surface-raised) px-2.5 py-1 text-xs font-extrabold tabular-nums text-(--color-text-dim)">
          {lessonCount} {lessonCount === 1 ? "lesson" : "lessons"}
        </span>
      </div>
      <ul className="grid gap-px bg-(--color-border-hairline) sm:grid-cols-2">
        {entries.map(([theme, family]) => (
          <li key={theme} className="bg-(--color-surface) px-5 py-3">
            <p className="text-sm font-extrabold text-(--color-text)">
              {themeLabel(theme, titles[theme])}
            </p>
            <p className="mt-0.5 text-[11px] font-semibold text-(--color-text-faint)">
              {UTILITY_LABELS[family]}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
