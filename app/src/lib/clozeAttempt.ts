import type { ClozeOccurrence, ClozeSentence } from "./clozeContent";
import type { LessonMember } from "./content";
import * as eventLog from "./events";
import type {
  ClozeAnswerMatch,
  ClozeAttemptPayload,
  ClozeChoiceMode,
  ClozeClassificationSource,
  ClozeCorrectMatch,
  ClozeFailureClass,
  ClozeSoftMissEvidence,
  Rating,
} from "./events";
import { boundedResponseMs } from "./responseTime";
import {
  gradeTypedAnswer,
  hiddenVariantEvidence,
  normalizeTypedAnswer,
  validHiddenAnswers,
  type TypedAnswerGrade,
} from "./answerCheck";
import { MAX_HINT_LEVEL } from "./clozeHint";
import { foldYo } from "./yoFold";
import { reviewPassRating } from "./reviewEngine";
import type { ClozeAnswerMode } from "./studyPreferences";

export type ClozeResolvedAttempt =
  | {
      outcome: "correct";
      answerMatch: ClozeCorrectMatch;
      typedSubmissions: 1 | 2;
      /** Client-only: an accent/ñ soft accept is assisted like a typed soft
       *  miss (it rates Good, not Easy). Never recorded. */
      soft?: true;
      /** Client-only: one of the card's hidden answers was typed. */
      hidden?: true;
      /** The course's own form of that hidden answer, when no shown form takes the answer. Recorded as evidence
       *  only; never the learner's text, and never shown. */
      hiddenVariant?: string;
    }
  | {
      outcome: "incorrect";
      answerMatch: Exclude<ClozeAnswerMatch, ClozeCorrectMatch>;
      typedSubmissions: 2;
      /** Both null when the learner did not say what made it difficult
       *  (calm pace: the reason is optional). */
      failureClass: ClozeFailureClass | null;
      classificationSource: ClozeClassificationSource | null;
      softMiss?: ClozeSoftMissEvidence;
    };

export type ClozeInteractionState =
  | { phase: "answering"; typedSubmissions: 0 | 1 }
  | {
      phase: "classifying";
      answerMatch: Exclude<ClozeAnswerMatch, ClozeCorrectMatch>;
      typedSubmissions: 2;
      suggestedFailureClass?: "form_production" | "spelling";
      failureClass: ClozeFailureClass | null;
      classificationSource: ClozeClassificationSource | null;
      softMiss?: ClozeSoftMissEvidence;
    }
  | { phase: "ready_to_record"; attempt: ClozeResolvedAttempt }
  | { phase: "feedback"; outcome: "correct" | "incorrect" };

export type ClozeAnswerClassification =
  | {
      answerMatch: ClozeCorrectMatch;
      correct: true;
      /** Client-only flag for an accept-either form; never recorded. */
      alternative?: true;
      /** Client-only flags for the accepted-answer note; never recorded. */
      soft?: true;
      spelling?: true;
      hidden?: true;
    }
  | {
      answerMatch: Exclude<ClozeAnswerMatch, ClozeCorrectMatch>;
      correct: false;
      systemFailureClass?: "form_production" | "spelling";
    };

export interface ClozeSentenceParts {
  before: string;
  answer: string;
  after: string;
}

const MAX_COMPARISON_SCALARS = 80;

