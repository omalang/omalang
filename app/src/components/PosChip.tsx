"use client";

/**
 * Part-of-speech chip: "part of speech should
 * always be visible on the cards — it's a perfectly valid hint" —
 * toggleable in /settings ("Show part of speech"), visible by default.
 * Renders nothing when the notion's canonical POS is undetermined or the
 * setting is off. Reads the setting at render time, so a toggle applies
 * from the next card.
 */

import type { LessonMember } from "@/lib/content";
import { getStoredShowPos } from "@/lib/settings";

const POS_LABEL: Record<string, string> = {
  noun: "noun",
  verb: "verb",
  adj: "adjective",
  adv: "adverb",
  num: "numeral",
  pron: "pronoun",
  prep: "preposition",
  conj: "conjunction",
  interj: "interjection",
  phrase: "phrase",
};

/** The chip's words for a canonical POS ("adj" → "adjective"); null when undetermined. */
export function posLabel(npos: string | null | undefined): string | null {
  return npos ? POS_LABEL[npos] ?? npos : null;
}

export function PosChip({ member }: { member: Pick<LessonMember, "npos"> }) {
  const npos = member.npos;
  if (!npos || !getStoredShowPos()) return null;
  return (
    <span className="pos-chip shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-extrabold">
      {posLabel(npos)}
    </span>
  );
}
