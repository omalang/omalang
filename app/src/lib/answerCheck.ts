/**
 * Typed-answer comparison for the typed exercises.
 *
 * Rules (owner's spec):
 *  - Diacritics-STRICT: no stripping/folding of diacritics. "ä" must not
 *  match "a" — Swedish/Finnish vowel distinctions are meaning-bearing, so
 *  this is intentionally stricter than a typical fuzzy-match typed mode.
 *  This holds in BOTH case modes (ё vs е matters, always).
 *  - Punctuation-free on both sides: leading/trailing punctuation is
 *  stripped before comparing (e.g. a trailing "." typed by habit, or a
 *  dictionary form stored with a stray period, shouldn't fail the match).
 *  Only EDGE punctuation is stripped, not interior punctuation (so a
 *  hyphenated compound stays intact).
 *  - Case: FORGIVING (case-insensitive) by default — phone keyboards
 *  auto-capitalize — but user-toggleable. Call sites thread the
 *  setting through `caseInsensitive`; the default stays true so existing
 *  callers keep the historical behavior.
 *  - ANY member of the synonym group counts as correct: the canonical
 *  `target` OR any of `syns[]`.
 *  - Russian stress: comparisons are always against the BARE member.target
 *  (hard product rule — stress marks are displayed, never typed).
 *
 * The canonical answer + full synonym list are always surfaced by the
 * caller after grading (pass/fail), per spec — this module only decides
 * correctness, it doesn't own the "show the answer" UI.
 */

import { proDropMatches, proDropVariants } from "./proDrop";

// Strip Unicode punctuation/symbols from the start and end of the string
// only (interior punctuation, e.g. hyphens in compounds, is preserved).
// \p{P} = punctuation, \p{S} = symbols (covers ¿¡ etc.); whitespace is
// trimmed as part of the same pass.
const EDGE_PUNCT_RE = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu;

// §4.8: ignore only the combining acute stress mark U+0301.
const STRESS_MARK = "\u0301";

/**
 * Normalize one candidate string for comparison: trim edge punctuation
 *  (repeatedly, so "»word.«" fully strips), lowercase only when
 *  `caseInsensitive`. After NFC, remove only U+0301 (the stress mark);
 *  all other diacritics stay strict.
 */
export function normalizeTypedAnswer(raw: string, caseInsensitive = true): string {
  // NFC first: some keyboards emit decomposed
  // sequences (a + combining diaeresis) that are visually identical to the
  // precomposed ä but fail string equality. Unicode normalization is not
  // diacritic folding — ä still never matches a.
  const stripped = raw
    .normalize("NFC")
    .replaceAll(STRESS_MARK, "")
    .trim()
    .replace(EDGE_PUNCT_RE, "");
  return caseInsensitive ? stripped.toLowerCase() : stripped;
}

/** All strings that count as a correct typed answer for this term: the
 *  canonical target plus every synonym. */
export function acceptedAnswers(target: string, syns: readonly string[]): string[] {
  return [target, ...syns];
}

export interface TypedAnswerOptions {
  /** Display-only grammatical marker. The bare lemma remains canonical, but
   * ordinary typing accepts the correctly marked form as an equivalent. */
  optionalPrefix?: string | null;
  /** The course language. Its optional subject pronouns may be left out of
   * the answer where the accepted form shows their verb (lib/proDrop, owner
   * ruling PRODROP-GRADING); one the answer adds is not accepted. A language
   * without a pronoun table, or none given, grades as before. */
  language?: string | null;
}

function typedAnswerComparison(
  input: string,
  target: string,
  syns: readonly string[],
  caseInsensitive: boolean,
  options: TypedAnswerOptions
): { candidates: string[]; inputVariants: string[] } {
  const normalizedInput = normalizeTypedAnswer(input, caseInsensitive);
  if (!normalizedInput) return { candidates: [], inputVariants: [] };
  const candidates = acceptedAnswers(target, syns);
  const prefix = options.optionalPrefix?.trim();
  const inputVariants = [normalizedInput];
  if (prefix) {
    const normalizedTarget = normalizeTypedAnswer(target, caseInsensitive);
    const normalizedPrefix = normalizeTypedAnswer(prefix, true);
    if (normalizedTarget.toLocaleLowerCase().startsWith(`${normalizedPrefix} `)) {
      candidates.push(target.trim().slice(prefix.length).trimStart());
    }
    const preservedInput = normalizeTypedAnswer(input, false);
    if (
      preservedInput
        .toLocaleLowerCase()
        .startsWith(`${normalizedPrefix.toLocaleLowerCase()} `)
    ) {
      inputVariants.push(
        normalizeTypedAnswer(
          preservedInput.slice(prefix.length).trimStart(),
          caseInsensitive
        )
      );
    }
  }
  return {
    candidates: candidates.map((candidate) =>
      normalizeTypedAnswer(candidate, caseInsensitive)
    ),
    inputVariants,
  };
}

