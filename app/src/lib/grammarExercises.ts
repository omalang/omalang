/**
 * Grammar exercise contracts and grading.
 *
 * Finnish typed transformations grade order-agnostically over approved token
 * multisets, preserving multiplicity, inflection and construction membership.
 * Swedish word order grades against per-instance licensed orders. Distractors
 * are validated at compile time: no normalized duplicates, no syncretic false
 * contrasts, no alternative-correct options.
 */

import {
  assertWordOrderLicensed,
  type ExerciseCapability,
  type GrammarRating,
} from "./grammarContracts";
import { proDropMatches, proDropPartVariants } from "./proDrop";
import { foldYo } from "./yoFold";

export interface GrammarTargetSpan {
  tokenStart: number;
  tokenEnd: number;
  cardId?: string;
}

export interface GrammarExerciseOption {
  optionId: string;
  label: string;
  language?: string;
  cardId?: string;
}

export interface GrammarSurfaceLink {
  surface: string;
  cardId: string;
}

export interface GrammarDistractor {
  optionId: string;
  surface: string;
  lemma?: string;
  cardId?: string;
  rejectionReason: string;
}

export interface GrammarTokenRequirement {
  surface: string;
  lemma: string;
  cardId: string;
  count: number;
}

export type GrammarAnswerContract =
  | { kind: "accepted_surfaces"; acceptedAnswers: string[]; orderAgnostic?: boolean }
  | { kind: "option_ids"; correctOptionIds: string[] }
  | { kind: "feature_label"; featureLabel: string }
  | { kind: "licensed_surface"; stem: string; licensedEndings: string[] }
  | { kind: "joint_answer"; parts: Array<{ span: GrammarTargetSpan; acceptedAnswers: string[] }> }
  | { kind: "token_multiset"; accepted: GrammarTokenRequirement[][] }
  | { kind: "licensed_order"; licensedOrders: string[][]; groupedConstituents?: string[][] }
  | { kind: "verified_output"; acceptedAnswers: string[] };

export interface GrammarExerciseInstance {
  exerciseInstanceId: string;
  language: string;
  capability: ExerciseCapability;
  sentenceId: string;
  sentenceRevisionId: string;
  tested: Array<{ conceptId: string; facetId: string }>;
  targetSpans: GrammarTargetSpan[];
  prompt: { text: string; language?: string; meaningConstraint?: string; gloss?: string; links?: GrammarSurfaceLink[] };
  contract: GrammarAnswerContract;
  options?: GrammarExerciseOption[];
  distractors?: GrammarDistractor[];
  /** Typed item and its non-typed equivalent share one decision. */
  variants?: { typedId: string; nonTypedId: string };
  feedback: {
    explanationRef: { conceptId: string; facetId: string; anchor: string };
    correction?: string;
    links?: GrammarSurfaceLink[];
  };
}

export type GrammarResponse =
  | { kind: "text"; value: string }
  | { kind: "texts"; values: string[] }
  | { kind: "option"; optionId: string }
  | { kind: "order"; tiles: string[] };

export interface GrammarGrade {
  correct: boolean;
  normalized?: string;
  nearMatch: boolean;
  note?: string;
}

