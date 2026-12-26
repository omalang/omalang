/**
 * The production of one Pattern example pair, the shared content and app contract.
 *
 * A `guided-pack.v1` Pattern pair (its first example and every bank pair) may carry `production`: the one contiguous
 * span of the line the learner produces, every surface accepted for it, and, where typing the span is unsafe, an
 * authored choice (with an optional authored frame that shows the same distinction without the answer). App
 * validates it here with stable codes. Only a marked pack activates the drawn line's production (guidedPack.ts).
 * An unmarked pack drops validated productions and uses the item's separate fragment. When that fragment is itself a
 * whole example, unmarked v1 waits and unmarked v2 plays the two flips only (guidedFragmentSignoff.ts).
 *
 * Offsets are UTF-16 code units of the NFC text. Grading is the card rule (answerCheck.ts), and so is every
 * comparison here, so what validation rejects is what grading would have accepted.
 */

import type { GuidedItemPair, GuidedPItem } from "./guidedPack";
import { gradeTypedAnswer, normalizeTypedAnswer } from "./answerCheck";

/** The contract version the pack marker names. */
export const FRAGMENT_PRODUCTION_CONTRACT = 1;

/** The eight course languages the contract is defined for. A language plays Guided only when its gates list it. */
export const FRAGMENT_PRODUCTION_LANGUAGES = ["fi", "sv", "de", "es", "fr", "it", "uk", "ru"] as const;

export type FragmentProductionMode = "type" | "choice";

/** What the step shows: the line split at the span, and the English cue. */
export interface FragmentFrame {
  /** The full target line the frame is cut from (the pair's own, or the authored fallback frame). */
  text: string;
  /** The English cue shown with it. */
  back: string;
  before: string;
  answer: string;
  after: string;
}

export interface PatternProduction {
  mode: FragmentProductionMode;
  span: { start: number; end: number };
  /** Every accepted surface; the first is the primary form, the exact span text. */
  accepted: string[];
  /** Mode choice only: 2 to 4 options, exactly one of them accepted. */
  choice?: { options: string[]; correct: number };
  frame: FragmentFrame;
  /** Whether the frame is the authored fallback frame rather than the pair's own line. */
  authoredFrame: boolean;
}

export const PRODUCTION_ERRORS = [
  "UNKNOWN_LANGUAGE",
  "NOT_OBJECT",
  "UNKNOWN_KEY",
  "BAD_MODE",
  "FIELD_NOT_FOR_MODE",
  "BAD_FRAME",
  "TEXT_NOT_NFC",
  "DISCONTINUOUS_SPAN",
  "BAD_SPAN",
  "SPAN_EDGE_NOT_WORD",
  "SPAN_SPLITS_WORD",
  "SPAN_IS_WHOLE_LINE",
  "EMPTY_ACCEPTED",
  "BAD_ACCEPTED",
  "ACCEPTED_DUPLICATE",
  "SPAN_TEXT_MISMATCH",
  "ACCEPTED_IS_WHOLE_LINE",
  "GIVEAWAY_NEEDS_CHOICE",
  "MISSING_CHOICE",
  "BAD_CHOICE",
  "CHOICE_NOT_SINGLE_CORRECT",
  "CHOICE_GIVES_ANSWER",
  "CUE_GIVES_ANSWER",
  "ACCEPTED_REPEATS_CONTEXT",
  "SPAN_HAS_NAME",
] as const;

export type ProductionError = (typeof PRODUCTION_ERRORS)[number];

export type ProductionResult = { ok: true; production: PatternProduction } | { ok: false; errors: ProductionError[] };

type Raw = Record<string, unknown>;