function normalizeAnswer(value: string): string {
  return value
    .normalize("NFC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("sv");
}

/** The cloze comparison key for a course language: ru adds ё = е. Evidence keeps normalizeAnswer. */
function clozeKey(language: string): (value: string) => string {
  return language === "ru" ? (value) => foldYo(normalizeAnswer(value)) : normalizeAnswer;
}

function softMissEvidence(rawAnswer: string): ClozeSoftMissEvidence {
  const typed = rawAnswer.trim();
  const normalized = normalizeAnswer(typed);
  const word = /^\p{L}[\p{L}\p{M}]*(?:['’\-][\p{L}\p{M}]+)*$/u;
  const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
  if (
    !word.test(typed) ||
    !word.test(normalized) ||
    bytes(typed) > 128 ||
    bytes(normalized) > 128
  ) return {};
  return { typed_text: typed, normalized_text: normalized };
}

/**
 * Typo budget, scaled by the length of the REQUIRED answer (cloze-enhance
 * item 3a). A fixed one-edit tolerance is wrong at both ends of the range: on
 * a four-letter word a single character is very often a different word, while
 * on a twelve-letter compound two slips are plainly the same word typed badly.
 *
 * Short answers therefore get no tolerance at all — "a 1-char miss on a
 * 4-letter word is not a typo" — and tolerance grows with length.
 */
export function typoBudgetForLength(scalars: number): number {
  if (scalars <= 4) return 0;
  if (scalars <= 8) return 1;
  return 2;
}

/**
 * Damerau-Levenshtein distance, abandoned as soon as it exceeds `budget`.
 * Adjacent transposition counts as one edit because it is the single most
 * common typing slip. Returns `budget + 1` to mean "further than the budget".
 */
export function boundedEditDistance(
  left: string,
  right: string,
  budget: number
): number {
  const a = Array.from(left);
  const b = Array.from(right);
  const over = budget + 1;
  if (budget < 0) return over;
  if (Math.abs(a.length - b.length) > budget) return over;
  if (a.length > MAX_COMPARISON_SCALARS || b.length > MAX_COMPARISON_SCALARS) {
    return over;
  }

  let twoBack: number[] = [];
  let previous: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current: number[] = new Array<number>(b.length + 1);
    current[0] = i;
    let best = current[0];
    for (let j = 1; j <= b.length; j++) {
      const substitution = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + substitution
      );
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        value = Math.min(value, twoBack[j - 2] + 1);
      }
      current[j] = value;
      if (value < best) best = value;
    }
    // Every remaining path runs through this row, so a whole row past the
    // budget means the true distance is past it too.
    if (best > budget) return over;
    twoBack = previous;
    previous = current;
  }
  const distance = previous[b.length];
  return distance > budget ? over : distance;
}

/**
 * Is `value` a length-scaled typo of any required/accepted answer? The budget
 * comes from the CANDIDATE (the form the learner was supposed to produce), not
 * from what they typed, so a learner cannot widen their own tolerance by
 * typing more characters.
 */
function orthographicNearMatch(
  value: string,
  accepted: readonly string[],
  key: (value: string) => string
): boolean {
  return accepted.some((candidate) => {
    const normalized = key(candidate);
    const budget = typoBudgetForLength(Array.from(normalized).length);
    if (budget === 0) return false;
    return boundedEditDistance(value, normalized, budget) <= budget;
  });
}

const CURLY_APOSTROPHES = new RegExp(
  `[${String.fromCodePoint(0x2018, 0x2019, 0x2bc)}]`,
  "gu"
);

/** Cloze keeps its whitespace collapse before handing the answer to the shared typed checker. */
function clozeInputText(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ");
}

/** Literal equivalence under the typed checker's normalisation and the language folds. */
function clozeLiteralKey(value: string, language: string): string {
  const normalized = normalizeTypedAnswer(clozeInputText(value), true);
  if (!language) return normalized;
  const straightened = normalized.replace(CURLY_APOSTROPHES, "'");
  return language === "ru" ? foldYo(straightened) : straightened;
}

function gradeClozeForm(
  input: string,
  form: string,
  language: string
): TypedAnswerGrade {
  return gradeTypedAnswer(input, clozeInputText(form), [], true, { language });
}

function correctMatchFlags(
  grade: TypedAnswerGrade,
  extra: { hidden?: true } = {}
): { soft?: true; spelling?: true; hidden?: true } {
  return {
    ...(grade === "soft" ? { soft: true as const } : {}),
    ...(grade === "spelling" ? { spelling: true as const } : {}),
    ...(extra.hidden ? { hidden: true as const } : {}),
  };
}

/** What a gap needs of its word's card. */
export type ClozeWordCard = Pick<LessonMember, "nid" | "target" | "hidden_answers"> & {
  /** Only marked spelling variants count in a sentence. Other hidden answers may be different words. */
  hidden_in_sentences?: string[];
};

/** The hidden answers of the gap's own card that are marked for sentences. They are dictionary forms, so they
 *  count only when the gap asks for exactly the card's word; for an inflected form, or while the card isn't loaded,
 *  there are none. */
export function clozeHiddenAnswers(occurrence: ClozeOccurrence, card: ClozeWordCard | undefined): readonly string[] {
  const { lang, nid } = occurrence.learning_item;
  if (!card || card.nid !== nid || clozeLiteralKey(occurrence.surface_form, lang) !== clozeLiteralKey(card.target, lang)) return [];
  const marked = new Set(validHiddenAnswers(card.hidden_in_sentences));
  return validHiddenAnswers(card.hidden_answers).filter((answer) => marked.has(answer));
}

