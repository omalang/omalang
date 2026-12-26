/**
 * The card's English side (term-first): when the taught term
 * carries an enriched definition, render its senses as stacked lines —
 * sense 1 in the caller's style, senses 2-3 quieter beneath. Def-less
 * cards degrade to the single notion label, byte-identical to the old
 * rendering. Flip cards and typed prompts show the FULL block; MC option
 * grids never use this (they show sense 1 only, via primarySense). A card with
 * lines (one card per word) shows its lines, without labels, in every place here but
 * ChoiceMeaningSide.
 */

import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import { CardLines } from "@/components/CardLines";
import { cardLines, choiceMeaning, senseLines, teachingCue, type LessonMember } from "@/lib/content";
import { displayGloss } from "@/lib/displayGloss";
import { englishLineMarks, englishMarks } from "@/lib/englishMarkers";
import { MarkedText } from "@/components/MarkedEnglish";
import { cardGloss } from "@/lib/learnerGloss";
import { recallPromptLines } from "@/lib/recallPrompt";

type CueMember = Pick<LessonMember, "en" | "target"> & Partial<LessonMember>;

/** The prompt from English. A card shows all its meaning lines, without any form of the word. */
export function TeachingCueSide({
  member,
  lang,
  as: As = "p",
  className,
  id,
}: {
  member: CueMember;
  lang?: string;
  as?: "h2" | "p";
  className?: string;
  /** Lets a fragment step's field name the cue in its description (FRAGMENT-TYPING). */
  id?: string;
}) {
  useDisplayOverridesRevision();
  const lined = cardLines(member, lang);
  const meanings = recallPromptLines(member);
  const cueLines = lined ?? (meanings.length > 1 ? meanings.map((text) => ({ label: null, text })) : null);
  if (cueLines) {
    return <CardLines lines={cueLines} marks={englishLineMarks(member, cueLines, lang)} lang={lang} as={As === "h2" ? "h2" : "div"} id={id} className={className} labels={false} lineClassName="text-[0.7em]" />;
  }
  const cue = displayGloss(teachingCue(member));
  return <As id={id} className={className}><MarkedText text={cue} marks={englishMarks(member, 0, cue, lang)} /></As>;
}

/** The meaning in a multiple choice (and the article question): line 1 only for a card with lines. */
export function ChoiceMeaningSide({ member, lang, as: As = "p", className, id }: {
  member: Pick<LessonMember, "en"> & Partial<LessonMember>;
  lang?: string;
  as?: "h2" | "p";
  className?: string;
  id?: string;
}) {
  useDisplayOverridesRevision();
  const shown = displayGloss(choiceMeaning(member));
  return <As id={id} className={className}><MarkedText text={shown} marks={englishMarks(member, 0, shown, lang)} /></As>;
}

/** The English on the back of a card, so a card with lines shows the word as each line writes it, under that line. */
export default function EnglishSide({
  member,
  lang,
  as: As = "p",
  className,
  subClassName = "text-sm font-medium text-(--color-text-dim)",
}: {
  member: CueMember;
  lang?: string;
  as?: "h2" | "p";
  className?: string;
  subClassName?: string;
}) {
  useDisplayOverridesRevision();
  const lined = cardLines(member, lang);
  if (lined) {
    return <CardLines lines={lined} marks={englishLineMarks(member, lined, lang)} lang={lang} showForms formsBelow="answer" formClassName={`${className ?? ""} text-xs!`} className="flex flex-col items-center gap-0.5" labels={false} lineClassName={className} />;
  }
  const lines = senseLines(member);
  const gloss = cardGloss(member);
  if (lines.length === 1) {
    return <As className={className}><MarkedText text={gloss} marks={englishMarks(member, 0, gloss, lang)} /></As>;
  }
  return (
    <div className="flex flex-col items-center gap-0.5">
      <As className={className}><MarkedText text={gloss} marks={englishMarks(member, 0, gloss, lang)} /></As>
      {lines.slice(1).map((line, i) => {
        const shown = displayGloss(line);
        return (
          <p key={i} className={subClassName}>
            <MarkedText text={shown} marks={englishMarks(member, i + 1, shown, lang)} />
          </p>
        );
      })}
    </div>
  );
}
