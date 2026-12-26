import { checkTypedAnswer } from "./answerCheck";
import type { Rating } from "./events";
import type { GenderPrompt } from "./gender";

export interface ChoiceAttempt {
  correct: boolean;
  selectedOption: string;
  responseMs: number;
}
export interface TypedAttempt {
  correct: boolean;
  hintUsed: boolean;
  typedSubmissions: number;
  responseMs: number;
}
interface BaseSnapshot { schema: 1; nid: string }
export type ExerciseSnapshot =
  | (BaseSnapshot & {kind: "learn_flip"; forward: boolean; revealed: boolean})
  | (BaseSnapshot & {kind: "review_flip"; forward: boolean; flipped: boolean; feedbackRating: Rating | null})
  | (BaseSnapshot & {kind: "mc"; forward: boolean; options: string[]; correctIndex: number; picked: number | null; result: ChoiceAttempt | null})
  | (BaseSnapshot & {kind: "typed"; caseInsensitive: boolean; value: string; hintUsed: boolean; typedSubmissions: number; result: TypedAttempt | null})
  | (BaseSnapshot & {kind: "gender"; result: ChoiceAttempt | null});
export type ExerciseKind = ExerciseSnapshot["kind"];
export type SnapshotFor<K extends ExerciseKind> = Extract<ExerciseSnapshot, {kind: K}>;
export type ExerciseSnapshotContext =
  | {kind: "learn_flip" | "review_flip"; nid: string; forward: boolean}
  | {kind: "mc"; nid: string; forward: boolean; choices: {options: string[]; correctIndex: number}}
  | {kind: "typed"; nid: string; target: string; syns: readonly string[]; hiddenAnswers?: readonly string[] | null; optionalPrefix?: string | readonly string[] | null; language?: string | null}
  | {kind: "gender"; nid: string; prompt: GenderPrompt | null};

export class InvalidExerciseCheckpointError extends Error {
  constructor() {
    super("The saved exercise is invalid or no longer matches this word.");
    this.name = "InvalidExerciseCheckpointError";
  }
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function keys(value: Record<string, unknown>, expected: string[]): boolean {
  return Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key));
}
function integer(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}
function choice(value: unknown): value is ChoiceAttempt {
  return object(value) && keys(value, ["correct", "selectedOption", "responseMs"]) &&
    typeof value.correct === "boolean" && typeof value.selectedOption === "string" &&
    value.selectedOption.length <= 4096 && integer(value.responseMs, 600_000);
}
function typedAttempt(value: unknown): value is TypedAttempt {
  return object(value) && keys(value, ["correct", "hintUsed", "typedSubmissions", "responseMs"]) &&
    typeof value.correct === "boolean" && typeof value.hintUsed === "boolean" &&
    integer(value.typedSubmissions, 1) && integer(value.responseMs, 600_000);
}
function valid(value: unknown, context: ExerciseSnapshotContext): value is ExerciseSnapshot {
  if (!object(value) || value.schema !== 1 || value.kind !== context.kind ||
      value.nid !== context.nid || !context.nid || context.nid.length > 512) return false;
  const base = ["schema", "kind", "nid"];
  switch (context.kind) {
    case "learn_flip":
      return keys(value, [...base, "forward", "revealed"]) &&
        value.forward === context.forward && typeof value.revealed === "boolean";
    case "review_flip":
      return keys(value, [...base, "forward", "flipped", "feedbackRating"]) &&
        value.forward === context.forward && typeof value.flipped === "boolean" &&
        (value.feedbackRating === null ||
          (value.flipped && integer(value.feedbackRating, 4) && value.feedbackRating >= 2));
    case "mc": {
      if (!keys(value, [...base, "forward", "options", "correctIndex", "picked", "result"]) ||
          value.forward !== context.forward || !Array.isArray(value.options) ||
          value.options.length !== 4 || new Set(value.options).size !== 4 ||
          !value.options.every((option, index) => typeof option === "string" &&
            option.length <= 4096 && option === context.choices.options[index]) ||
          !integer(value.correctIndex, 3) ||
          value.correctIndex !== context.choices.correctIndex) return false;
      if (value.result === null) return value.picked === null;
      return integer(value.picked, 3) && choice(value.result) &&
        value.result.selectedOption === value.options[value.picked] &&
        value.result.correct === (value.picked === value.correctIndex);
    }
    case "typed": {
      if (!keys(value, [...base, "caseInsensitive", "value", "hintUsed", "typedSubmissions", "result"]) ||
          typeof value.caseInsensitive !== "boolean" || typeof value.value !== "string" ||
          value.value.length > 4096 || typeof value.hintUsed !== "boolean" ||
          !integer(value.typedSubmissions, 1)) return false;
      const matches = checkTypedAnswer(value.value, context.target, context.syns,
        value.caseInsensitive, {optionalPrefix: context.optionalPrefix, language: context.language, hiddenAnswers: context.hiddenAnswers});
      // A snapshot saved before the optional-pronoun rule (PRODROP-GRADING)
      // keeps the verdict it was given then: the old rule's verdict is valid too.
      // Only the primary auto-accepts. Synonyms may still be unsubmitted drafts.
      const before = checkTypedAnswer(value.value, context.target, value.result === null ? [] : context.syns,
        value.caseInsensitive, {optionalPrefix: context.optionalPrefix});
      if (value.result === null) return value.typedSubmissions === 0 && !before;
      if (!typedAttempt(value.result) || value.result.hintUsed !== value.hintUsed ||
          value.result.typedSubmissions !== value.typedSubmissions) return false;
      // Show answer records a miss regardless of the retained draft.
      if (!value.result.correct && value.typedSubmissions === 0) return value.hintUsed;
      return value.result.correct === matches || value.result.correct === before;
    }
    case "gender":
      return keys(value, [...base, "result"]) && (value.result === null ||
        (context.prompt !== null && choice(value.result) &&
          context.prompt.options.includes(value.result.selectedOption) &&
          value.result.correct === (value.result.selectedOption === context.prompt.answer)));
  }
}

/** This validates view state only. The session owner must separately validate
 * plan identity, owner, appearance and durable event receipts before mounting. */
export function restoreExerciseSnapshot<K extends ExerciseKind>(
  value: unknown, context: ExerciseSnapshotContext & {kind: K}
): SnapshotFor<K> {
  if (!valid(value, context)) throw new InvalidExerciseCheckpointError();
  return structuredClone(value) as SnapshotFor<K>;
}
