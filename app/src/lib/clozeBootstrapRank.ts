import type { ContentIndex } from './content';

/** Path lessons whose first-taught cards are kept for the learner position.
 *  Above the publisher's BOOTSTRAP_LESSONS (200), so r at the boundary is exact. */
export const BOOTSTRAP_RANK_PREFIX = 256;

/**
 * The cards each course path lesson teaches first, for the first `limit`
 * lessons in path order (order, seq, id) over `index.lessons` — the same
 * rank the sentence publisher uses for K (CLOZE-beginner-bootstrap-index
 * spec r2 §2). A card taught earlier is not repeated.
 */
export function pathRankPrefix(index: Pick<ContentIndex, 'lessons'>, limit = BOOTSTRAP_RANK_PREFIX): string[][] {
  const lessons = [...index.lessons].sort((a, b) =>
    a.order - b.order || a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const seen = new Set<string>();
  const prefix: string[][] = [];
  for (const lesson of lessons) {
    const first: string[] = [];
    for (const [nid] of lesson.m) {
      const card = String(nid);
      if (!seen.has(card)) { seen.add(card); first.push(card); }
    }
    if (prefix.length < limit) prefix.push(first);
    else break;
  }
  return prefix;
}

/**
 * Learner position r (spec §2): the largest r such that every card of rank
 * < r is in the membership. The guaranteed prefix, not a completion claim.
 * Equals the prefix length when all of it is known (at or beyond the limit).
 */
/**
 * The highest path rank among the learner's cards, or undefined when any of
 * them lies outside the prefix (its rank is unknown or beyond it). Every
 * eligible sentence has K <= this rank, because K is the max rank of cards
 * the learner must all know.
 */
export function bootstrapMaxRank(prefix: readonly (readonly string[])[], membership: ReadonlySet<string>): number | undefined {
  const rankOf = new Map<string, number>();
  prefix.forEach((cards, rank) => { for (const card of cards) rankOf.set(card, rank); });
  let max = -1;
  for (const card of membership) {
    const rank = rankOf.get(card);
    if (rank === undefined) return undefined;
    if (rank > max) max = rank;
  }
  return max;
}

export function bootstrapRank(prefix: readonly (readonly string[])[], membership: ReadonlySet<string>): number {
  for (let rank = 0; rank < prefix.length; rank++) {
    if (!prefix[rank].every(card => membership.has(card))) return rank;
  }
  return prefix.length;
}
