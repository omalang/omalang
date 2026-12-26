/**
 * Cloze hint ladder.
 *
 * DESIGN CHOICE: progressive partial reveal, left to right.
 *
 * The three candidates on the table were first letter, length reveal, and
 * progressive partial reveal. Progressive reveal is the SUPERSET of the other
 * two rather than a third option competing with them:
 *
 *   - length is disclosed by the masked skeleton at every rung, so "length
 *     reveal" is what rung 1 already shows; and
 *   - rung 1 reveals exactly the first letter, so "first letter" is rung 1.
 *
 * Picking the superset means the cheaper designs stay available (a caller that
 * only ever asks for level 1 has built a first-letter hint) while a learner who
 * needs more can climb instead of being handed the whole answer.
 *
 * The terminal rung deliberately withholds the FINAL character. For Finnish and
 * Swedish the ending is the inflection, which is the thing the blank is testing;
 * a terminal rung that revealed it would turn every hard card into a free one.
 *
 * EXTENSIBILITY: the ladder is `HINT_LADDER`, a declarative list of reveal
 * strategies indexed by level. Adding a rung, or changing how far a rung
 * reveals, is a data edit — no control flow moves. A future language-specific
 * or morphology-aware ladder can be swapped in behind the same
 * `clozeHint(answer, level)` signature.
 *
 * Separators (spaces, hyphens, apostrophes) are never masked: hiding them
 * discloses nothing useful and makes a multi-word skeleton unreadable.
 */

export const HINT_MASK_CHARACTER = "_";

/** A rung maps the count of maskable characters to how many it reveals. */
export interface ClozeHintRung {
  readonly label: string;
  readonly reveal: (maskable: number) => number;
}

/** Never reveal the final maskable character — that is the inflection. */
function withheldCeiling(maskable: number): number {
  return Math.max(0, maskable - 1);
}

export const HINT_LADDER: readonly ClozeHintRung[] = [
  {
    label: "First letter",
    reveal: (maskable) => Math.min(1, withheldCeiling(maskable)),
  },
  {
    label: "First half",
    reveal: (maskable) =>
      Math.min(Math.max(1, Math.floor(maskable / 2)), withheldCeiling(maskable)),
  },
  {
    label: "All but the ending",
    reveal: withheldCeiling,
  },
];

export const MAX_HINT_LEVEL = HINT_LADDER.length;

export interface ClozeHintState {
  /** 0 means the learner has not asked for a hint. */
  level: number;
  /** Masked rendering of the required answer at this level. */
  text: string;
  /** True when climbing further would reveal nothing more. */
  exhausted: boolean;
}

function isMaskable(scalar: string): boolean {
  return /[\p{L}\p{N}]/u.test(scalar);
}

function revealedCount(maskable: number, level: number): number {
  if (level <= 0 || maskable === 0) return 0;
  const rung = HINT_LADDER[Math.min(level, MAX_HINT_LEVEL) - 1];
  return Math.max(0, Math.min(rung.reveal(maskable), maskable));
}

/**
 * Render the hint for `answer` at `level`.
 *
 * Level 0 returns the fully masked skeleton, which is what the card shows
 * before the learner asks for anything; callers decide whether to display it.
 */
export function clozeHint(answer: string, level: number): ClozeHintState {
  const scalars = Array.from(answer.normalize("NFC").trim());
  const maskable = scalars.filter(isMaskable).length;
  const bounded = Math.max(0, Math.min(Math.trunc(level), MAX_HINT_LEVEL));
  const budget = revealedCount(maskable, bounded);

  let shown = 0;
  const text = scalars
    .map((scalar) => {
      if (!isMaskable(scalar)) return scalar;
      if (shown < budget) {
        shown += 1;
        return scalar;
      }
      return HINT_MASK_CHARACTER;
    })
    .join("");

  return {
    level: bounded,
    text,
    exhausted:
      bounded >= MAX_HINT_LEVEL ||
      revealedCount(maskable, bounded + 1) <= budget,
  };
}

/** The next rung, or the current one when the ladder is exhausted. */
export function nextClozeHint(answer: string, level: number): ClozeHintState {
  const current = clozeHint(answer, level);
  return current.exhausted ? current : clozeHint(answer, current.level + 1);
}

/** Label for the control that requests the next rung. */
export function nextClozeHintLabel(answer: string, level: number): string | null {
  if (clozeHint(answer, level).exhausted) return null;
  return HINT_LADDER[Math.min(level, MAX_HINT_LEVEL - 1)].label;
}
