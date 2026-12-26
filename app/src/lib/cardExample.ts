import type { LessonMember } from "@/lib/content";
import { validUsageFrames } from "@/lib/usageFrames";

export function primaryExample(member: Pick<LessonMember, "fr" | "extras">):
  { text: string; en: string | null; frameIndex: number | null } | null {
  for (const [frameIndex, frame] of validUsageFrames(member.fr).entries()) {
    const text = frame.example?.trim();
    if (text) return { text, en: frame.en?.trim() || null, frameIndex };
  }
  const value = (member.extras as Record<string, unknown> | undefined)?.example;
  return typeof value === "string" && value.trim()
    ? { text: value.trim(), en: null, frameIndex: null } : null;
}

export type CardExample = NonNullable<ReturnType<typeof primaryExample>>;
