import { readToken, tokenCount, type SectionPayload } from "./section";
import type { SectionProgress } from "./sectionProgress";
import type { KnownLevel } from "@/components/reader/SectionReader";

/**
 * How much of a text the learner already knows.
 *
 * This replaces "% resolved", which was a pipeline metric that leaked into the
 * interface: it measured how good OUR dictionary coverage happened to be for a
 * document, not anything about the reader. A text could be 95% resolved and
 * still unreadable, or 70% and perfectly comfortable. Worse, it looked like a
 * difficulty rating, so it answered a question nobody asked while appearing to
 * answer the one everybody does.
 *
 * Three bands, because "known" alone hides the interesting middle:
 *
 *   KNOWN     marked at KNOWN_LEVEL -- read straight past
 *   LEARNING  marked below it -- met before, still working, including ALMOST
 *   UNSEEN    never marked -- the genuinely new material
 *
 * Counted over TOKENS rather than distinct words, deliberately. A learner
 * experiences a page as a sequence of words, so a common word they know pays
 * off on every occurrence. Counting types instead would make a text of
 * repeated familiar words look as hard as one of many rare ones.
 *
 * Words with no headword (out of pool, or too ambiguous to own) are excluded
 * from the denominator entirely. They cannot be marked, so counting them as
 * unseen would put a floor under the number that no amount of study could
 * lift -- a progress bar that can never fill.
 */

/**
 * The level at which a word counts as known.
 *
 * Named rather than inlined because it moved once already -- 4 became 5 when
 * ALMOST joined the ladder -- and the version that was a bare literal survived
 * that change silently, quietly counting "almost" as "known".
 */
export const KNOWN_LEVEL = 5;

export interface Coverage {
  known: number;
  learning: number;
  unseen: number;
  /** Tokens that can carry a mark. The denominator for all three shares. */
  countable: number;
  knownPercent: number;
  learningPercent: number;
  unseenPercent: number;
}

const EMPTY: Coverage = {
  known: 0,
  learning: 0,
  unseen: 0,
  countable: 0,
  knownPercent: 0,
  learningPercent: 0,
  unseenPercent: 0,
};

/**
 * Percentages that sum to exactly 100 when there is anything to count.
 *
 * Rounding each share independently produces 33/33/33 or 34/33/34, and a
 * three-part bar whose labels do not add up reads as a bug to anyone who
 * checks. The largest share absorbs the remainder, since it is where a
 * one-point adjustment is least visible.
 */
function shares(known: number, learning: number, unseen: number, total: number) {
  if (total <= 0) return { knownPercent: 0, learningPercent: 0, unseenPercent: 0 };
  const knownPercent = Math.round((100 * known) / total);
  const learningPercent = Math.round((100 * learning) / total);
  const unseenPercent = 100 - knownPercent - learningPercent;
  // Only the unseen share can go negative, and only by a point.
  if (unseenPercent >= 0) return { knownPercent, learningPercent, unseenPercent };
  return {
    knownPercent: knownPercent + unseenPercent,
    learningPercent,
    unseenPercent: 0,
  };
}

export function sectionCoverage(
  section: SectionPayload,
  progress: SectionProgress
): Coverage {
  const total = tokenCount(section);
  let known = 0;
  let learning = 0;
  let unseen = 0;

  for (let index = 0; index < total; index += 1) {
    const token = readToken(section, index);
    // No headword means no possible mark; see the note above.
    if (!token.lexical || token.realizationId === null) continue;

    const level: KnownLevel | undefined =
      progress.instance.get(index) ?? progress.lemma.get(token.realizationId);

    if (level === undefined) unseen += 1;
    // 5, not 4. The ladder gained ALMOST at 4 when the word panel was built,
    // pushing KNOWN to 5 -- and "almost" is precisely the state of a word that
    // is NOT yet known, so counting it here would inflate the one number a
    // learner is most likely to trust.
    else if (level >= KNOWN_LEVEL) known += 1;
    else learning += 1;
  }

  const countable = known + learning + unseen;
  return { known, learning, unseen, countable, ...shares(known, learning, unseen, countable) };
}

/**
 * Coverage across a whole document, from each section's own stored progress.
 *
 * Sections keep their marks separately, so a document figure is the sum rather
 * than a stored total -- which also means it cannot drift from the sections it
 * claims to describe.
 */
export function combineCoverage(parts: Coverage[]): Coverage {
  if (parts.length === 0) return EMPTY;
  const known = parts.reduce((sum, part) => sum + part.known, 0);
  const learning = parts.reduce((sum, part) => sum + part.learning, 0);
  const unseen = parts.reduce((sum, part) => sum + part.unseen, 0);
  const countable = known + learning + unseen;
  return { known, learning, unseen, countable, ...shares(known, learning, unseen, countable) };
}