/** Check a raw typed input against a term's canonical target + synonyms.
 *  `caseInsensitive` comes from the "Forgiving case" setting (default ON). */
export function checkTypedAnswer(
  input: string,
  target: string,
  syns: readonly string[],
  caseInsensitive = true,
  options: TypedAnswerOptions = {}
): boolean {
  const { candidates, inputVariants } = typedAnswerComparison(
    input,
    target,
    syns,
    caseInsensitive,
    options
  );
  if (candidates.some((candidate) => inputVariants.includes(candidate))) return true;
  // Optional subject pronouns: the one shared
  // rule, under this module's own normalisation.
  return proDropMatches(input, acceptedAnswers(target, syns), options.language, (value) =>
    normalizeTypedAnswer(value, caseInsensitive)
  );
}

/**
 * Whether the input is the card's PRIMARY form: its target, under the same
 *  normalisation Check uses (NFC, edge punctuation, case by the setting, the
 *  optional marker, an optional subject pronoun left out: the target with its
 *  pronoun left out is the primary too, so it is accepted at once,
 *  PRODROP-GRADING). Only the primary is accepted by typing alone: a synonym or any other accepted form, even one that
 *  starts with the primary or that the primary starts, is accepted on Check
 *  or Enter. Whatever this accepts, checkTypedAnswer accepts too.
 */
export function typedAnswerIsPrimary(
  input: string,
  target: string,
  caseInsensitive = true,
  options: TypedAnswerOptions = {}
): boolean {
  return checkTypedAnswer(input, target, [], caseInsensitive, options);
}

/** Whether a correct typed input could grow into a longer accepted answer. */
export function typedAnswerHasLongerAccepted(
  input: string,
  target: string,
  syns: readonly string[],
  caseInsensitive = true,
  options: TypedAnswerOptions = {}
): boolean {
  const { candidates, inputVariants } = typedAnswerComparison(
    input,
    target,
    syns,
    caseInsensitive,
    options
  );
  return inputVariants.some(
    (variant) =>
      candidates.includes(variant) &&
      candidates.some(
        (candidate) =>
          candidate.length > variant.length && candidate.startsWith(variant)
      )
  );
}

/**
 * Hint mechanics: pressing Hint computes the
 * longest prefix of the CURRENT input that is a correct prefix of the
 * target (char-by-char from the start, under the case rule), then returns
 * that correct prefix PLUS the next correct character — the caller sets the
 * input to this value. Always compares against the BARE target (stress
 * marks are never typed), and only the canonical target — synonyms don't
 * participate in hints. Diacritics compare strictly in both case modes.
 * With a `language` that has optional subject pronouns (PRODROP-GRADING), each
 * form of the target with some of its pronouns left out takes part too: the
 * hint follows the form the input has gone furthest along ("Olen" -> "Olen "
 * for "Minä olen Riitta."; "Arvaan, että sinä o" -> "Arvaan, että sinä ol"
 * for "Minä arvaan, että sinä olet valmis.", keeping the pronoun the learner
 * kept), the target itself, then fewer pronouns left out, on a tie.
 */
export function hintNextInput(
  input: string,
  target: string,
  caseInsensitive = true,
  options: Pick<TypedAnswerOptions, "language"> = {}
): string {
  const inp = input.normalize("NFC").replaceAll(STRESS_MARK, "");
  const same = (a: string, b: string) =>
    caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
  let best = { tgt: "", matched: -1 };
  for (const form of [target, ...proDropVariants(target, options.language)]) {
    const tgt = form.normalize("NFC").replaceAll(STRESS_MARK, "");
    let matched = 0;
    const max = Math.min(inp.length, tgt.length);
    while (matched < max && same(inp[matched], tgt[matched])) matched++;
    if (matched > best.matched) best = { tgt, matched };
  }
  // Correct prefix in the TARGET's own casing + the next correct character.
  return best.tgt.slice(0, Math.min(best.matched + 1, best.tgt.length));
}

/**
 * `hintNextInput` with the course language bound (PRODROP-GRADING r6): the typed step calls
 *  `languageHint(lang).hintNextInput(value, hintTarget, caseInsensitive)`, so its Hint still reads only the target it
 *  is given while the language's optional pronouns take part (D18).
 */
export function languageHint(language: string | null | undefined): {
  hintNextInput: (input: string, target: string, caseInsensitive?: boolean) => string;
} {
  return {
    hintNextInput: (input: string, target: string, caseInsensitive = true) =>
      hintNextInput(input, target, caseInsensitive, { language }),
  };
}
