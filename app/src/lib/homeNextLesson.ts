import { findLessonMeta, type ContentIndex } from "@/lib/content";
import type { CourseStateSummary } from "@/lib/courseState";
import type { StoredDailyLessonSelection } from "@/lib/dailyLessonSelection";
import { lessonPurposeLine } from "@/lib/lessonPurpose";

export interface NextLessonInfo {
  readonly id: string;
  readonly purpose: string | null;
  /** Introduced counts all non-New words. labelKnown counts the Known label only. */
  readonly progress: { readonly labelKnown: number; readonly introduced: number; readonly active: number } | null;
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
    progress: state ? { introduced: state.knownCount, labelKnown: state.labelCounts.known, active: state.activeWordCount } : null,
  };
}
