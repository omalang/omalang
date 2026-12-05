import type { LessonMember } from "../lib/content";
import { cardTargetParts } from "../lib/gender";
import { TargetText } from "./TargetText";

/**
 * Headword with its grammatical article shown as a separate, subordinate word
 * (Swedish "ett namn", German "der Hund"). Display-only: the stored target and
 * every typed comparison stay bare — see lib/gender.ts cardTargetParts.
 *
 * A small horizontal gap keeps the prefix distinct from the headword.
 * The shared baseline aligns the prefix with the larger word. The row can
 * wrap when the card is narrow.
 */
const PREFIX_CLASS =
  "target-text text-[0.68em] font-bold whitespace-nowrap text-(--color-text-dim)";

export function CardTargetText({
  member,
  lang,
  className,
  as: Tag = "span",
}: {
  member: Pick<LessonMember, "target" | "pos" | "npos" | "extras">;
  lang?: string;
  className?: string;
  as?: keyof React.JSX.IntrinsicElements;
}) {
  const target = cardTargetParts(member, lang);
  const prefix = target.article ?? target.infinitiveMarker;
  return (
    <Tag
      lang={lang}
      className={`inline-flex min-w-0 max-w-full flex-wrap items-baseline justify-center gap-x-[0.3em]${
        className ? ` ${className}` : ""
      }`}
    >
      {prefix && (
        <span
          data-card-article={target.article ? "true" : undefined}
          data-card-infinitive-marker={
            target.infinitiveMarker ? "true" : undefined
          }
          className={PREFIX_CLASS}
        >
          {prefix}
        </span>
      )}
      <TargetText
        lang={lang}
        text={target.value}
        className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]"
      />
    </Tag>
  );
}
