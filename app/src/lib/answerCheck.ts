/**
 * Typed-answer comparison for Learn and Review.
 *
 * Rules:
 *  - Diacritics stay strict (including Finnish and Swedish) except for German
 *    one-way digraphs, missing accents in fr/es/it and a missing Spanish ñ.
 *    The latter earn assisted credit unless the mark distinguishes a word.
 *    Russian ё = е: the same letter both ways.
 *  - Punctuation-free on both sides: leading/trailing punctuation is
 *    stripped before comparing (e.g. a trailing "." typed by habit, or a
 *    dictionary form stored with a stray period, shouldn't fail the match).
 *    Only EDGE punctuation is stripped, not interior punctuation (so a
 *    hyphenated compound stays intact).
 *  - Case: FORGIVING (case-insensitive) by default — phone keyboards
 *    auto-capitalize. The "Forgiving case" setting controls this. Call sites thread the
 *    setting through `caseInsensitive`; the default stays true so existing
 *    callers keep the historical behavior.
 *  - ANY member of the synonym group counts as correct: the canonical
 *    `target` OR any of `syns[]`.
 *  - A card's hidden answers count too, under the same rules.
 *    They are never shown and never the primary form.
 *  - Russian stress: comparisons are always against the BARE member.target
 *    (hard product rule — stress marks are displayed, never typed).
 *
 * The canonical answer + full synonym list are always surfaced by the
 * caller after grading. This module only decides correctness.
 */

import { afterJoinedArticle, isJoinedArticle, straightApostrophes } from "./joinedArticle";
import { proDropMatches, proDropVariants } from "./proDrop";
import { foldYo } from "./yoFold";

// Strip Unicode punctuation/symbols from the start and end of the string
// only (interior punctuation, e.g. hyphens in compounds, is preserved).
// \p{P} = punctuation, \p{S} = symbols (covers ¿¡ etc.); whitespace is
// trimmed as part of the same pass.
const EDGE_PUNCT_RE = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu;

// Ignore only the combining acute stress mark U+0301.
const STRESS_MARK = "\u0301";

/** Normalize one candidate string for comparison: trim edge punctuation
 *  (repeatedly, so "»word.«" fully strips), lowercase only when
 *  `caseInsensitive`. After NFC, remove only U+0301 (the stress mark);
 *  all other diacritics stay strict. */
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

/** The usable hidden answers, non-blank strings only. A missing field (older packs) or a
 *  bad value is []. Exported for exclusion-only callers (distractors); never for display. */
export function validHiddenAnswers(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];
}

/** Every form a typed answer is graded against: the accepted answers, then the hidden ones. */
function allCandidates(target: string, syns: readonly string[], options: TypedAnswerOptions): string[] {
  const hidden = validHiddenAnswers(options.hiddenAnswers);
  return hidden.length > 0 ? [...acceptedAnswers(target, syns), ...hidden] : acceptedAnswers(target, syns);
}

export interface TypedAnswerOptions {
  /** Display-only grammatical marker. The bare lemma remains canonical, but
   * ordinary typing accepts the correctly marked form as an equivalent. A
   * card with lines has one for each line, line 1 first, each tried alone. */
  optionalPrefix?: string | readonly string[] | null;
  /** The course language. Its optional subject pronouns may be left out of
   * the answer where the accepted form shows their verb (lib/proDrop). Added pronouns are rejected. Also enables equivalent apostrophes,
   * German digraphs and fr/es/it soft misses. Omit for legacy checkpoints. */
  language?: string | null;
  /** The card's hidden answers (LessonMember.hidden_answers). Graded like a synonym under
   *  the same per-language rules; never the primary form; never shown. Anything but strings is ignored. */
  hiddenAnswers?: readonly string[] | null;
}

