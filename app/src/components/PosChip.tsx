"use client";

/**
 * Part-of-speech chip in search and the word lists of the Library, toggleable
 * in /settings ("Show part of speech"), visible by default. Never on a card in
 * learning or reviewing.
 * Renders nothing when the notion's canonical POS is undetermined or the
 * setting is off. Reads the setting at render time, so a toggle applies
 * from the next card.
 */

import { posLabel, type LessonMember } from "@/lib/content";
import { getStoredShowPos } from "@/lib/settings";

export { posLabel };

/** `labels` (the search row of a card with lines) names every part of speech of the card, each once. */
export function PosChip({ member, labels }: { member: Pick<LessonMember, "npos">; labels?: readonly (string | null)[] }) {
  const text = labels
    ? [...new Set(labels.filter(Boolean))].join(" · ")
    : posLabel(member.npos);
  if (!text || !getStoredShowPos()) return null;
  return (
    <span className="pos-chip shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-extrabold">
      {text}
    </span>
  );
}
