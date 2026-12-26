import type { LessonMember } from "../lib/content";
import { shownQuestion } from "../lib/content";
import { cardTargetParts } from "../lib/gender";
import { isJoinedArticle } from "../lib/joinedArticle";
import { TargetText } from "./TargetText";

/**
 * Headword with its grammatical article shown as a separate, subordinate word
 * (Swedish "ett namn", German "der Hund"). Display-only: the stored target and
 * every typed comparison stay bare — see lib/gender.ts cardTargetParts.
 *
 * Keep the article and noun on one baseline with enough space to read as two words.
 */
const PREFIX_CLASS =
  "target-text text-[0.68em] font-bold whitespace-nowrap text-(--color-text-dim)";

export function CardTargetText({
  member,
  lang,
  className,
  as: Tag = "span",
}: {
  member: Pick<LessonMember, "target" | "pos" | "npos" | "extras"> & Partial<Pick<LessonMember, "nid">>;
  lang?: string;
  className?: string;
  as?: keyof React.JSX.IntrinsicElements;
}) {
  const target = cardTargetParts(member, lang);
  const prefix = target.article ?? target.infinitiveMarker;
  const value = shownQuestion(target.value, { language: lang, id: member.nid, bare: member.target });
  // "l'arbre" is one text: no gap, no line break after the article, and a second line starts under the whole.
  const joined = prefix !== null && isJoinedArticle(prefix);
  return (
    <Tag
      lang={lang}
      className={`${joined ? "inline-block max-w-full text-center" : "inline-flex min-w-0 max-w-full flex-wrap items-baseline justify-center gap-x-[0.3em]"}${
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
        text={value}
        className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]"
      />
    </Tag>
  );
}