export function classifyClozeAnswer(
  rawAnswer: string,
  occurrence: ClozeOccurrence,
  hiddenAnswers: readonly string[] = []
): ClozeAnswerClassification {
  return classifyClozeAnswerWithForm(rawAnswer, occurrence, hiddenAnswers).classification;
}

/** The classification beside the accepted form the answer matched. `matchedForm` is for display only: it is kept
 *  out of the classification so that it can never reach an attempt or a record. A hidden answer gives no
 *  `matchedForm`; its `hiddenVariant` is for the record only and is never shown. */
export function classifyClozeAnswerWithForm(
  rawAnswer: string,
  occurrence: ClozeOccurrence,
  hiddenAnswers: readonly string[] = []
): { classification: ClozeAnswerClassification; matchedForm?: string; hiddenVariant?: string } {
  const language = occurrence.learning_item.lang;
  const input = clozeInputText(rawAnswer);
  const surface = clozeInputText(occurrence.surface_form);
  const accepted = occurrence.accepted_answers.map(clozeInputText);
  const alternatives = (occurrence.alternative_answers ?? []).map(clozeInputText);
  const hidden = validHiddenAnswers(hiddenAnswers).map(clozeInputText);
  const affix = new Set(
    (occurrence.optional_affix_variants ?? []).map((form) =>
      clozeLiteralKey(form, language)
    )
  );
  const literal = clozeLiteralKey(rawAnswer, language);
  // A shown form that takes the answer in any tier wins: then no variant is recorded.
  const variantOf = (form: string): { hiddenVariant?: string } => {
    if (gradeTypedAnswer(input, surface, [...accepted, ...alternatives], true, { language }) !== "wrong") return {};
    const hiddenVariant = hiddenVariantEvidence(form);
    return hiddenVariant === undefined ? {} : { hiddenVariant };
  };
  const matchFlags = (grade: TypedAnswerGrade, extra?: { hidden?: true }) =>
    correctMatchFlags(grade, extra);

  // Every acceptance decision comes from the same typed checker as typed cards.
  const acceptedGrade = gradeTypedAnswer(input, surface, accepted, true, {
    language,
    hiddenAnswers: hidden,
  });
  if (acceptedGrade !== "wrong") {
    if (literal === clozeLiteralKey(surface, language)) {
      return { classification: { answerMatch: "exact", correct: true }, matchedForm: surface };
    }
    for (const form of accepted) {
      if (literal === clozeLiteralKey(form, language)) {
        return {
          classification: {
            answerMatch: affix.has(literal)
              ? "optional_affix_variant"
              : "accepted_variant",
            correct: true,
          },
          matchedForm: form,
        };
      }
    }
    for (const form of alternatives) {
      if (literal === clozeLiteralKey(form, language)) {
        // also_ok: correct, but the feedback names the target. Client-only flag.
        return { classification: { answerMatch: "accepted_variant", correct: true, alternative: true }, matchedForm: form };
      }
    }
    for (const form of hidden) {
      if (literal === clozeLiteralKey(form, language)) {
        return { classification: { answerMatch: "accepted_variant", correct: true, hidden: true }, ...variantOf(form) };
      }
    }
    const surfaceGrade = gradeClozeForm(input, surface, language);
    if (surfaceGrade !== "wrong") {
      return {
        classification: {
          answerMatch: "accepted_variant",
          correct: true,
          ...matchFlags(surfaceGrade),
        },
        matchedForm: surface,
      };
    }
    for (const form of accepted) {
      const graded = gradeClozeForm(input, form, language);
      if (graded !== "wrong") {
        return {
          classification: {
            answerMatch: affix.has(clozeLiteralKey(form, language))
              ? "optional_affix_variant"
              : "accepted_variant",
            correct: true,
            ...matchFlags(graded),
          },
          matchedForm: form,
        };
      }
    }
    for (const form of alternatives) {
      const graded = gradeClozeForm(input, form, language);
      if (graded !== "wrong") {
        return {
          classification: {
            answerMatch: "accepted_variant",
            correct: true,
            alternative: true,
            ...matchFlags(graded),
          },
          matchedForm: form,
        };
      }
    }
    for (const form of hidden) {
      const graded = gradeClozeForm(input, form, language);
      if (graded !== "wrong") {
        return {
          classification: {
            answerMatch: "accepted_variant",
            correct: true,
            hidden: true,
            ...matchFlags(graded),
          },
          ...variantOf(form),
        };
      }
    }
  }

  // also_ok answers are checked the same way as the reviewed answers.
  for (const form of alternatives) {
    const graded = gradeClozeForm(input, form, language);
    if (graded !== "wrong") {
      return {
        classification: {
          answerMatch: "accepted_variant",
          correct: true,
          alternative: true,
          ...matchFlags(graded),
        },
        matchedForm: form,
      };
    }
  }

  const key = clozeKey(language);
  const answer = key(rawAnswer);
  if (occurrence.diagnostic_forms.map(key).includes(answer)) {
    return {
      classification: {
        answerMatch: "diagnostic_form",
        correct: false,
        systemFailureClass: "form_production",
      },
    };
  }
  if (
    answer.length > 0 &&
    orthographicNearMatch(answer, [
      occurrence.surface_form,
      ...occurrence.accepted_answers,
    ], key)
  ) {
    return {
      classification: {
        answerMatch: "orthographic_near_match",
        correct: false,
        systemFailureClass: "spelling",
      },
    };
  }
  return { classification: { answerMatch: "no_match", correct: false } };
}

