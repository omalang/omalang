/**
 * The card's English side: when the taught term
 * carries an enriched definition, render its senses as stacked lines —
 * sense 1 in the caller's style, senses 2-3 quieter beneath. Def-less
 * cards degrade to the single notion label, byte-identical to the old
 * rendering. Flip cards and typed prompts show the FULL block; MC option
 * grids never use this (they show sense 1 only, via primarySense).
 */

import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import { senseLines, teachingCue, type LessonMember } from "@/lib/content";
import { displayGloss } from "@/lib/displayGloss";
import { cardGloss } from "@/lib/learnerGloss";

export function TeachingCueSide({
  member,
  as: As = "p",
  className,
  id,
}: {
  member: Pick<LessonMember, "en"> & { def?: string; teaching_cue_en?: string };
  as?: "h2" | "p";
  className?: string;
  /** Lets a fragment step's field name the cue in its description (FRAGMENT-TYPING). */
  id?: string;
}) {
  useDisplayOverridesRevision();
  return <As id={id} className={className}>{displayGloss(teachingCue(member))}</As>;
}

export default function EnglishSide({
  member,
  as: As = "p",
  className,
  subClassName = "text-sm font-medium text-(--color-text-dim)",
}: {
  member: Pick<LessonMember, "en"> & { def?: string };
  as?: "h2" | "p";
  className?: string;
  subClassName?: string;
}) {
  useDisplayOverridesRevision();
  const lines = senseLines(member);
  if (lines.length === 1) {
    return <As className={className}>{cardGloss(member)}</As>;
  }
  return (
    <div className="flex flex-col items-center gap-0.5">
      <As className={className}>{cardGloss(member)}</As>
      {lines.slice(1).map((line, i) => (
        <p key={i} className={subClassName}>
          {displayGloss(line)}
        </p>
      ))}
    </div>
  );
}
