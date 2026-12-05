import type { LessonMember, UsageFrame } from "@/lib/content";

/** Show the register and usage notes for the card's meaning when those fields are present. */

/** Register labels rendered by the client. The default register has no badge. */
const REGISTER_LABELS: Readonly<Record<string, string>> = {
  colloquial: "Colloquial",
  slang: "Slang",
  informal: "Informal",
  vulgar: "Vulgar",
  dialectal: "Dialect",
  archaic: "Archaic",
  obsolete: "Obsolete",
  formal: "Formal",
  literary: "Literary",
  derogatory: "Derogatory",
  offensive: "Offensive",
  humorous: "Humorous",
  poetic: "Poetic",
};

/**
 * Registers strong enough that a learner should know before producing the
 * word, so they show on the prompt side too; the rest show on the reveal.
 */
const STRONG_REGISTERS: ReadonlySet<string> = new Set([
  "slang",
  "vulgar",
  "derogatory",
  "offensive",
  "archaic",
  "obsolete",
]);

export function registerLabel(rg: unknown): string | null {
  return typeof rg === "string" && Object.hasOwn(REGISTER_LABELS, rg) ? REGISTER_LABELS[rg] : null;
}

export function registerVisible(rg: unknown, revealed: boolean): boolean {
  if (!registerLabel(rg)) return false;
  return revealed || STRONG_REGISTERS.has(rg as string);
}

export function RegisterChip({
  member,
  revealed,
}: {
  member: Pick<LessonMember, "rg">;
  revealed: boolean;
}) {
  if (!registerVisible(member.rg, revealed)) return null;
  const label = registerLabel(member.rg)!;
  return (
    <span
      className="rounded-full border border-(--color-border-hairline) px-2.5 py-1 text-[0.6875rem] font-extrabold text-(--color-text-dim)"
      title={`Register: ${label.toLowerCase()} in this meaning`}
    >
      {label}
    </span>
  );
}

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

export function UsageFrameNote({
  member,
  lang,
}: {
  member: Pick<LessonMember, "fr">;
  lang: string;
}) {
  const frames = validUsageFrames(member.fr);
  if (!frames.length) return null;
  return (
    <div className="max-w-xs text-sm" data-usage-frame>
      <p className="mb-1 text-[0.625rem] font-extrabold tracking-[0.14em] text-(--color-text-faint)">USED AS</p>
      <ul className="flex flex-col gap-2">
        {frames.map((frame, index) => (
          <li key={index}>
            <p lang={lang} className="font-extrabold text-(--color-text)">
              {frame.text}
            </p>
            {frame.example && (
              <p lang={lang} className="mt-1 font-medium text-(--color-text-dim)">
                {frame.example}
                {frame.en && <span className="block text-xs text-(--color-text-faint)" lang="en">{frame.en}</span>}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