/**
 * Auto-accept uses Check's own correctness verdict (classifyClozeAnswer).
 * Only the occurrence's primary form (surface_form, under the cloze key) is
 * accepted at once, even when a longer answer starts with it. Other correct forms — accepted variants,
 * alternatives, optional affix variants, pro-drop forms — waits for Check or
 * Enter. The "prefix_of_longer_answer" reason keeps its diagnostic meaning
 * when such a non-primary draft is also a strict prefix of a longer answer;
 * other non-primary correct drafts return "not_primary".
 * Diagnostic forms do not delay a correct primary draft, and explicit
 * submission continues to grade every draft through classifyClozeAnswer.
 *
 * The decision is a pure function of the draft; callers control timing.
 * An "almost" (near match or diagnostic form) is never auto-accepted — those
 * must go through explicit submission so the learner sees the grading tier.
 */
export type ClozeAutoAcceptReason =
  | "accepted"
  | "empty"
  | "not_answering"
  | "not_correct"
  | "not_primary"
  | "prefix_of_longer_answer";

export interface ClozeAutoAcceptDecision {
  accept: boolean;
  reason: ClozeAutoAcceptReason;
}

export function clozeAutoAcceptDecision(
  state: ClozeInteractionState,
  rawAnswer: string,
  occurrence: ClozeOccurrence,
  hiddenAnswers: readonly string[] = []
): ClozeAutoAcceptDecision {
  if (state.phase !== "answering") {
    return { accept: false, reason: "not_answering" };
  }
  const key = clozeKey(occurrence.learning_item.lang);
  const draft = key(rawAnswer);
  if (draft === "") return { accept: false, reason: "empty" };
  const classified = classifyClozeAnswer(rawAnswer, occurrence, hiddenAnswers);
  if (!classified.correct) {
    return { accept: false, reason: "not_correct" };
  }
  if (draft === key(occurrence.surface_form)) {
    return { accept: true, reason: "accepted" };
  }
  const accepted = [
    occurrence.surface_form,
    ...occurrence.accepted_answers,
    ...(occurrence.alternative_answers ?? []),
  ].map(key);
  if (
    accepted.some(
      (candidate: string) => candidate !== draft && candidate.startsWith(draft)
    )
  ) {
    return { accept: false, reason: "prefix_of_longer_answer" };
  }
  return { accept: false, reason: "not_primary" };
}

export function sentenceWithClozeBlank(
  sentence: ClozeSentence,
  occurrence: ClozeOccurrence
): ClozeSentenceParts {
  if (
    sentence.sentence_id !== occurrence.sentence_id ||
    sentence.sentence_revision_id !== occurrence.sentence_revision_id
  ) {
    throw new Error("Cloze occurrence does not match the sentence revision");
  }
  const { token_start: tokenStart, token_end: tokenEnd } = occurrence.span;
  if (
    !Number.isInteger(tokenStart) ||
    !Number.isInteger(tokenEnd) ||
    tokenStart < 0 ||
    tokenEnd <= tokenStart
  ) {
    throw new Error("Invalid cloze token span");
  }
  const first = sentence.tokens.find((token) => token.token_index === tokenStart);
  const last = sentence.tokens.find((token) => token.token_index === tokenEnd - 1);
  if (
    !first ||
    !last ||
    first.char_start < 0 ||
    last.char_end <= first.char_start ||
    last.char_end > Array.from(sentence.display_text).length
  ) {
    throw new Error("Cloze token span is outside the sentence");
  }
  return {
    before: Array.from(sentence.display_text).slice(0, first.char_start).join(""),
    answer: Array.from(sentence.display_text).slice(first.char_start, last.char_end).join(""),
    after: Array.from(sentence.display_text).slice(last.char_end).join(""),
  };
}

