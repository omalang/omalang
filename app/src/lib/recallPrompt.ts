import { teachingCue, type LessonMember } from "./content";
import { displayGloss, GLOSS_VERBATIM_MARK } from "./displayGloss";

/**
 * The meaning lines a recall prompt shows under each other, each as
 * `displayGloss` shows it. A verbatim gloss stays one line, as written.
 */
export function recallPromptLines(
  member: Pick<LessonMember, "en"> & { def?: string; teaching_cue_en?: string }
): string[] {
  const cue = teachingCue(member);
  const lines = cue.startsWith(GLOSS_VERBATIM_MARK) ? [cue] : cue.split(";\n");
  return lines.map(displayGloss).filter(Boolean);
}
