import { findLessonMeta, type ContentIndex } from "@/lib/content";
import type { CourseStateSummary } from "@/lib/courseState";
import type { StoredDailyLessonSelection } from "@/lib/dailyLessonSelection";
import { lessonPurposeLine } from "@/lib/lessonPurpose";

export interface NextLessonInfo {
  readonly id: string;
  readonly purpose: string | null;
  /** The lesson's words from the same summary; null when its state is missing. */
  readonly progress: { readonly known: number; readonly active: number } | null;
}

/** The selected lesson's id and authored purpose, or null when it does not resolve. */
export function nextLessonInfo(
  input: {
    index: ContentIndex;
    selection: StoredDailyLessonSelection | null;
    summary: Pick<CourseStateSummary, "language" | "contentVersion" | "byLesson">;
  }
): NextLessonInfo | null {
  if (!input.selection) return null;
  const meta = findLessonMeta(input.index, input.selection.lessonId);
  if (!meta) return null;
  const sameCourse = input.selection.language === input.summary.language
    && input.selection.contentVersion === input.summary.contentVersion;
  const state = sameCourse ? input.summary.byLesson.get(input.selection.lessonId) : undefined;
  return {
    id: input.selection.lessonId,
    purpose: lessonPurposeLine(meta),
    progress: state ? { known: state.knownCount, active: state.activeWordCount } : null,
  };
}