export function createClozeInteraction(): ClozeInteractionState {
  return { phase: "answering", typedSubmissions: 0 };
}

export function submitClozeAnswer(
  state: ClozeInteractionState,
  rawAnswer: string,
  occurrence: ClozeOccurrence,
  hiddenAnswers: readonly string[] = []
): ClozeInteractionState {
  if (state.phase !== "answering") {
    throw new Error("A cloze answer can only be submitted while answering");
  }
  const typedSubmissions = (state.typedSubmissions + 1) as 1 | 2;
  const { classification: result, hiddenVariant } = classifyClozeAnswerWithForm(rawAnswer, occurrence, hiddenAnswers);
  if (result.correct) {
    return {
      phase: "ready_to_record",
      attempt: {
        outcome: "correct",
        answerMatch: result.answerMatch,
        typedSubmissions,
        ...(result.soft === true ? { soft: true as const } : {}),
        ...(result.hidden === true ? { hidden: true as const } : {}),
        ...(hiddenVariant === undefined ? {} : { hiddenVariant }),
      },
    };
  }
  if (typedSubmissions === 1) {
    return { phase: "answering", typedSubmissions: 1 };
  }
  if (result.systemFailureClass) {
    return {
      phase: "classifying",
      answerMatch: result.answerMatch,
      typedSubmissions: 2,
      suggestedFailureClass: result.systemFailureClass,
      failureClass: result.systemFailureClass,
      classificationSource: "system",
    };
  }
  return {
    phase: "classifying",
    answerMatch: result.answerMatch,
    typedSubmissions: 2,
    failureClass: null,
    classificationSource: null,
  };
}

export function submitClozeMultipleChoice(
  state: ClozeInteractionState,
  correct: boolean
): ClozeInteractionState {
  if (state.phase !== "answering") {
    throw new Error("A cloze answer can only be submitted while answering");
  }
  if (correct) {
    return {
      phase: "ready_to_record",
      attempt: {
        outcome: "correct",
        answerMatch: "exact",
        typedSubmissions: 1,
      },
    };
  }
  return {
    phase: "classifying",
    answerMatch: "no_match",
    typedSubmissions: 2,
    failureClass: null,
    classificationSource: null,
  };
}

export function chooseClozeFailureClass(
  state: ClozeInteractionState,
  failureClass: ClozeFailureClass
): ClozeInteractionState {
  if (state.phase !== "classifying") {
    throw new Error("A failure can only be classified after reveal");
  }
  if (state.softMiss !== undefined) return state;
  return {
    ...state,
    failureClass,
    classificationSource:
      state.suggestedFailureClass === failureClass ? "system" : "learner",
  };
}

export function chooseClozeSoftMiss(
  state: ClozeInteractionState,
  rawAnswer: string
): ClozeInteractionState {
  if (
    state.phase !== "classifying" ||
    state.answerMatch !== "no_match" ||
    state.softMiss !== undefined
  ) return state;
  return {
    ...state,
    failureClass: null,
    classificationSource: null,
    softMiss: softMissEvidence(rawAnswer),
  };
}

export function confirmClozeFailure(
  state: ClozeInteractionState
): ClozeInteractionState {
  if (state.phase !== "classifying") {
    throw new Error("A failure can only be recorded after reveal");
  }
  const classified = state.failureClass !== null && state.classificationSource !== null;
  return {
    phase: "ready_to_record",
    attempt: {
      outcome: "incorrect",
      answerMatch: state.answerMatch,
      typedSubmissions: 2,
      failureClass: classified ? state.failureClass : null,
      classificationSource: classified ? state.classificationSource : null,
      ...(state.softMiss === undefined ? {} : { softMiss: state.softMiss }),
    },
  };
}