const PRODUCTION_KEYS = ["mode", "span", "accepted", "choice", "frame"];
const WORD_CHAR = /^[\p{L}\p{M}\p{N}]$/u;
const WORD_RUN = /[\p{L}\p{M}\p{N}]+/gu;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Raw, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function exactKeys(value: Raw, keys: readonly string[]): boolean {
  return onlyKeys(value, keys) && keys.every((key) => key in value);
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function charBefore(text: string, at: number): string {
  if (at <= 0) return "";
  return at >= 2 && isLowSurrogate(text.charCodeAt(at - 1)) ? text.slice(at - 2, at) : text.slice(at - 1, at);
}

function charAt(text: string, at: number): string {
  const code = text.codePointAt(at);
  return code === undefined ? "" : String.fromCodePoint(code);
}

function isWordChar(char: string): boolean {
  return char !== "" && WORD_CHAR.test(char);
}

/**
 * The card grading rule at its loosest setting (forgiving case), with runs of white space read as one: two strings
 * that are equal here may be graded as the same answer under some setting, so validation treats them as the same.
 */
export function productionKey(value: string): string {
  return normalizeTypedAnswer(value, true).replace(/\s+/gu, " ");
}

function words(value: string): string[] {
  return productionKey(value).match(WORD_RUN) ?? [];
}

/** A Pattern's own fragment with a cue and something to say or type. */
function hasOwnFragment(item: GuidedPItem): boolean {
  return item.kind === "pattern" && item.back.trim() !== "" && /[\p{L}\p{N}]/u.test(item.front.text);
}

/** Whether the fragment has the words of a whole example, a separate draw included. */
function fragmentIsExample(item: GuidedPItem, example?: GuidedItemPair): boolean {
  const targetKey = words(item.front.text).join(" ");
  const matches = (pair: GuidedItemPair) => words(pair.front.text).join(" ") === targetKey;
  return matches(item.firstExample) || (example !== undefined && matches(example)) || item.examples.some(matches);
}

/** A legacy fragment needs its own cue and must differ from every example, including a separate draw. */
export function usableLegacyFragment(item: GuidedPItem, example?: GuidedItemPair): boolean {
  return hasOwnFragment(item) && !fragmentIsExample(item, example);
}

/** A fragment that fails `usableLegacyFragment` only because it is itself a whole example, which is never typed. */
export function wholeExampleFragment(item: GuidedPItem): boolean {
  return hasOwnFragment(item) && fragmentIsExample(item);
}

function containsRun(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let at = 0; at + needle.length <= haystack.length; at += 1) {
    if (needle.every((word, index) => haystack[at + index] === word)) return true;
  }
  return false;
}

/**
 * Whether `surface`, put in the blank, repeats the given words next to it: it starts with the last words before
 * the blank or ends with the first words after it (for "Ulvara ___ zorb.", "Ulvara zorbe" or "zorbe zorb").
 */
function repeatsContext(surface: readonly string[], before: readonly string[], after: readonly string[]): boolean {
  for (let size = 1; size <= surface.length; size += 1) {
    const head = surface.slice(0, size);
    const tail = surface.slice(surface.length - size);
    if (size <= before.length && head.every((word, index) => before[before.length - size + index] === word)) return true;
    if (size <= after.length && tail.every((word, index) => after[index] === word)) return true;
  }
  return false;
}

/**
 * Validate one pair's `production` against the pair (`text` is its target line, `back` its English, `names` the
 * surfaces of the line's name tokens when the caller has them). Returns the production with its frame, or every rule
 * it breaks.
 */
export function validatePairProduction(language: string, pair: Pair, raw: unknown): ProductionResult {
  return validate(language, pair, raw);
}

type Pair = { text: string; back: string; names?: readonly string[] };

export function inspectGradedFocus(language: string, pair: Pair, span: unknown, accepted: unknown) {
  const inspection = { contextGiveaway: false };
  const result = validate(language, pair, { mode: "type", span, accepted }, inspection);
  return { ...inspection, errors: result.ok ? [] : result.errors };
}

