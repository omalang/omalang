import type { UsageFrame } from "@/lib/content";

/** A frame is shown only when it is well formed; anything else is ignored. */
export function validUsageFrame(frame: unknown): UsageFrame | null {
  if (!frame || typeof frame !== "object" || Array.isArray(frame)) return null;
  const value = frame as Record<string, unknown>;
  if (typeof value.text !== "string" || !value.text.trim() || value.text.length > 120) return null;
  const optional = (key: string) =>
    typeof value[key] === "string" && (value[key] as string).trim() ? (value[key] as string) : undefined;
  return { text: value.text, example: optional("example"), en: optional("en") };
}

/** Well-formed frames in compiled order (most common first); at most 3 shown. */
export function validUsageFrames(frames: unknown): UsageFrame[] {
  if (!Array.isArray(frames)) return [];
  return frames.map(validUsageFrame).filter((frame): frame is UsageFrame => frame !== null).slice(0, 3);
}