export function markClozeAttemptRecorded(
  state: ClozeInteractionState
): ClozeInteractionState {
  if (state.phase !== "ready_to_record") {
    throw new Error("Only recorded-ready evidence can enter feedback");
  }
  return { phase: "feedback", outcome: state.attempt.outcome };
}

/**
 * Evidence mode for each non-typed answer mode. The preference value and the
 * evidence value coincide today, but the map is written out rather than cast
 * so that renaming a study preference cannot silently change the shape of
 * already-recorded history: a new preference value has to be given an explicit
 * evidence mode here or the build fails.
 *
 * The meaning grid is recorded as its own mode rather than folded into
 * `multiple_choice`. Picking an English gloss and picking a target-language
 * form are different recall demands, and flattening them would make the two
 * indistinguishable in the attempt log forever.
 */
export const CHOICE_EVIDENCE_MODE: Record<
  Exclude<ClozeAnswerMode, "typed">,
  ClozeChoiceMode
> = {
  multiple_choice: "multiple_choice",
  english_definition: "english_definition",
};

function assertMatchingIdentity(
  sentence: ClozeSentence,
  occurrence: ClozeOccurrence
): void {
  if (
    sentence.sentence_id !== occurrence.sentence_id ||
    sentence.sentence_revision_id !== occurrence.sentence_revision_id
  ) {
    throw new Error("Cloze evidence identity does not match");
  }
}

/** Hint evidence is omitted entirely when no hint was taken, so attempts that
 *  predate the hint ladder stay byte-identical to new unhinted attempts. */
function hintEvidence(
  hintLevel: number
): { hint_used: true; hint_level: number } | Record<string, never> {
  const bounded = Math.trunc(hintLevel);
  if (!Number.isFinite(bounded) || bounded < 1) return {};
  return {
    hint_used: true,
    hint_level: Math.min(bounded, MAX_HINT_LEVEL),
  };
}

/** The blank's own normalized tokens (the realization identity behind the
 *  exposure counters), never learner input. A blank over a whole phrase keeps
 *  one space wherever the sentence has one. Omitted rather than emitted out of
 *  the server's 1..64-character bound, which would quarantine the attempt. */
function realizationSurface(
  sentence: ClozeSentence,
  occurrence: ClozeOccurrence
): { surface: string } | Record<string, never> {
  const { token_start: start, token_end: end } = occurrence.span;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > sentence.tokens.length) return {};
  const tokens = sentence.tokens.slice(start, end);
  if (tokens.some((token) => typeof token.normalized_surface !== "string")) return {};
  const surface = tokens
    .map((token, i) => token.normalized_surface + (i < tokens.length - 1 && token.whitespace_after ? " " : ""))
    .join("");
  return surface.length >= 1 && [...surface].length <= 64
    ? { surface }
    : {};
}

export function buildClozeAttemptPayload({
  sentence,
  occurrence,
  clozeContentVersion,
  attempt,
  answerMode = "typed",
  responseMs,
  hintLevel = 0,
}: {
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  clozeContentVersion: string;
  attempt: ClozeResolvedAttempt;
  answerMode?: ClozeAnswerMode;
  responseMs: number;
  hintLevel?: number;
}): ClozeAttemptPayload {
  assertMatchingIdentity(sentence, occurrence);
  const identity = {
    context: "cloze" as const,
    sentence_id: sentence.sentence_id,
    sentence_revision_id: sentence.sentence_revision_id,
    occurrence_id: occurrence.occurrence_id,
    cloze_content_version: clozeContentVersion,
    response_ms: boundedResponseMs(responseMs),
    ...hintEvidence(hintLevel),
    ...realizationSurface(sentence, occurrence),
  };
  if (attempt.outcome === "correct") {
    return {
      ...identity,
      ...(answerMode === "typed"
        ? {
            mode: "typed" as const,
            typed_submissions: attempt.typedSubmissions,
            ...(attempt.hiddenVariant === undefined ? {} : { hidden_variant: attempt.hiddenVariant }),
          }
        : { mode: CHOICE_EVIDENCE_MODE[answerMode] }),
      outcome: "correct",
      answer_match: attempt.answerMatch,
    };
  }
  const evidence: eventLog.ClozeFailureEvidence =
    attempt.failureClass !== null && attempt.classificationSource !== null
      ? { failure_class: attempt.failureClass, classification_source: attempt.classificationSource }
      : {};
  const failureEvidence = {
    ...identity,
    outcome: "incorrect" as const,
    answer_match: attempt.answerMatch,
    ...evidence,
  };
  return answerMode === "typed"
    ? {
        ...failureEvidence,
        mode: "typed",
        typed_submissions: 2,
        ...(attempt.softMiss === undefined ? {} : { soft_miss: attempt.softMiss }),
      }
    : { ...failureEvidence, mode: CHOICE_EVIDENCE_MODE[answerMode] };
}

