import type { LessonMeta } from "@/lib/content";

/** The lesson's authored purpose line, trimmed; null when absent, not a string, or blank. */
export function lessonPurposeLine(meta: Pick<LessonMeta, "purpose">): string | null {
  const purpose = meta.purpose;
  if (typeof purpose !== "string") return null;
  const line = purpose.trim();
  return line ? line : null;
}
