"use client";

import { useRef, useState } from "react";
import type { LessonMember } from "@/lib/content";
import { validUsageFrames } from "@/lib/usageFrames";
export { validUsageFrame, validUsageFrames } from "@/lib/usageFrames";
import { HelpPanel } from "./HelpPanel";
import { UkrainianTextRuns } from "./UkrainianTextRuns";

/**
 * Register and usage-frame notes on word cards.
 *
 * Both are per MEANING, not per word: the compiler writes them on the lesson
 * member (a notion x realization edge), so "pistää" can be colloquial only in
 * its "put" sense. Absent or unknown values render nothing, so cards look
 * exactly as before until the labels ship.
 */

/** Compiler register vocabulary minus "standard". */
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
  technical: "Technical",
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
            <p lang={lang === "uk" || lang === "ru" ? undefined : lang} className="font-extrabold text-(--color-text)">
              <UkrainianTextRuns text={frame.text} language={lang} />
            </p>
            {frame.example && (
              <p className="mt-1 font-medium text-(--color-text-dim)">
                <span lang={lang}>{frame.example}</span>
                {frame.en && <span className="block text-xs text-(--color-text-faint)" lang="en">{frame.en}</span>}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function usageNotes(member: Pick<LessonMember, "gender_note_en" | "usage_note_en">): string[] {
  return [...new Set([member.gender_note_en, member.usage_note_en]
    .flatMap((note) => typeof note === "string" && note.trim() ? [note.trim()] : []))];
}

/** A card's meta line keeps the note's room only for a word that has one: an empty line takes none. */
export function hasUsageNote(member: Pick<LessonMember, "gender_note_en" | "usage_note_en">): boolean {
  return usageNotes(member).length > 0;
}

export function UsageNoteSlot({ member, revealed }: { member: LessonMember; revealed: boolean }) {
  const notes = revealed ? usageNotes(member) : [];
  return (
    <span className="pointer-events-none inline-flex size-[44px] shrink-0 align-middle" data-usage-note-slot="">
      {notes.length > 0 && <UsageNoteButton key={member.nid} notes={notes} />}
    </span>
  );
}

function UsageNoteButton({ notes }: { notes: string[] }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        ref={button} type="button" aria-label="Usage note" aria-haspopup="dialog" data-usage-note-button=""
        className="pointer-events-auto grid size-[44px] place-items-center rounded-xl text-(--color-text-dim) hover:text-(--color-text) focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--color-accent-pop)"
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); setOpen(true); }}
      >
        <span aria-hidden="true" className="grid size-4 place-items-center rounded-full border text-xs font-bold leading-none">i</span>
      </button>
      {open && <HelpPanel title="Usage note" texts={notes} opener={button} onClose={() => setOpen(false)} data-usage-note="" />}
    </>
  );
}
