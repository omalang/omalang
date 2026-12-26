import type { ContentIndex } from "./content";
import { isFullCuratedCourse } from "./lastPathway";
import { teachingKey } from "./teaching";

export interface MarkedWord {
  /** The mark as it was made: the word's key, which Remove mark names. */
  nid: string;
  lemma: string;
}

/**
 * The words marked "already knew", in course order, for Settings' count and the list on /known-words.
 *
 * In the 100-lesson course a mark for a card the course doesn't have is left out. A word's key can be an older
 * number than its own, so a mark is read as a key first and as a number second. The marks themselves stay, so a
 * card that comes back counts again. On any other course every mark is there, the unknown ones last by number.
 */
export function markedWords(known: ReadonlySet<string>, index: ContentIndex): MarkedWord[] {
  const full = isFullCuratedCourse(index);
  const byKey = new Map<string, { lemma: string; rank: number }>();
  const byNumber = new Map<string, { lemma: string; rank: number }>();
  for (const lesson of [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])]) {
    for (const triple of lesson.m) {
      const [nid, lemma] = triple;
      if (byNumber.has(nid)) continue;
      const word = { lemma, rank: byNumber.size };
      byNumber.set(nid, word);
      if (full) byKey.set(teachingKey(index, triple), word);
    }
  }
  return [...known]
    .map((nid) => ({ nid, word: byKey.get(nid) ?? byNumber.get(nid) }))
    .filter(({ word }) => word !== undefined || !full)
    // Course order, never alphabetical: a word sits where the course first teaches it.
    .sort((a, b) => (a.word?.rank ?? Number.MAX_SAFE_INTEGER) - (b.word?.rank ?? Number.MAX_SAFE_INTEGER))
    .map(({ nid, word }) => ({ nid, lemma: word?.lemma ?? nid }));
}