function validate(language: string, pair: Pair, raw: unknown, inspection?: { contextGiveaway: boolean }): ProductionResult {
  const errors: ProductionError[] = [];
  const fail = (error: ProductionError) => {
    if (!errors.includes(error)) errors.push(error);
  };
  if (!(FRAGMENT_PRODUCTION_LANGUAGES as readonly string[]).includes(language)) fail("UNKNOWN_LANGUAGE");
  if (!isRecord(raw)) {
    fail("NOT_OBJECT");
    return { ok: false, errors };
  }
  if (!onlyKeys(raw, PRODUCTION_KEYS)) fail("UNKNOWN_KEY");
  const mode = raw.mode;
  if (mode !== "type" && mode !== "choice") fail("BAD_MODE");
  if (mode === "type" && ("choice" in raw || "frame" in raw)) fail("FIELD_NOT_FOR_MODE");

  // The line the step shows: the authored fallback frame (choice only), else the pair's own line.
  let text = pair.text;
  let back = pair.back;
  const authoredFrame = "frame" in raw;
  if (authoredFrame) {
    const frame = raw.frame;
    if (!isRecord(frame) || !exactKeys(frame, ["text", "back"]) || typeof frame.text !== "string" || typeof frame.back !== "string" || frame.text.trim() === "" || frame.back.trim() === "") {
      fail("BAD_FRAME");
    } else {
      text = frame.text;
      back = frame.back;
    }
  }
  if (text.normalize("NFC") !== text) fail("TEXT_NOT_NFC");

  let cut: { before: string; answer: string; after: string } | null = null;
  const span = raw.span;
  if (Array.isArray(span)) {
    fail("DISCONTINUOUS_SPAN");
  } else if (!isRecord(span) || !exactKeys(span, ["start", "end"])) {
    fail("BAD_SPAN");
  } else {
    const { start, end } = span;
    if (!isIndex(start) || !isIndex(end) || start >= end || end > text.length) {
      fail("BAD_SPAN");
    } else if (isLowSurrogate(text.charCodeAt(start)) || (end < text.length && isLowSurrogate(text.charCodeAt(end)))) {
      fail("BAD_SPAN");
    } else {
      if (!isWordChar(charAt(text, start)) || !isWordChar(charBefore(text, end))) fail("SPAN_EDGE_NOT_WORD");
      if (isWordChar(charBefore(text, start)) || isWordChar(charAt(text, end))) fail("SPAN_SPLITS_WORD");
      cut = { before: text.slice(0, start), answer: text.slice(start, end), after: text.slice(end) };
      if (words(cut.before).length + words(cut.after).length === 0) fail("SPAN_IS_WHOLE_LINE");
    }
  }

  const accepted = raw.accepted;
  let surfaces: string[] = [];
  if (!Array.isArray(accepted) || accepted.length === 0) {
    fail("EMPTY_ACCEPTED");
  } else if (!accepted.every((entry) => typeof entry === "string" && productionKey(entry) !== "")) {
    fail("BAD_ACCEPTED");
  } else {
    surfaces = accepted as string[];
    const keys = surfaces.map(productionKey);
    if (new Set(keys).size !== keys.length) fail("ACCEPTED_DUPLICATE");
    if (cut !== null && surfaces[0] !== cut.answer) fail("SPAN_TEXT_MISMATCH");
    // A surface that is the whole line (the frame's or the pair's) would grade the full line as right.
    const lines = new Set([productionKey(text), productionKey(pair.text)]);
    if (keys.some((key) => lines.has(key))) fail("ACCEPTED_IS_WHOLE_LINE");
    if (cut !== null) {
      const given = [...words(cut.before), ...words(cut.after)];
      const giveaway = surfaces.some((surface) => containsRun(given, words(surface)));
      if (inspection) inspection.contextGiveaway = giveaway;
      else if (giveaway) fail(mode === "choice" ? "CHOICE_GIVES_ANSWER" : "GIVEAWAY_NEEDS_CHOICE");
      // The English cue is given text too, in both modes (the choice group is described by it): no choice fixes it.
      const cue = words(back);
      if (surfaces.some((surface) => containsRun(cue, words(surface)))) fail("CUE_GIVES_ANSWER");
      // A surface that, put in the blank, repeats the given words beside it grades supplied words as learned.
      if (surfaces.some((surface) => repeatsContext(words(surface), words(cut!.before), words(cut!.after)))) fail("ACCEPTED_REPEATS_CONTEXT");
    }
  }
  // The span is the Pattern's form, never a name of the pair's own line (a name token of the pack).
  if (cut !== null && !authoredFrame && pair.names !== undefined) {
    const named = new Set(pair.names.flatMap(words));
    if (words(cut.answer).some((word) => named.has(word))) fail("SPAN_HAS_NAME");
  }

  let choice: { options: string[]; correct: number } | undefined;
  if (mode === "choice") {
    const value = raw.choice;
    if (value === undefined) {
      fail("MISSING_CHOICE");
    } else if (
      !isRecord(value) ||
      !exactKeys(value, ["options", "correct"]) ||
      !Array.isArray(value.options) ||
      value.options.length < 2 ||
      value.options.length > 4 ||
      !value.options.every((option) => typeof option === "string" && productionKey(option) !== "") ||
      !isIndex(value.correct) ||
      value.correct >= value.options.length
    ) {
      fail("BAD_CHOICE");
    } else {
      const options = value.options as string[];
      const correct = value.correct;
      if (surfaces.length && options[correct] !== surfaces[0]) fail("CHOICE_NOT_SINGLE_CORRECT");
      const prepare = (s: string) => ({ key: productionKey(s), spelling: s.replace(/\s+/gu, " ") });
      const answers = surfaces.map(prepare);
      const buttons = options.map(prepare);
      const lines = new Set([productionKey(pair.text), productionKey(text)]);
      if (options.some((s, i) => s.normalize("NFC") !== s || s.includes("\u0301") || lines.has(buttons[i].key)) ||
          new Set(buttons.map(b => b.key)).size !== buttons.length) fail("BAD_CHOICE");
      const collides = (a: ReturnType<typeof prepare>, b: ReturnType<typeof prepare>) =>
        a.key === b.key ||
        gradeTypedAnswer(a.spelling, b.spelling, [], true, { language }) !== "wrong" ||
        gradeTypedAnswer(b.spelling, a.spelling, [], true, { language }) !== "wrong";
      const others = buttons.filter((_, i) => i !== correct);
      for (const [i, button] of others.entries()) {
        if (answers.some(answer => collides(button, answer))) fail("CHOICE_NOT_SINGLE_CORRECT");
        if (others.slice(0, i).some(other => collides(button, other))) fail("BAD_CHOICE");
      }
      choice = { options: [...options], correct: value.correct as number };
    }
  }

  if (errors.length > 0 || cut === null) return { ok: false, errors };
  const production: PatternProduction = {
    mode: mode as FragmentProductionMode,
    span: { start: (span as { start: number }).start, end: (span as { end: number }).end },
    accepted: [...surfaces],
    frame: { text, back, ...cut },
    authoredFrame,
  };
  if (choice) production.choice = choice;
  return { ok: true, production };
}

