import { primarySense, type LessonMember } from "./content";
import { displayGloss } from "./displayGloss";
import { cardEnglish } from "./displayOverrides";

type GlossMember = Pick<LessonMember, "nid" | "en"> & { def?: string };

export const MEANING_UNAVAILABLE = "Meaning unavailable.";

/**
 * The meaning a study card shows for a word: its first sense, as the card's
 * meaning line draws it ("you" for sinä, where the notion label reads "you
 * (addressee)"). The See-it card and the session's recap both read it here,
 * so a word keeps one learner-facing meaning from the reveal to the recap.
 */
export function cardGloss(member: Pick<LessonMember, "en"> & { def?: string }): string {
  const selected = primarySense(member);
  return typeof selected === "string" ? displayGloss(selected) : "";
}

/** A recap retains the word even when its selected meaning is unavailable. */
export function recapGloss(member: Pick<LessonMember, "en"> & { def?: string }): string {
  const gloss = cardGloss(member);
  return gloss.trim() ? gloss : MEANING_UNAVAILABLE;
}

const glossKey = (gloss: string) => gloss.trim().toLowerCase();

const labelGloss = (member: GlossMember) =>
  typeof member.en === "string" ? displayGloss(cardEnglish(member)) : "";

/** A label's senses ("hi / hello": hi, hello), to tell one sense worded twice from two senses. */
const labelSenses = (member: GlossMember) => new Set(labelGloss(member).split(" · ").map(glossKey).filter(Boolean));

/** One label names nothing the other does not: the same sense, maybe with a synonym more. */
function sameSense(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  return [...small].every((sense) => large.has(sense));
}

/**
 * The meanings for one list of words (a session's recap): each word's card
 * gloss. Where two different
 * words in the list would read the same and their sense labels name different
 * senses ("that" for että and for tuo), the list keeps those labels ("that
 * (introducing a clause)", "that (demonstrative pronoun)"), so the two stay
 * told apart; nowhere else. Two words for one sense (hei and moro, both "hi ·
 * hello", labelled "hello" and "hi / hello") keep their card gloss.
 * Unavailable meanings receive a status and do not enter disambiguation.
 */
export function recapGlosses(members: readonly GlossMember[]): ReadonlyMap<string, string> {
  const unique = [...new Map(members.map((member) => [member.nid, member])).values()];
  const byGloss = new Map<string, GlossMember[]>();
  const glosses = new Map<string, string>();
  for (const member of unique) {
    const key = glossKey(cardGloss(member));
    if (!key) {
      glosses.set(member.nid, MEANING_UNAVAILABLE);
      continue;
    }
    byGloss.set(key, [...(byGloss.get(key) ?? []), member]);
  }
  for (const group of byGloss.values()) {
    const senses = group.map(labelSenses);
    const apart = senses.some((a, i) => senses.some((b, j) => j > i && !sameSense(a, b)));
    for (const member of group) {
      glosses.set(member.nid, apart ? labelGloss(member) || cardGloss(member) : cardGloss(member));
    }
  }
  return glosses;
}