/** The options once for each marker, so no two markers are ever mixed in one comparison. */
type OnePrefixOptions = Omit<TypedAnswerOptions, "optionalPrefix"> & { optionalPrefix?: string | null };
function perPrefix(options: TypedAnswerOptions): OnePrefixOptions[] {
  const prefix = options.optionalPrefix;
  if (prefix === null || prefix === undefined || typeof prefix === "string") return [{ ...options, optionalPrefix: prefix }];
  return (prefix.length > 0 ? prefix : [null]).map((optionalPrefix) => ({ ...options, optionalPrefix }));
}

function typedAnswerComparison(
  input: string,
  target: string,
  syns: readonly string[],
  caseInsensitive: boolean,
  options: OnePrefixOptions
): { candidates: string[]; inputVariants: string[] } {
  const normalizedInput = normalizeTypedAnswer(input, caseInsensitive);
  if (!normalizedInput) return { candidates: [], inputVariants: [] };
  const candidates = allCandidates(target, syns, options);
  const prefix = options.optionalPrefix?.trim();
  const inputVariants = [normalizedInput];
  if (prefix && isJoinedArticle(prefix)) {
    // l'arbre, also with a space after the apostrophe. The article comes off once: nothing is added when nothing is left,
    // or when the rest starts with the article again (l'l'arbre).
    const rest = (value: string): string | null => {
      const left = afterJoinedArticle(value, prefix)?.trimStart();
      return left && afterJoinedArticle(left, prefix) === null ? left : null;
    };
    const bareTarget = rest(target.trim());
    if (bareTarget) candidates.push(bareTarget);
    const bareInput = rest(normalizeTypedAnswer(input, false));
    if (bareInput) inputVariants.push(caseInsensitive ? bareInput.toLowerCase() : bareInput);
  } else if (prefix) {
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

export type TypedAnswerGrade = "exact" | "spelling" | "soft" | "wrong";

/** Each German umlaut or ß may be typed as these digraphs (one way only). */
const GERMAN_DIGRAPHS: Readonly<Record<string, readonly string[]>> = {
  "ä": ["ae"], "ö": ["oe"], "ü": ["ue"], "ß": ["ss"],
  "Ä": ["Ae", "AE"], "Ö": ["Oe", "OE"], "Ü": ["Ue", "UE"], "ẞ": ["SS"],
};

/** `typed` equals `form` with one or more of the form's umlauts or ß typed as digraphs. */
function germanDigraphOnly(typed: string, form: string): boolean {
  if (typed === form) return false;
  let i = 0;
  for (const ch of form) {
    if (typed.startsWith(ch, i)) { i += ch.length; continue; }
    const hit = GERMAN_DIGRAPHS[ch]?.find((d) => typed.startsWith(d, i));
    if (!hit) return false;
    i += hit.length;
  }
  return i === typed.length;
}

/** fr/es/it: a missing accent is a soft miss. */
const SOFT_ACCENT_LANGUAGES = new Set(["fr", "es", "it"]);
/** Grave, acute, circumflex, diaeresis, cedilla (U+0300, U+0301, U+0302, U+0308, U+0327). */
const SOFT_MARKS = new Set([0x300, 0x301, 0x302, 0x308, 0x327]);
/** es only: a missing ñ (U+0303 tilde) is a soft miss too. */
const softMark = (mark: number, language: string): boolean =>
  SOFT_MARKS.has(mark) || (language === "es" && mark === 0x303);
/** Words whose accent changes the word: typed without it, the answer is wrong, not soft. Lowercase NFC. */
const ACCENT_WORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  fr: new Set(["à", "où", "là", "dû", "sûr", "mûr"]),
  es: new Set(["tú", "él", "mí", "sí", "té", "dé", "sé", "más", "aún", "qué", "quién", "quiénes",
    "cuál", "cuáles", "cómo", "dónde", "cuándo", "cuánto", "cuánta", "cuántos", "cuántas", "trabajó", "busqué",
    // ñ: the bare spelling is another common word (ano, una, sueno, sonar, pena, cana, cuna, mono, panal, cano).
    // One mark per entry: the guard rejects ANY difference in a listed word, so a two-mark word would also reject
    // a single missing mark.
    "año", "años", "uña", "uñas", "sueño", "sueña", "sueñas", "sueñan", "soñar", "peña", "peñas",
    "caña", "cañas", "cuña", "cuñas", "moño", "moños", "pañal", "pañales", "caño", "caños"]),
  it: new Set(["è", "sì", "dà", "lì", "là", "né", "sé", "tè", "dì"]),
};

/** `typed` equals `form` except that some accented letters of `form` are typed bare. */
function missingAccentsOnly(typed: string, form: string, language: string): boolean {
  const a = Array.from(typed);
  const b = Array.from(form);
  if (a.length !== b.length || typed === form) return false;
  for (let i = 0; i < b.length; i++) {
    if (a[i] === b[i]) continue;
    const parts = Array.from(b[i].normalize("NFD"));
    if (parts.length !== 2 || !softMark(parts[1].codePointAt(0)!, language) || a[i] !== parts[0]) return false;
  }
  // Every differing character is one BMP code unit on both sides, so form and typed share UTF-16 offsets.
  const words = ACCENT_WORDS[language];
  if (words) {
    for (const match of form.matchAll(/\p{L}+/gu)) {
      const token = match[0];
      const typedToken = typed.slice(match.index, match.index + token.length);
      if (typedToken !== token && words.has(token.toLocaleLowerCase())) return false;
    }
  }
  return true;
}

const GRADES: readonly TypedAnswerGrade[] = ["exact", "spelling", "soft", "wrong"];

/** The best grade any one marker gives. */
function grade(
  input: string, target: string, syns: readonly string[], caseInsensitive: boolean,
  options: TypedAnswerOptions, allowSoft: boolean
): TypedAnswerGrade {
  const grades = perPrefix(options).map((one) => gradeOne(input, target, syns, caseInsensitive, one, allowSoft));
  return GRADES.find((tier) => grades.includes(tier)) ?? "wrong";
}

function gradeOne(
  input: string, target: string, syns: readonly string[], caseInsensitive: boolean,
  options: OnePrefixOptions, allowSoft: boolean
): TypedAnswerGrade {
  const language = options.language ?? "";
  // Apostrophes are swapped only under a language (step 1), so a language-free call stays exactly today's rule.
  // Russian ё = е is equality, so a fold, never a soft miss.
  const fold = !language ? (value: string) => value
    : language === "ru" ? (value: string) => foldYo(straightApostrophes(value)) : straightApostrophes;
  const compared = typedAnswerComparison(input, target, syns, caseInsensitive, options);
  const candidates = compared.candidates.map(fold);
  const inputVariants = compared.inputVariants.map(fold);
  if (candidates.some((candidate) => inputVariants.includes(candidate))) return "exact";
  if (proDropMatches(input, allCandidates(target, syns, options), options.language, (value) =>
    fold(normalizeTypedAnswer(value, caseInsensitive)))) return "exact";
  const pairs = (test: (typed: string, form: string) => boolean) =>
    inputVariants.some((v) => candidates.some((c) => test(v, c)));
  if (language === "de" && pairs(germanDigraphOnly)) return "spelling";
  if (allowSoft && SOFT_ACCENT_LANGUAGES.has(language) &&
    pairs((v, c) => missingAccentsOnly(v, c, language))) return "soft";
  return "wrong";
}

/** Typed verdict with a language-specific accent tier. */
export function gradeTypedAnswer(
  input: string, target: string, syns: readonly string[], caseInsensitive = true,
  options: TypedAnswerOptions = {}
): TypedAnswerGrade {
  return grade(input, target, syns, caseInsensitive, options, true);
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
  return gradeTypedAnswer(input, target, syns, caseInsensitive, options) !== "wrong";
}

/** What an attempt may keep of a hidden variant: the course file's own form as the matcher reads it, case
 *  kept, so one variant is one value under either case setting. Undefined when the record can't hold it. */
export function hiddenVariantEvidence(form: string): string | undefined {
  const value = normalizeTypedAnswer(form, false);
  const bytes = new TextEncoder().encode(value).byteLength;
  return bytes >= 1 && bytes <= 128 && !/[\p{Cc}\u2028\u2029]/u.test(value) ? value : undefined;
}

/** The hidden variant that alone makes a typed answer right, as evidence. A shown form that takes the answer
 *  in any tier wins: then there is none. Never the learner's own text. */
export function matchedHiddenVariant(
  input: string,
  target: string,
  syns: readonly string[],
  caseInsensitive = true,
  options: TypedAnswerOptions = {}
): string | undefined {
  const hidden = validHiddenAnswers(options.hiddenAnswers);
  if (hidden.length === 0) return undefined;
  const shown = { ...options, hiddenAnswers: null };
  if (gradeTypedAnswer(input, target, syns, caseInsensitive, shown) !== "wrong") return undefined;
  // In the synonym slot, as the grader holds them: only the target can shed its own article.
  const grades = hidden.map((form) => gradeTypedAnswer(input, "", [form], caseInsensitive, shown));
  const best = GRADES.find((tier) => tier !== "wrong" && grades.includes(tier));
  return best === undefined ? undefined : hiddenVariantEvidence(hidden[grades.indexOf(best)]);
}

/** Whether the input is the card's PRIMARY form: its target, under the same
 *  normalisation Check uses (NFC, edge punctuation, case by the setting, the
 *  optional marker, an optional subject pronoun left out: the target with its
 *  pronoun left out is the primary too, so it is accepted at once,
 *  PRODROP-GRADING). German digraphs qualify, soft misses need Check.
 *  Typing alone accepts only the primary form. A synonym or other accepted form, even one that
 *  starts with the primary or that the primary starts, is accepted on Check
 *  or Enter. Hidden answers are never primary. Whatever this accepts, checkTypedAnswer accepts too. */
export function typedAnswerIsPrimary(
  input: string,
  target: string,
  caseInsensitive = true,
  options: TypedAnswerOptions = {}
): boolean {
  return grade(input, target, [], caseInsensitive, { ...options, hiddenAnswers: null }, false) !== "wrong";
}

/** Whether a correct typed input could grow into a longer accepted answer. */
export function typedAnswerHasLongerAccepted(
  input: string,
  target: string,
  syns: readonly string[],
  caseInsensitive = true,
  options: TypedAnswerOptions = {}
): boolean {
  return perPrefix(options).some((one) => {
    const { candidates, inputVariants } = typedAnswerComparison(
      input,
      target,
      syns,
      caseInsensitive,
      one
    );
    return inputVariants.some(
      (variant) =>
        candidates.includes(variant) &&
        candidates.some(
          (candidate) =>
            candidate.length > variant.length && candidate.startsWith(variant)
        )
    );
  });
}

/**
 * Hint mechanics: pressing Hint computes the
 * longest prefix of the CURRENT input that is a correct prefix of the
 * target (char-by-char from the start, under the case rule), then returns
 * that correct prefix PLUS the next correct character — the caller sets the
 * input to this value. Always compares against the BARE target (stress
 * marks are never typed), and only the canonical target — synonyms don't
 * participate in hints. Diacritics compare strictly except for Russian ё = е.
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
  // ru: ё = е, so typed е walks along a target's ё; the hint still shows the target's own ё.
  const letter = options.language === "ru" ? foldYo : (value: string) => value;
  const same = (a: string, b: string) =>
    caseInsensitive ? letter(a).toLowerCase() === letter(b).toLowerCase() : letter(a) === letter(b);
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

/** `hintNextInput` with the course language bound (PRODROP-GRADING r6): the typed step calls
 *  `languageHint(lang).hintNextInput(value, hintTarget, caseInsensitive)`, so its Hint still reads only the target it
 *  is given (the marked part of a fragment) while the language's optional pronouns take part. */
export function languageHint(language: string | null | undefined): {
  hintNextInput: (input: string, target: string, caseInsensitive?: boolean) => string;
} {
  return {
    hintNextInput: (input: string, target: string, caseInsensitive = true) =>
      hintNextInput(input, target, caseInsensitive, { language }),
  };
}