/** Counts only, never text or ids: the coverage of one language's Pattern pairs. */
export interface ProductionCoverage {
  pairs: number;
  valid: number;
  missing: number;
  invalid: number;
  byMode: Record<FragmentProductionMode, number>;
  byError: Partial<Record<ProductionError, number>>;
}

export function productionCoverage(language: string, pairs: readonly { text: string; back: string; names?: readonly string[]; production?: unknown }[]): ProductionCoverage {
  const coverage: ProductionCoverage = { pairs: 0, valid: 0, missing: 0, invalid: 0, byMode: { type: 0, choice: 0 }, byError: {} };
  for (const pair of pairs) {
    coverage.pairs += 1;
    if (pair.production === undefined) {
      coverage.missing += 1;
      continue;
    }
    const result = validatePairProduction(language, pair, pair.production);
    if (result.ok) {
      coverage.valid += 1;
      coverage.byMode[result.production.mode] += 1;
    } else {
      coverage.invalid += 1;
      for (const error of result.errors) coverage.byError[error] = (coverage.byError[error] ?? 0) + 1;
    }
  }
  return coverage;
}

/**
 * The surfaces of a pack side's `name` tokens, read from the pack's own token list (`front.tokens`), so a
 * token that carries a card id as well keeps its name licence. The parser and the pack coverage read names only here.
 */
export function productionNames(tokens: unknown): string[] {
  if (!Array.isArray(tokens)) return [];
  return tokens.flatMap((token) =>
    isRecord(token) && typeof token.surface === "string" && isRecord(token.licence) && token.licence.kind === "name" ? [token.surface] : []
  );
}

/**
 * The coverage of a raw `guided-pack.v1` file's Pattern pairs (each Pattern item's first_example and examples),
 * with every pair's names taken from its own tokens, as the parser takes them. This is the structural gate.
 */
export function packProductionCoverage(language: string, raw: unknown): ProductionCoverage {
  const lessons = isRecord(raw) && Array.isArray(raw.lessons) ? raw.lessons : [];
  const pairs = lessons
    .flatMap((lesson) => (isRecord(lesson) && Array.isArray(lesson.items) ? lesson.items : []))
    .filter((item) => isRecord(item) && item.kind === "pattern")
    .flatMap((item) => [(item as Raw).first_example, ...(Array.isArray((item as Raw).examples) ? ((item as Raw).examples as unknown[]) : [])])
    .map((pair) => {
      const side: Raw = isRecord(pair) && isRecord(pair.front) ? pair.front : {};
      return {
        text: typeof side.text === "string" ? side.text : "",
        back: isRecord(pair) && typeof pair.back === "string" ? pair.back : "",
        names: productionNames(side.tokens),
        production: isRecord(pair) ? pair.production : undefined,
      };
    });
  return productionCoverage(language, pairs);
}

/** The structural half of the activation gate: every pair has a valid production, and there is at least one. */
export function coverageComplete(coverage: ProductionCoverage): boolean {
  return coverage.pairs > 0 && coverage.valid === coverage.pairs && coverage.missing === 0 && coverage.invalid === 0;
}