export async function recordClozeAttempt(input: {
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  clozeContentVersion: string;
  attempt: ClozeResolvedAttempt;
  answerMode?: ClozeAnswerMode;
  responseMs: number;
  hintLevel?: number;
}): Promise<eventLog.AttemptEvent> {
  return eventLog.appendAttempt({
    concept: input.occurrence.learning_item.nid,
    payload: buildClozeAttemptPayload(input),
  });
}

/**
 * True when the learner reports that the item itself is defective — the blank
 * is ambiguous, incorrect, or not answerable as shown. That is a report about
 * our content, not a recall outcome, so it must not move the schedule. The
 * source must be the learner: only they can choose this class today, and a
 * system-sourced failure is a different thing entirely.
 */
export function isDefectiveItemReport(attempt: ClozeResolvedAttempt): boolean {
  return (
    attempt.outcome === "incorrect" &&
    attempt.failureClass === "defective_item" &&
    attempt.classificationSource === "learner"
  );
}

/**
 * The FSRS rating one cloze outcome contributes, or null when
 * the outcome contributes no review at all.
 *
 * Ordinary levers only, matching typed cards: a correct first submission with
 * no hint is Easy (4); a hint or a choice-mode answer is Good (3); a correct
 * answer on the second submission is Hard (2) with or without a hint; anything
 * incorrect is Again (1). A near miss (diagnostic_form,
 * orthographic_near_match) is an ordinary miss: it reaches the second
 * submission and then rates exactly like any other wrong first try.
 *
 * A learner's defective-item report and a pressed typed no-match contribute no
 * review. Both retain their attempt evidence; only the defective-item report
 * has the separate content-withholding behavior.
 */
export function clozeReviewRating(
  attempt: ClozeResolvedAttempt,
  answerMode: ClozeAnswerMode,
  hintLevel: number
): Rating | null {
  if (isDefectiveItemReport(attempt)) return null;
  if (
    answerMode === "typed" &&
    attempt.outcome === "incorrect" &&
    attempt.answerMatch === "no_match" &&
    attempt.softMiss !== undefined
  ) return null;
  if (attempt.outcome !== "correct") return 1;
  return reviewPassRating(
    answerMode === "typed" ? "typed" : "mc",
    hintLevel >= 1 || attempt.soft === true,
    attempt.typedSubmissions === 2
  );
}

/**
 * Append this occurrence's scheduling review — the event the cloze lane
 * replays. The caller appends it BEFORE recordClozeAttempt so scheduling
 * evidence leads analytical evidence.
 *
 * Packs published before the scheduling lane carry no `cloze_item_key`; those
 * occurrences stay attempt-only and this returns null rather than inventing
 * an identity. A learner's defective-item report also returns null: it is a
 * report about our content, not a recall outcome, so it must not move the
 * schedule (and the flagged occurrence is then withheld from delivery until a
 * revision changes its occurrence_id). The reviewed unit is the occurrence
 * (one sentence + one blank): `concept` is the revision-free key, and the
 * occurrence's own identity rides along as provenance so a later translation
 * revision cannot rewrite history.
 */
export async function recordClozeReview(input: {
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  attempt: ClozeResolvedAttempt;
  answerMode?: ClozeAnswerMode;
  hintLevel?: number;
}): Promise<eventLog.ReviewEvent | null> {
  assertMatchingIdentity(input.sentence, input.occurrence);
  const key = input.occurrence.cloze_item_key;
  if (!key) return null;
  const answerMode = input.answerMode ?? "typed";
  const rating = clozeReviewRating(input.attempt, answerMode, input.hintLevel ?? 0);
  if (rating === null) return null;
  return eventLog.appendReview({
    concept: key,
    mode: answerMode === "typed" ? "cloze_typed" : "cloze_mc",
    rating,
    cloze: {
      cloze_item_key: key,
      occurrence_id: input.occurrence.occurrence_id,
      sentence_id: input.sentence.sentence_id,
      sentence_revision_id: input.sentence.sentence_revision_id,
    },
  });
}