const TOKEN_RE = /[\p{L}\p{M}\p{N}]+(?:[-'’\u2010][\p{L}\p{M}\p{N}]+)*/gu;

/**
 * Join each declared grouped constituent inside every licensed order, so a
 * multiword opener stays one tile. A group that is missing from an
 * order is left alone; the release gate rejects that case at compile time.
 */
export function groupedLicensedOrders(
  contract: Extract<GrammarAnswerContract, { kind: "licensed_order" }>
): string[][] {
  const groups = contract.groupedConstituents ?? [];
  return contract.licensedOrders.map((order) => {
    const tiles = [...order];
    for (const group of groups) {
      if (group.length < 2) continue;
      const joined = group.join(" ");
      for (let index = 0; index <= tiles.length - group.length; index++) {
        if (group.every((word, offset) => tiles[index + offset] === word)) {
          tiles.splice(index, group.length, joined);
          break;
        }
      }
    }
    return tiles;
  });
}

/**
 * The tile pool keeps repeated tiles as separate tiles: it holds the maximum
 * multiplicity of each tile across the licensed orders, never a deduplicated
 * set.
 */
export function orderingTilePool(
  contract: Extract<GrammarAnswerContract, { kind: "licensed_order" }>
): string[] {
  const counts = new Map<string, number>();
  for (const order of groupedLicensedOrders(contract)) {
    const perOrder = new Map<string, number>();
    for (const tile of order) perOrder.set(tile, (perOrder.get(tile) ?? 0) + 1);
    for (const [tile, count] of perOrder) {
      counts.set(tile, Math.max(counts.get(tile) ?? 0, count));
    }
  }
  const pool: string[] = [];
  for (const [tile, count] of counts) {
    for (let index = 0; index < count; index++) pool.push(tile);
  }
  return pool;
}

export function normalizeGrammarAnswer(value: string, language: string): string {
  const normalized = value
    .normalize("NFC")
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[.,!?;:]+$/u, "")
    .toLocaleLowerCase(language === "sv" ? "sv" : "fi");
  // Russian ё = е in answers.
  return language === "ru" ? foldYo(normalized) : normalized;
}

export function tokenizeGrammarAnswer(value: string, language?: string): string[] {
  const tokens = (value.normalize("NFC").match(TOKEN_RE) ?? []).map((token) =>
    token.toLocaleLowerCase("fi")
  );
  // Russian ё = е in answers, folded before any sort so multisets compare by the folded token.
  return language === "ru" ? tokens.map(foldYo) : tokens;
}

/** A token multiset as one comparable string: the answer's tokens, sorted. */
function sortedTokens(value: string, language?: string): string {
  return tokenizeGrammarAnswer(value, language).sort().join(" ");
}

function multiset(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

function multisetMatches(left: readonly string[], right: readonly string[]): boolean {
  const a = multiset(left);
  const b = multiset(right);
  if (a.size !== b.size) return false;
  for (const [token, count] of a) {
    if (b.get(token) !== count) return false;
  }
  return true;
}

function nearMatch(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 2) return false;
  const a = Array.from(left);
  const b = Array.from(right);
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) table[i][0] = i;
  for (let j = 0; j <= b.length; j++) table[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      table[i][j] = Math.min(
        table[i - 1][j] + 1,
        table[i][j - 1] + 1,
        table[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return table[a.length][b.length] <= 1;
}

export function gradeGrammarExercise(
  instance: GrammarExerciseInstance,
  response: GrammarResponse
): GrammarGrade {
  const language = instance.language;
  switch (instance.contract.kind) {
    case "accepted_surfaces":
    case "verified_output": {
      if (response.kind !== "text") return { correct: false, nearMatch: false };
      return gradeSurface(instance, response.value);
    }
    case "feature_label": {
      if (response.kind !== "text") return { correct: false, nearMatch: false };
      const correct = normalizeGrammarAnswer(response.value, language) === normalizeGrammarAnswer(instance.contract.featureLabel, language);
      return { correct, nearMatch: false };
    }
    case "licensed_surface": {
      if (response.kind !== "text") return { correct: false, nearMatch: false };
      const { stem, licensedEndings } = instance.contract;
      const licenses = licensedEndings.map(
        (ending) => normalizeGrammarAnswer(`${stem}${ending}`, language)
      );
      const value = normalizeGrammarAnswer(response.value, language);
      return { correct: licenses.includes(value), normalized: value, nearMatch: licenses.some((license) => nearMatch(license, value)) };
    }
    case "option_ids": {
      if (response.kind !== "option") return { correct: false, nearMatch: false };
      return { correct: instance.contract.correctOptionIds.includes(response.optionId), nearMatch: false };
    }
    case "joint_answer": {
      if (response.kind !== "texts") return { correct: false, nearMatch: false };
      if (response.values.length !== instance.contract.parts.length) {
        return { correct: false, nearMatch: false };
      }
      const correct = instance.contract.parts.every((part, index) =>
        part.acceptedAnswers.some(
          (answer) =>
            normalizeGrammarAnswer(answer, language) ===
            normalizeGrammarAnswer(response.values[index] ?? "", language)
        ) ||
        // Optional subject pronouns (PRODROP-GRADING): a no-op for a one-word part.
        proDropMatches(response.values[index] ?? "", part.acceptedAnswers, language, (value) =>
          normalizeGrammarAnswer(value, language)
        )
      );
      return { correct: correct || jointProDrop(instance.contract.parts, response.values, language), nearMatch: false, note: "joint" };
    }
    case "token_multiset": {
      if (response.kind !== "text") return { correct: false, nearMatch: false };
      const tokens = tokenizeGrammarAnswer(response.value, language);
      if (!tokens.length) return { correct: false, nearMatch: false };
      for (const accepted of instance.contract.accepted) {
        const required = accepted.flatMap((requirement) =>
          Array.from({ length: requirement.count }, () => {
            const surface = requirement.surface.toLocaleLowerCase("fi");
            return language === "ru" ? foldYo(surface) : surface;
          })
        );
        if (multisetMatches(tokens, required)) {
          return { correct: true, nearMatch: false, normalized: tokens.join(" ") };
        }
      }
      // Optional subject pronouns (PRODROP-GRADING), order-free as this contract is.
      const requiredTexts = instance.contract.accepted.map((accepted) =>
        accepted.flatMap((requirement) => Array.from({ length: requirement.count }, () => requirement.surface)).join(" ")
      );
      if (proDropMatches(response.value, requiredTexts, language, (value) => sortedTokens(value, language), "free")) {
        return { correct: true, nearMatch: false, normalized: tokens.join(" ") };
      }
      return { correct: false, nearMatch: false, normalized: tokens.join(" ") };
    }
    case "licensed_order": {
      assertWordOrderLicensed(language);
      if (response.kind !== "order") return { correct: false, nearMatch: false };
      const orders = groupedLicensedOrders(instance.contract);
      const matches = orders.some(
        (order) => order.length === response.tiles.length && order.every((tile, index) => tile === response.tiles[index])
      );
      return { correct: matches, nearMatch: false };
    }
    default: {
      const exhaustive: never = instance.contract;
      return { correct: false, nearMatch: false, note: String(exhaustive) };
    }
  }
}

/**
 * Linked blanks with pronouns left out (PRODROP-GRADING r3, B3; r4: several at once). The complete authored sentence
 * licenses each omission: the parts, in span order and with no gap between their spans, joined into one sentence
 * (every combination of the parts' accepted answers). The answer is correct when, part by part, it equals that
 * sentence with one or more of its droppable pronouns left out (lib/proDrop `proDropPartVariants`: the pronoun's
 * agreeing finite verb stands in the same clause, in its own part or another). Each part is compared on its own, so
 * a pronoun can never be added to a blank or moved into another one, and an all-empty answer never matches.
 */
function jointProDrop(
  parts: Extract<GrammarAnswerContract, { kind: "joint_answer" }>["parts"],
  values: readonly string[],
  language: string
): boolean {
  const normalize = (value: string) => normalizeGrammarAnswer(value, language);
  const order = parts.map((part, index) => ({ part, value: values[index] ?? "" }))
    .sort((a, b) => a.part.span.tokenStart - b.part.span.tokenStart);
  if (order.every(({ value }) => normalize(value) === "")) return false;
  for (let index = 1; index < order.length; index++) {
    if (order[index - 1].part.span.tokenEnd !== order[index].part.span.tokenStart) return false;
  }
  let sentences: string[][] = [[]];
  for (const { part } of order) {
    sentences = sentences.flatMap((words) => part.acceptedAnswers.map((answer) => [...words, answer]));
  }
  return sentences.some((sentence) =>
    proDropPartVariants(sentence, language).some((variant) =>
      variant.every((text, index) => normalize(text) === normalize(order[index].value))
    )
  );
}

function gradeSurface(instance: GrammarExerciseInstance, value: string): GrammarGrade {
  const language = instance.language;
  const accepted = instance.contract.kind === "accepted_surfaces" || instance.contract.kind === "verified_output"
    ? instance.contract.acceptedAnswers
    : [];
  const normalized = normalizeGrammarAnswer(value, language);
  const correct =
    accepted.some((answer) => normalizeGrammarAnswer(answer, language) === normalized) ||
    // Optional subject pronouns (PRODROP-GRADING): correct, so never a near match.
    proDropMatches(value, accepted, language, (answer) => normalizeGrammarAnswer(answer, language));
  return {
    correct,
    normalized,
    nearMatch: !correct && accepted.some((answer) => nearMatch(normalizeGrammarAnswer(answer, language), normalized)),
  };
}

export interface DistractorValidationInput {
  acceptedAnswers: readonly string[];
  distractors: readonly GrammarDistractor[];
  /** Attested forms for the linked lemma; a claimed form outside this set is invalid. */
  attestedForms: ReadonlySet<string>;
  targetLemma: string;
  language: string;
}

export function validateDistractors(input: DistractorValidationInput): string[] {
  const errors: string[] = [];
  const normalizedAccepted = input.acceptedAnswers.map((answer) =>
    normalizeGrammarAnswer(answer, input.language)
  );
  const seen = new Set<string>();
  for (const distractor of input.distractors) {
    const normalized = normalizeGrammarAnswer(distractor.surface, input.language);
    if (normalizedAccepted.includes(normalized)) {
      errors.push(`${distractor.optionId}: distractor duplicates an accepted answer`);
    }
    if (seen.has(normalized)) {
      errors.push(`${distractor.optionId}: duplicate distractor option`);
    }
    seen.add(normalized);
    if (!distractor.rejectionReason) {
      errors.push(`${distractor.optionId}: missing typed rejection reason`);
    }
    if (distractor.lemma === undefined) {
      errors.push(`${distractor.optionId}: distractor needs a lemma to prove the contrast`);
    } else if (distractor.lemma !== input.targetLemma) {
      errors.push(`${distractor.optionId}: distractor is not a same-lemma contrast`);
    }
    if (!input.attestedForms.has(distractor.surface)) {
      errors.push(`${distractor.optionId}: distractor is not an attested form`);
    }
  }
  return errors;
}

export interface RatingOverrideInput {
  derived: GrammarRating;
  learner: GrammarRating | null;
}

export function resolveRatingOverride(input: RatingOverrideInput): {
  applied: GrammarRating;
  source: "derived" | "learner";
  override: boolean;
} {
  if (input.learner) {
    return { applied: input.learner, source: "learner", override: input.learner !== input.derived };
  }
  return { applied: input.derived, source: "derived", override: false };
}

export interface ExplanationLink {
  conceptId: string;
  facetId: string;
  anchor: string;
  href: string;
}

export function explanationLinkFor(
  instance: GrammarExerciseInstance
): ExplanationLink {
  const ref = instance.feedback.explanationRef;
  return {
    ...ref,
    href: `/grammar/concepts/${encodeURIComponent(ref.conceptId)}#${ref.anchor}`,
  };
}
