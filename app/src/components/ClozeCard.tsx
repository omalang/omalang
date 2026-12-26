"use client";

import Link from "next/link";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CompositionEvent,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from "react";
import type {
  ClozeAttributionFile,
  ClozeOccurrence,
  ClozeSentence,
} from "../lib/clozeContent";
import {
  LANGUAGE_NAMES,
  type LanguageCode,
} from "../lib/content";
import { courseRow } from "../lib/courseLanguages.mjs";
import { PRODUCT } from "../lib/product";
import {
  chooseClozeFailureClass,
  chooseClozeSoftMiss,
  classifyClozeAnswer,
  classifyClozeAnswerWithForm,
  clozeAutoAcceptDecision,
  clozeHiddenAnswers,
  confirmClozeFailure,
  createClozeInteraction,
  markClozeAttemptRecorded,
  sentenceWithClozeBlank,
  submitClozeAnswer,
  submitClozeMultipleChoice,
  type ClozeInteractionState,
  type ClozeResolvedAttempt,
  type ClozeWordCard,
} from "../lib/clozeAttempt";
import { clozeHint, nextClozeHint, nextClozeHintLabel } from "../lib/clozeHint";
import {
  AUTO_ACCEPT_QUIET_MS,
  createAutoAcceptGrace,
  holdEnterAfterAutoAccept,
} from "../lib/typedAutoAccept";
import { MARK_EASE_MS } from "../lib/markBeat";
import { useMarkBeat } from "../hooks/useMarkBeat";
import type { ClozeFailureClass } from "../lib/events";
import type { ClozeAnswerMode } from "../lib/studyPreferences";
import { ANDROID_IME_INSET_EVENT } from "../lib/androidShell";
import { useAnswerPause } from "../hooks/useAnswerPause";
import { useTrackInputModality } from "../hooks/useTrackInputModality";
import { captureAnswerModality, type AnswerModality } from "../lib/inputModality";
import {
  clozeCorrectionAnnouncement,
  clozeCorrectionText,
} from "../lib/studyPace";
import { AnswerFeedback } from "./AnswerFeedback";
import { acceptedAnswerNote } from "../lib/typedAnswerNotes";
import { ReportFlagButton } from "./ReportProblem";
import { CompletionReturnLink } from "./CompletionReturnLink";
import styles from "./ClozeLakeland.module.css";
import { displayGloss } from "@/lib/displayGloss";
import {
  cancelClozeComposition,
  consumeClozeSubmitGuard,
  createClozeCompositionState,
  endClozeComposition,
  handleClozeCompositionInput,
  isCancelledClozeComposition,
  releaseClozeEnterGuard,
  resetClozeCompositionState,
  shouldSuppressClozeEnter,
  startClozeComposition,
} from "../lib/clozeComposition";

/** The typed answer's form: "Check answer" stands outside it, under the card. */
const ANSWER_FORM = "cloze-answer-form";

const IN_HOUSE_RIGHTS_PROFILE = "polku-original-examples-v1";
const IN_HOUSE_RIGHTS_IDENTIFIER = "LicenseRef-Polku-Original";
const IN_HOUSE_SOURCE_KIND = "in_house_original";
const IN_HOUSE_DISPLAY_LABEL = "Polku original example";

export interface ClozeExternalAttribution {
  /** Optional discriminant retained for callers that have adopted the union. */
  kind?: "external";
  sentenceId: string;
  sentenceRevisionId: string;
  contributor: string | null;
  sourceUrl: string;
  licenseExpression: "CC-BY-2.0-FR" | "CC0-1.0";
  licenseUrl: string;
}

export interface ClozeOriginalAttribution {
  kind: "in_house";
  label: typeof IN_HOUSE_DISPLAY_LABEL;
  sentenceId: string;
  sentenceRevisionId: string;
}

export type ClozeAttribution =
  | ClozeExternalAttribution
  | ClozeOriginalAttribution;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeUrl(value: unknown, hostname: string): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === hostname;
  } catch {
    return false;
  }
}

export function attributionForSentence(
  file: ClozeAttributionFile,
  sentence: ClozeSentence
): ClozeAttribution | null {
  if (!Array.isArray(file.attributions)) return null;
  const entries = file.attributions.filter(
    (value): value is Record<string, unknown> =>
      isRecord(value) && value.sentence_id === sentence.sentence_id
  );

  for (const entry of entries) {
    // A sentence may carry an English-side record before its target record.
    // Only target attribution can license the displayed sentence.
    if ("side" in entry) {
      if (entry.side === "english") continue;
      if (entry.side !== "target") return null;
    }

    // A stale record must not mask a later record for the current revision.
    if (
      entry.sentence_revision_id !== undefined &&
      entry.sentence_revision_id !== sentence.sentence_revision_id
    ) {
      continue;
    }

    // V2 in-house records are identified by their own profile fields. External
    // published records also have a rights_profile_id and source_id, so those
    // fields alone cannot discriminate the branches.
    const hasInHouseFields =
      "source_kind" in entry ||
      "rights_identifier" in entry ||
      "display_label" in entry ||
      "covers" in entry ||
      "source_release" in entry ||
      "bank_record_id" in entry;
    if (hasInHouseFields) {
      const sourceId = entry.source_id;
      const covers = entry.covers;
      const sourceRelease = entry.source_release;
      const expectedSourceId =
        courseRow(file.language) ? `polku-examples-${file.language}` : null;
      const sourceReleaseDigest =
        typeof sourceId === "string" &&
        typeof sourceRelease === "string" &&
        sourceRelease.startsWith(sourceId + "@")
          ? sourceRelease.slice(sourceId.length + 1)
          : null;
      if (
        entry.sentence_revision_id !== sentence.sentence_revision_id ||
        entry.rights_record_id !== sentence.rights_record_id ||
        entry.rights_profile_id !== IN_HOUSE_RIGHTS_PROFILE ||
        entry.rights_identifier !== IN_HOUSE_RIGHTS_IDENTIFIER ||
        entry.source_kind !== IN_HOUSE_SOURCE_KIND ||
        entry.display_label !== IN_HOUSE_DISPLAY_LABEL ||
        sourceId !== expectedSourceId ||
        typeof entry.bank_record_id !== "string" ||
        entry.bank_record_id.trim() === "" ||
        !Array.isArray(covers) ||
        covers.length !== 2 ||
        covers[0] !== "target" ||
        covers[1] !== "english" ||
        sourceReleaseDigest === null ||
        !/^[a-f0-9]{64}$/.test(sourceReleaseDigest)
      ) {
        return null;
      }
      return {
        kind: "in_house",
        label: IN_HOUSE_DISPLAY_LABEL,
        sentenceId: sentence.sentence_id,
        sentenceRevisionId: sentence.sentence_revision_id,
      };
    }

    // Published v2 external records must use one of the known Tatoeba
    // profiles and their matching source/licence identity. Unknown profiles
    // fail closed; legacy callers without these identity fields remain valid.
    const hasPublishedIdentity =
      "rights_profile_id" in entry ||
      "source_id" in entry ||
      "side" in entry;
    if (hasPublishedIdentity) {
      const externalProfileMatches =
        entry.source_id === "tatoeba" &&
        ((entry.rights_profile_id === "tatoeba-cc0" &&
          entry.license_expression === "CC0-1.0") ||
          (entry.rights_profile_id === "tatoeba-cc-by-2.0-fr" &&
            entry.license_expression === "CC-BY-2.0-FR"));
      if (!externalProfileMatches) return null;
    }

    const license = entry.license_expression;
    if (license !== "CC-BY-2.0-FR" && license !== "CC0-1.0") {
      return null;
    }
    if (!safeUrl(entry.source_url, "tatoeba.org")) return null;
    if (!safeUrl(entry.license_url, "creativecommons.org")) return null;
    const contributor =
      typeof entry.contributor === "string" && entry.contributor.trim() !== ""
        ? entry.contributor.trim()
        : null;
    if (license === "CC-BY-2.0-FR" && !contributor) return null;

    return {
      sentenceId: sentence.sentence_id,
      sentenceRevisionId: sentence.sentence_revision_id,
      contributor,
      sourceUrl: entry.source_url,
      licenseExpression: license,
      licenseUrl: entry.license_url,
    };
  }

  return null;
}

function licenseName(expression: ClozeExternalAttribution["licenseExpression"]): string {
  return expression === "CC0-1.0" ? "CC0 1.0" : "CC BY 2.0 FR";
}

// Show just the label for each reason.
const FAILURE_OPTIONS: ReadonlyArray<{
  value: ClozeFailureClass;
  label: string;
}> = [
  { value: "target_recall", label: "I couldn't remember the word" },
  { value: "form_production", label: "I used the wrong form" },
  { value: "spelling", label: "I misspelled it" },
  { value: "surrounding_context", label: "The context was unclear" },
  // "This item is defective" moved to the sentence's own report flag (beta
  // kit item 8); defective_item stays a valid class for older clients.
];

/** Reveal copy per "almost" tier (cloze-enhance item 3). Each tier is named
 *  for the learner, not just recorded in evidence. */
const ALMOST_HEADINGS: Partial<Record<string, string>> = {
  diagnostic_form: "Right word, wrong form",
  orthographic_near_match: "Almost — check the spelling",
};

/** A typed answer as compared with the one sent before it: spaces that can't be
 *  seen don't make it a different text. */
/** How long a typed answer that isn't right yet waits, after Check, for the word's card and its hidden answers. */
export const WORD_CARD_WAIT_MS = 1500;

function sameText(left: string, right: string): boolean {
  const seen = (value: string) => value.normalize("NFC").trim().replace(/\s+/gu, " ");
  return seen(left) === seen(right);
}

function SentenceAttribution({
  attribution,
}: {
  attribution: ClozeAttribution;
}) {
  // Our own sentence names its product. Only what is shown: the stored label
  // stays, and stays the one that is compared.
  if (attribution.kind === "in_house") {
    return (
      <p className="text-xs leading-relaxed text-(--color-text-faint)">
        {PRODUCT.id === "omalang" ? `${PRODUCT.displayName} original example` : attribution.label}
      </p>
    );
  }

  const source = (
    <a
      href={attribution.sourceUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="font-bold underline decoration-current/35 underline-offset-2"
    >
      Tatoeba
    </a>
  );
  const license = (
    <a
      href={attribution.licenseUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="font-bold underline decoration-current/35 underline-offset-2"
    >
      {licenseName(attribution.licenseExpression)}
    </a>
  );

  if (attribution.licenseExpression === "CC0-1.0") {
    return (
      <details className="text-xs text-(--color-text-faint)">
        <summary className="cursor-pointer font-bold">Source details</summary>
        <p className="mt-2">Sentence from {source}. {license}.</p>
      </details>
    );
  }
  return (
    <p className="text-xs leading-relaxed text-(--color-text-faint)">
      Sentence by <span className="font-bold">{attribution.contributor}</span>
      {" via "}{source}. Licensed under {license}.
    </p>
  );
}

export function ClozeHomeEntry({
  typingEnabled,
  answerMode = "typed",
}: {
  typingEnabled: boolean;
  answerMode?: ClozeAnswerMode;
}) {
  if (!typingEnabled && answerMode === "typed") {
    return (
      <section className="rounded-2xl border border-(--color-border) bg-(--color-surface) px-4 py-4">
        <p className="font-extrabold">Practice sentences</p>
        <p className="mt-1 text-sm text-(--color-text-dim)">
          This pilot uses typing. Turn typing on or choose multiple choice in
          your{" "}
          <Link href="/settings" className="font-bold underline">
            study preference
          </Link>
          .
        </p>
      </section>
    );
  }
  return (
    <Link
      href="/cloze"
      className="group flex min-h-[72px] items-center justify-between gap-4 rounded-2xl border border-(--color-border) bg-(--color-surface) px-4 py-3 transition-colors hover:bg-(--color-surface-raised)"
    >
      <span>
        <span className="block font-extrabold">Practice sentences</span>
        <span className="mt-0.5 block text-xs font-semibold text-(--color-text-dim)">
          Recall familiar words in context
        </span>
      </span>
      <span aria-hidden className="text-xl text-(--color-accent-pop)">→</span>
    </Link>
  );
}

/**
 * Brings the field into sight inside the card. Where the keyboard leaves little room the field sticks there by itself
 * (ClozeLakeland.module.css): then the gap it fills comes into sight, and the English above it as far as there is room.
 */
function showField(field: HTMLInputElement | null): void {
  if (!field) return;
  const text = getComputedStyle(field).position === "sticky" ? field.closest(`.${styles.halves}`) : null;
  if (!text) return field.scrollIntoView?.({ block: "nearest" });
  // From the top, so that no more of the English goes than the gap needs.
  text.scrollTop = 0;
  text.querySelector('[aria-label="Missing words"]')?.scrollIntoView({ block: "nearest" });
}

/**
 * The on-screen keyboard's height while one is open, as --lk-kb and data-lk-keyboard on the root: the same two names
 * as on Type it (TypeView's useKeyboardInset), so the page ends where the keyboard starts and "Check answer" stands
 * just above it, on the Sentences page and in a Review. The field then comes back into sight inside the card.
 */
function useKeyboardRoom(active: boolean, field: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const root = document.documentElement;
    let last = 0;
    const clear = () => {
      root.style.removeProperty("--lk-kb");
      root.removeAttribute("data-lk-keyboard");
    };
    const update = () => {
      // A pinch-zoom shrinks the visual viewport too; a bar sliding away is under 100 px.
      const inset = viewport.scale > 1.01 ? 0
        : Math.max(root.clientHeight - viewport.height - viewport.offsetTop, window.__omalangImeInset ?? 0);
      const height = inset >= 100 ? Math.round(inset) : 0;
      if (height === last) return;
      last = height;
      if (height === 0) return clear();
      root.style.setProperty("--lk-kb", `${height}px`);
      root.setAttribute("data-lk-keyboard", "");
      if (document.activeElement === field.current) showField(field.current);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    window.addEventListener(ANDROID_IME_INSET_EVENT, update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      window.removeEventListener(ANDROID_IME_INSET_EVENT, update);
      clear();
    };
  }, [active, field]);
}

function isTypingInputActive(
  answerMode: ClozeAnswerMode, choicePrep: PresentationProps["choicePrep"], interaction: ClozeInteractionState,
): interaction is Extract<ClozeInteractionState, { phase: "answering" }> {
  return answerMode === "typed" && choicePrep === undefined && interaction.phase === "answering";
}

interface PresentationProps {
  language: LanguageCode;
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  /** The gap's own word card, once it has loaded: its hidden answers count when typed. */
  wordCard?: ClozeWordCard;
  attribution: ClozeAttribution;
  interaction: ClozeInteractionState;
  answerMode: ClozeAnswerMode;
  choicePrep?: "pending" | "error";
  onRetryChoices?: () => void;
  mcOptions?: { options: string[]; correctIndex: number };
  answer: string;
  /** A checked answer waits for the word's card. */
  waiting?: boolean;
  submittedAnswer?: string;
  pickedIndex?: number;
  /** The quiet grace replaces the mark beat for typed auto-accept. */
  autoAccepted?: boolean;
  /** A matching typed answer is accepted as it is typed (the card's copy says so). */
  acceptAsYouType?: boolean;
  busy: boolean;
  error: string | null;
  hintLevel?: number;
  onAnswerChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onCompositionStart?: (event: CompositionEvent<HTMLInputElement>) => void;
  onCompositionEnd?: (event: CompositionEvent<HTMLInputElement>) => void;
  onAnswerKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  onAnswerKeyUp?: (event: KeyboardEvent<HTMLInputElement>) => void;
  onExplicitSubmitPointer?: () => void;
  onExplicitSubmitKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  inputRef?: Ref<HTMLInputElement>;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onChooseOption: (index: number) => void;
  onChooseFailure: (failureClass: ClozeFailureClass) => void;
  onSoftMiss?: () => void;
  onConfirmFailure: () => void;
  /** Retries a frozen correct answer or pressed soft miss after a failed save. */
  onRetryRecord?: () => void;
  /** True once writing has begun; the reason radios cannot change. */
  recordLocked?: boolean;
  /** Outcome of the frozen record. */
  pendingRetry?: "correct" | "incorrect";
  onRequestHint: () => void;
  onAdvance: () => void;
  /** Captured with the answer and kept through the save. */
  modality?: AnswerModality;
  /**
   * The next build's look (ClozeLakeland.module.css): the same controls and
   * copy on the study surface, the sentence in serif with its source under
   * it, choices and Continue at the thumb. Off, today's card as it was.
   */
  lakeland?: boolean;
}

export function ClozeCardPresentation(props: PresentationProps) {
  const {
    sentence,
    occurrence,
    wordCard,
    attribution,
    language,
    interaction,
    answerMode,
    mcOptions,
    answer,
    busy,
    error,
    hintLevel = 0,
    recordLocked = false,
    pendingRetry,
  } = props;
  const parts = sentenceWithClozeBlank(sentence, occurrence);
  const outcome =
    interaction.phase === "feedback"
      ? interaction.outcome === "correct" ? "correct" : "wrong"
      : interaction.phase === "classifying"
        ? "wrong"
        : null;
  const { shown, pending, reduced, style } = useMarkBeat<"correct" | "wrong">(outcome, {
    skip: props.autoAccepted,
  });
  const markStyle: CSSProperties = {
    animation: reduced ? "none" : "cloze-mark-in var(--lk-mark-ease) ease-out both",
  };
  const correction = shown === "wrong" && interaction.phase === "classifying";
  const softMissRetry =
    error !== null &&
    pendingRetry === "incorrect" &&
    interaction.phase === "classifying" &&
    interaction.softMiss !== undefined;
  const heading = correction
    ? ALMOST_HEADINGS[interaction.answerMatch] ??
      (answerMode === "typed" && interaction.answerMatch === "no_match" ? "We wanted" : undefined)
    : undefined;
  const correctText = correction ? clozeCorrectionText(parts.answer, heading) : "";
  const verdictHeading = correction ? ALMOST_HEADINGS[interaction.answerMatch] : undefined;
  const correctionPause = useAnswerPause({
    outcome: correction ? "wrong" : null,
    restored: false,
    correctText,
    announcement: correction ? clozeCorrectionAnnouncement(correctText, heading !== undefined) : "",
    modality: props.modality ?? "pointer",
    onAdvance: props.onConfirmFailure,
    // Fast and Very fast use the chosen pace. Default and Manual wait.
    paceAutoAdvance: true,
    quickAutoAdvance: false,
    blocked: correction && error !== null,
    settleMs: reduced ? 0 : MARK_EASE_MS,
    typing: answerMode === "typed",
  });
  // The hint ladder describes the REQUIRED form, which is the reviewed surface
  // form rather than any accepted variant.
  const hint = answerMode === "typed" ? clozeHint(parts.answer, hintLevel) : null;
  const hintLabel =
    answerMode === "typed" ? nextClozeHintLabel(parts.answer, hintLevel) : null;
  const blank = Array.from(
    { length: occurrence.span.token_end - occurrence.span.token_start },
    () => "______"
  ).join(" ");
  const choiceMode = answerMode !== "typed";
  // A correct answer completes the sentence in every mode, and so does a
  // revealed wrong answer.
  const blankDisplay = shown === "correct" || correction ? parts.answer : blank;
  // A genuinely different accepted variant leaves a small record of what the
  // learner typed. Case and spacing differences classify as "exact" and add
  // nothing. Display only: trimmed, spaces collapsed, never stored (the
  // attempt carries answerMatch alone).
  const submitted = props.submittedAnswer;
  const typedAnswer =
    answerMode === "typed" && shown === "correct" && submitted !== undefined
      ? classifyClozeAnswerWithForm(submitted, occurrence, clozeHiddenAnswers(occurrence, wordCard))
      : null;
  const typedVerdict = typedAnswer?.classification;
  const variant = typedVerdict?.correct === true &&
    (typedVerdict.answerMatch === "accepted_variant" || typedVerdict.answerMatch === "optional_affix_variant")
    ? typedVerdict : null;
  // A hidden answer gets the note with the word we teach, but is never shown itself.
  const acceptedForm = variant !== null && variant.hidden !== true && submitted !== undefined ? submitted.trim().replace(/\s+/gu, " ") : "";
  const acceptedNote = variant !== null && submitted !== undefined
    ? acceptedAnswerNote({
        kind: variant.soft && !variant.hidden ? "soft" : "variant",
        typed: submitted, matched: typedAnswer?.matchedForm ?? parts.answer, taught: parts.answer,
      })
    : undefined;
  const multiword = blank.includes(" ");
  const missing = multiword ? "words" : "word";
  // Item 5: the meaning grid asks what the blank MEANS, so its options are
  // English and must be marked as such — a screen reader handed English glosses
  // in a lang="fi" span would pronounce them with Finnish phonology.
  const taskInstruction =
    answerMode === "typed"
      ? `Fill in the missing ${LANGUAGE_NAMES[language]} ${missing}.`
      : answerMode === "multiple_choice"
        ? `Pick the missing ${LANGUAGE_NAMES[language]} ${missing}.`
        : multiword
          ? "What do the missing words mean?"
          : "What does the missing word mean?";
  const choiceLang = answerMode === "english_definition" ? "en" : language;
  const failureOptions =
    interaction.phase === "classifying" && !interaction.suggestedFailureClass
      ? FAILURE_OPTIONS.filter(
          (option) =>
            option.value === "target_recall" ||
            option.value === "surrounding_context"
        )
      : FAILURE_OPTIONS;
  const lk = props.lakeland === true;
  const typing = isTypingInputActive(answerMode, props.choicePrep, interaction);
  const course = courseRow(language) !== null;
  const reviewedEnglish =
    course && typeof sentence.reviewed_english === "string" && sentence.reviewed_english.trim() !== ""
      ? sentence.reviewed_english
      : "";
  const englishSource = course
    ? (reviewedEnglish !== "" ? reviewedEnglish : sentence.english_text)
    : sentence.english_text;
  const translation = typeof englishSource === "string" && englishSource.trim() !== ""
    ? englishSource
    : "";
  const english = translation !== "" && (
    <p
      lang="en"
      className={lk ? styles.translation : "text-balance font-(family-name:--font-display) text-2xl font-extrabold leading-snug tracking-tight text-(--color-text-dim) sm:text-3xl"}
    >
      {translation}
    </p>
  );
  const source = <SentenceAttribution attribution={attribution} />;
  const feedback = interaction.phase === "feedback" && shown !== null && (
    <AnswerFeedback
      outcome={shown}
      correctText={shown === "wrong" || acceptedNote !== undefined ? parts.answer : ""}
      // The study pace moves on a right answer that carries no remark.
      // A right answer with a remark goes on with a wrong answer's time in Fast and Very fast only.
      paceAutoAdvance={shown === "correct"}
      quickAutoAdvance={false}
      spellingShown={acceptedNote !== undefined}
      settleMs={reduced ? 0 : MARK_EASE_MS}
      typing={answerMode === "typed"}
      submittedResponse={props.submittedAnswer === undefined ? undefined :
        <span lang={choiceLang}>{props.submittedAnswer}</span>}
      correctResponse={<span lang={language}>{parts.answer}</span>}
      onAdvance={props.onAdvance}
      modality={props.modality}
    />
  );

  const reasonBox = correction && interaction.phase === "classifying" && interaction.softMiss === undefined && (
    <details
      // Opened, its reasons come into sight.
      onToggle={lk ? (event) => { if (event.currentTarget.open) event.currentTarget.scrollIntoView?.({ block: "nearest" }); } : undefined}
      className={lk ? styles.reason : "rounded-2xl border border-(--color-border) bg-(--color-surface-raised) px-4 py-2 [&[open]]:pb-4"}>
      <summary className={lk ? styles.reasonSummary : "flex min-h-[44px] cursor-pointer items-center text-sm font-extrabold text-(--color-text-dim)"}>
        Tell us what was difficult (optional)
      </summary>
      <fieldset
        className={lk ? styles.reasonOptions : "mt-2 flex flex-col gap-2"}
        data-numbered-choices
        aria-label="Difficulty reason"
      >
        {interaction.suggestedFailureClass && (
          <p className={lk ? styles.reasonNote : "mb-1 text-xs font-semibold text-(--color-text-dim)"}>
            This is our guess. Change it if it&apos;s something else.
          </p>
        )}
        {failureOptions.map((option, index) => (
          <label
            key={option.value}
            className={lk ? styles.reasonOption : "flex cursor-pointer gap-3 rounded-2xl border border-(--color-border) bg-(--color-surface-raised) px-4 py-3 max-[400px]:[gap:8px] max-[400px]:[padding-inline:8px]"}
          >
            <input
              type="radio"
              name="cloze-failure"
              value={option.value}
              checked={interaction.failureClass === option.value}
              onChange={() => props.onChooseFailure(option.value)}
              data-choice-number={index + 1}
              aria-keyshortcuts={String(index + 1)}
              disabled={recordLocked}
              className={lk ? styles.radio : "mt-1 accent-(--color-accent-pop)"}
            />
            <span className={lk ? styles.reasonText : "min-w-0 flex-1"}>
              <span className={lk ? styles.reasonLine : "flex min-w-0 items-baseline gap-1 max-[400px]:[gap:4px]"}>
                <span aria-hidden className={lk ? styles.reasonNumber : "shrink-0 text-sm font-extrabold tabular-nums text-(--color-text-faint)"}>
                  {index + 1}.
                </span>
                <span className={lk ? undefined : "min-w-0 text-sm font-extrabold"}>
                  {option.label}
                </span>
              </span>
            </span>
          </label>
        ))}
      </fieldset>
    </details>
  );
  const continueButton = !softMissRetry && (
    <button
      type="button"
      data-cloze-continue=""
      data-look-action={lk ? "main" : undefined}
      ref={correctionPause.continueRef}
      onClick={correctionPause.resolve}
      disabled={busy}
      className={lk ? styles.primary : "min-h-[52px] rounded-2xl px-5 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-40"}
      style={lk ? undefined : { background: "var(--color-accent-gradient)" }}
      {...(correctionPause.showContinue
        ? {}
        : {
            "aria-hidden": "true" as const,
            inert: true,
            tabIndex: -1,
            style: { visibility: "hidden" as const },
          })}
    >
      Continue
    </button>
  );
  const compare = (
    <div className={lk ? styles.compare : "mt-2 grid gap-1"} data-cloze-compare="">
      {submitted !== undefined && (
        <p className={lk ? styles.compareRow : "flex flex-wrap justify-between gap-x-3"}>
          <span className={lk ? styles.compareLabel : "font-semibold text-(--color-text-dim)"}>You typed</span>
          <span lang={language} className={lk ? styles.compareValue : "font-bold"}>
            {submitted.trim().replace(/\s+/gu, " ")}
          </span>
        </p>
      )}
      <p className={lk ? styles.compareRow : "flex flex-wrap justify-between gap-x-3"}>
        <span className={lk ? styles.compareLabel : "font-semibold text-(--color-text-dim)"}>Correct</span>
        <span lang={language} className={lk ? styles.compareValue : "font-bold"}>{parts.answer}</span>
      </p>
    </div>
  );
  const softMissed = interaction.phase === "classifying" && interaction.softMiss !== undefined;
  const softMiss = (
    <>
      <button
        type="button"
        data-cloze-soft-miss=""
        aria-describedby="cloze-soft-status"
        onClick={(event) => {
          props.onSoftMiss?.();
          correctionPause.hold?.();
          event.currentTarget.closest("article")
            ?.querySelector<HTMLButtonElement>("[data-cloze-continue]")
            ?.focus();
        }}
        disabled={
          softMissed || recordLocked || busy || !props.onSoftMiss
        }
        className={lk ? styles.more : "rounded-2xl bg-(--color-surface-raised) px-4 py-2 text-sm font-extrabold text-(--color-text) disabled:opacity-50"}
        style={{ minHeight: 48 }}
      >
        I meant that too
      </button>
      <p id="cloze-soft-status" className={lk ? styles.softStatus : undefined} role="status" aria-live="polite" aria-atomic="true">
        {softMissed ? "Not counted against you." : ""}
      </p>
    </>
  );
  const savingLine = interaction.phase === "ready_to_record" && (
    <p aria-live="polite" className={lk ? styles.saving : "text-sm font-bold text-(--color-text-dim)"}>
      Saving attempt…
    </p>
  );
  const errorLine = error && (
    <p
      role="alert"
      className={lk ? styles.alert : "rounded-xl bg-(--color-grade-again-bg) px-3 py-2 text-sm font-bold text-(--color-grade-again)"}
    >
      {error}
    </p>
  );
  const retryButton = error && (pendingRetry === "correct" || softMissRetry) && (
    <button
      type="button"
      onClick={props.onRetryRecord}
      disabled={busy}
      autoFocus={softMissRetry}
      data-look-action={lk ? "main" : undefined}
      className={lk ? styles.primary : "min-h-[52px] rounded-2xl px-5 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-40"}
      style={lk ? undefined : { background: "var(--color-accent-gradient)" }}
    >
      Try again
    </button>
  );
  /** The old look: what comes after the answer, under it. */
  const after = (
    <>
      {correction && interaction.phase === "classifying" && (
        <section
          {...correctionPause.attrs}
          data-cloze-mark-in=""
          style={markStyle}
          className="flex flex-col gap-4"
        >
        {/* As on word cards: the verdict, what was typed, what is correct. An
            "almost" keeps its own heading in the verdict's place. */}
        {!choiceMode && (
          <div className="rounded-2xl bg-(--color-grade-again-bg) px-4 py-3">
            {verdictHeading ? (
              <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-(--color-text-faint)">
                {verdictHeading}
              </p>
            ) : (
              <p className="flex items-center gap-2 text-sm font-extrabold text-(--color-grade-again)">
                <span aria-hidden="true">×</span>
                Not quite
              </p>
            )}
            {compare}
          </div>
        )}
          {answerMode === "typed" && interaction.answerMatch === "no_match" && (
            softMiss
          )}
          {/* With choices Continue comes first. */}
          {choiceMode && continueButton}
          {reasonBox}
          {!choiceMode && continueButton}
        </section>
      )}

      {savingLine}

      {feedback}

      {errorLine}
      {retryButton}
    </>
  );

  // Report a problem. The sentence shows with its blank, so
  // opening the report never gives the answer away. A report made before
  // answering skips to the next sentence.
  const flag = (
    <ReportFlagButton
      className={lk ? styles.flag : undefined}
      label="Report a problem with this sentence"
      target={{
        screen: "sentence",
        concept: occurrence.learning_item.nid,
        card: { target: parts.answer, syns: [] },
        ids: {
          sentence_id: sentence.sentence_id,
          sentence_revision_id: sentence.sentence_revision_id,
          occurrence_id: occurrence.occurrence_id,
        },
        subject: (
          <>
            {translation !== "" && (
              <span lang="en" className="mb-1 block text-(--color-text-dim)">{translation}</span>
            )}
            <span lang={language} className="font-bold text-(--color-text)">
              {parts.before}______{parts.after}
            </span>
          </>
        ),
      }}
      onSent={(sent) => { if (sent.aboutItem && interaction.phase === "answering") props.onAdvance(); }}
    />
  );

  const markStyles = (
    <style>{`
      @keyframes cloze-mark-in {
        from { opacity: 0; transform: translateY(4px); }
        to { opacity: 1; transform: none; }
      }
      [data-cloze-choice] {
        position: relative;
        isolation: isolate;
      }
      [data-cloze-choice] > span {
        position: relative;
        z-index: 1;
      }
      [data-cloze-choice][data-lk-pressed] {
        outline: 2px solid var(--color-accent-pop);
        outline-offset: 2px;
        transform: scale(.98);
      }
      [data-cloze-choice][data-cloze-mark]::before {
        content: "";
        position: absolute;
        inset: 0;
        border: 2px solid var(--color-moss);
        border-radius: inherit;
        background: var(--color-grade-good-bg);
        animation: cloze-mark-in var(--lk-mark-ease) ease-out both;
        pointer-events: none;
      }
      [data-cloze-choice][data-cloze-mark="wrong"]::before {
        border-color: var(--color-grade-again);
        background: var(--color-grade-again-bg);
      }
      @media (prefers-reduced-motion: reduce) {
        [data-cloze-mark-in],
        [data-cloze-choice][data-cloze-mark]::before {
          animation: none !important;
        }
      }
    `}</style>
  );
  const notes = (
    <>
      {acceptedForm !== "" && (
        <p
          data-cloze-accepted-form=""
          className={lk ? styles.caption : "text-xs font-semibold text-(--color-text-dim)"}
        >
          Your answer: <span lang={language} className="font-bold">{acceptedForm}</span>
        </p>
      )}
      {acceptedNote && (
        <p
          {...(acceptedNote.form === undefined ? { "data-cloze-soft-note": "" } : { "data-cloze-we-teach": "" })}
          className={lk ? styles.caption : "text-xs font-semibold text-(--color-text-dim)"}
        >
          {acceptedNote.text}
          {acceptedNote.form !== undefined && (
            <>{" "}<span lang={language} className="font-bold">{acceptedNote.form}</span></>
          )}
        </p>
      )}
    </>
  );
  const field = (
    <input
      id="cloze-answer"
      lang={props.language}
      name="cloze-answer"
      value={answer}
      ref={props.inputRef}
      onChange={props.onAnswerChange}
      onCompositionStart={props.onCompositionStart}
      onCompositionEnd={props.onCompositionEnd}
      onKeyDown={props.onAnswerKeyDown}
      onKeyUp={props.onAnswerKeyUp}
      required
      placeholder={lk ? "Type here…" : undefined}
      maxLength={160}
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      disabled={busy}
      readOnly={props.waiting}
      className={lk ? styles.field : "min-h-[52px] rounded-2xl border border-(--color-border) bg-(--color-bg) px-4 text-lg font-bold outline-none transition focus:border-(--color-accent-pop)"}
    />
  );
  const hintLine = hint && hint.level > 0 && (
    <p
      aria-live="polite"
      className={lk ? styles.hint : "rounded-2xl bg-(--color-surface-raised) px-4 py-3 text-sm font-semibold text-(--color-text-dim)"}
    >
      <span className={lk ? styles.hintLabel : "mr-2 text-[11px] font-extrabold uppercase tracking-[0.1em] text-(--color-text-faint)"}>
        Hint
      </span>
      <span
        lang={language}
        className={lk ? `target-text ${styles.hintText}` : "target-text text-lg font-extrabold tracking-[0.18em]"}
      >
        {hint.text}
      </span>
    </p>
  );
  const hintButton = hintLabel && (
    <button
      type="button"
      onClick={props.onRequestHint}
      disabled={busy}
      className={lk ? styles.more : "self-start rounded-2xl bg-(--color-surface-raised) px-4 py-2 text-xs font-extrabold text-(--color-text-dim) disabled:opacity-50"}
    >
      {hint && hint.level > 0 ? "More hint" : "Hint"}: {hintLabel}
    </button>
  );
  const tries = !typing ? null : interaction.typedSubmissions === 0
      ? "Two tries."
      : "Not quite. 1 try left";
  const submit = (
    <button
      type="submit"
      form={lk ? ANSWER_FORM : undefined}
      onPointerDown={props.onExplicitSubmitPointer}
      onKeyDown={props.onExplicitSubmitKeyDown}
      disabled={busy || (lk && answer.trim() === "")}
      // A failed save has its own main button, "Try again".
      data-look-action={!lk ? undefined : retryButton ? "second" : "main"}
      className={lk ? styles.primary : "min-h-[48px] rounded-2xl px-5 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-50"}
      style={lk ? undefined : { background: "var(--color-accent-gradient)" }}
    >
      Check answer
    </button>
  );
  const options = mcOptions && (
    <div
      className={lk ? styles.grid : "session-choice-grid grid grid-cols-1 gap-2"}
      data-numbered-choices
      aria-label="Answer choices"
    >
      {mcOptions.options.map((option, index) => (
        <button
          key={option + index}
          type="button"
          disabled={busy}
          onClick={() => {
            if (!busy && !pending && interaction.phase === "answering") {
              props.onChooseOption(index);
            }
          }}
          data-cloze-choice=""
          data-lk-pressed={
            shown === null && index === props.pickedIndex ? "" : undefined
          }
          data-cloze-mark={
            shown !== null && index === mcOptions.correctIndex
              ? "correct"
              : shown === "wrong" && index === props.pickedIndex
                ? "wrong"
                : undefined
          }
          data-choice-number={index + 1}
          aria-keyshortcuts={String(index + 1)}
          className={lk ? styles.choice : "flex min-h-[44px] items-center gap-3 rounded-2xl bg-(--color-surface-raised) px-4 py-3 text-left text-base font-semibold text-(--color-text) transition-transform duration-75 active:scale-[.98] motion-reduce:active:scale-none disabled:opacity-50"}
        >
          <span
            aria-hidden
            className={lk ? styles.choiceNumber : "flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-black/15 text-xs font-bold tabular-nums"}
          >
            {index + 1}
          </span>
          <span
            lang={choiceLang}
            className={
              lk
                ? `${choiceLang === "en" ? "" : "target-text "}${styles.choiceText}`
                : choiceLang === "en"
                  ? "min-w-0"
                  : "target-text min-w-0"
            }
          >
            {choiceLang === "en" ? displayGloss(option) : option}
          </span>
        </button>
      ))}
    </div>
  );

  if (lk) {
    /** The lesson's card: with typing two halves, the sentence over its answer; with choices the sentence alone. */
    const halves = !choiceMode;
    const taskShown = typing || choiceMode;
    const filled = blankDisplay !== blank;
    return (
      <article style={style} className={styles.card} data-cloze-card={halves ? "typed" : "choices"}>
        {markStyles}
        <div className={styles.stage}>
          {correction && !choiceMode && (
            <p className={styles.verdict} data-cloze-verdict="">
              {verdictHeading ?? (
                <>
                  <span aria-hidden="true" className={styles.verdictMark}>×</span>
                  Not quite
                </>
              )}
            </p>
          )}
          <div className={styles.halves}>
            <div className={styles.prompt}>
              <div className={styles.englishRow}>
                {english}
                {flag}
              </div>
              <div className={styles.sentenceStack}>
                <p lang={language} className={`target-text ${styles.sentence}`}>
                  {parts.before}
                  <span
                    aria-label="Missing words"
                    data-cloze-mark-in={filled ? "" : undefined}
                    style={filled ? markStyle : undefined}
                    className={filled ? styles.filled : styles.blank}
                  >
                    {blankDisplay}
                  </span>
                  {parts.after}
                </p>
                {(choiceMode || filled) && (
                  // The line as it is in the other state (open or filled), unseen: the block is as tall as the taller
                  // one, so filling it moves nothing. Typed, only once filled: the answer isn't in the page before.
                  <p
                    aria-hidden="true"
                    data-cloze-sentence-keep=""
                    className={`target-text ${styles.sentence} ${styles.sentenceKeep}`}
                  >
                    {parts.before}
                    <span className={filled ? styles.blank : styles.filled}>{filled ? blank : parts.answer}</span>
                    {parts.after}
                  </p>
                )}
              </div>
              {/* Its line stays when the answer lands, so the sentence keeps its place. */}
              {typing
                ? <label htmlFor="cloze-answer" className={styles.label}>{taskInstruction}</label>
                : <p className={taskShown ? styles.label : `${styles.label} ${styles.labelKeep}`} aria-hidden={taskShown ? undefined : true}>{taskInstruction}</p>}
              <div className={styles.caption} data-cloze-attribution="">{source}</div>
            </div>
            {halves && (
              <>
                <div className={styles.rule} />
                <div className={styles.answer}>
                  {props.choicePrep === "pending" && (
                    <p role="status" aria-live="polite" className={styles.saving}>Preparing choices…</p>
                  )}
                  {props.choicePrep === "error" && <p role="alert" className={styles.alert}>Couldn&apos;t load choices.</p>}
                  {typing && (
                    <form
                      id={ANSWER_FORM}
                      onSubmit={props.onSubmit}
                      aria-busy={props.waiting || undefined}
                      className={styles.form}
                      data-tried={interaction.typedSubmissions > 0 ? "" : undefined}
                    >
                      {field}
                      {hintLine}
                      {hintButton}
                      <p className={styles.tries}>{tries}</p>
                    </form>
                  )}
                  {correction && interaction.phase === "classifying" && (
                    <section {...correctionPause.attrs} data-cloze-mark-in="" style={markStyle} className={styles.correction}>
                      {compare}
                      {interaction.answerMatch === "no_match" && softMiss}
                      {reasonBox}
                    </section>
                  )}
                  {shown === "correct" && variant === null && (
                    // The word as it stood in the field, in its place.
                    <p aria-hidden="true" lang={language} className={styles.answered}>{parts.answer}</p>
                  )}
                  {notes}
                </div>
              </>
            )}
          </div>
        </div>
        {choiceMode && options}
        {/* The page's one button: its place is the same before and after the answer. */}
        <div className={styles.dock}>
          {savingLine}
          {errorLine}
          {props.choicePrep === "error" && (
            <button type="button" onClick={props.onRetryChoices} data-look-action="main" className={styles.primary}>
              Try again
            </button>
          )}
          {typing && submit}
          {correction && !choiceMode && continueButton}
          {correction && choiceMode && (
            <section {...correctionPause.attrs} data-cloze-mark-in="" style={markStyle} className={styles.choiceCorrection}>
              {continueButton}
              {reasonBox}
            </section>
          )}
          {feedback && <div className={styles.feedback}>{feedback}</div>}
          {retryButton}
        </div>
      </article>
    );
  }

  return (
    <article style={style} className="overflow-hidden rounded-[28px] border border-(--color-border) bg-(--color-surface) shadow-[0_24px_70px_color-mix(in_srgb,var(--color-bg)_55%,transparent)]">
      {markStyles}
      <div className="flex items-center justify-between gap-3 border-b border-(--color-border) bg-(--color-surface-sunken-alt) py-1 pl-5 pr-2">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.16em] text-(--color-accent-pop)">
          {LANGUAGE_NAMES[language]} sentence
        </p>
        {flag}
      </div>
      <div className="flex flex-col gap-5 px-5 py-6 max-[400px]:[padding-inline:12px] sm:px-7 sm:py-8">
        <div className="flex flex-col gap-2">
          {english}
          <p
            lang={language}
            className="target-text text-balance font-(family-name:--font-display) text-2xl font-extrabold leading-snug tracking-tight sm:text-3xl"
          >
            {parts.before}
            <span
              aria-label="Missing words"
              data-cloze-mark-in={blankDisplay !== blank ? "" : undefined}
              style={blankDisplay !== blank ? markStyle : undefined}
              className="mx-1 inline-block rounded-lg border-b-2 border-(--color-accent-pop) bg-(--color-accent-pop)/8 px-2 py-0.5 text-(--color-accent-pop)"
            >
              {blankDisplay}
            </span>
            {parts.after}
          </p>
          {notes}
        </div>

        {props.choicePrep === "pending" && (
          <p role="status" aria-live="polite" className="text-sm font-bold text-(--color-text-dim)">
            Preparing choices…
          </p>
        )}
        {props.choicePrep === "error" && (
          <section className="flex flex-col gap-3">
            <p
              role="alert"
              className="rounded-xl bg-(--color-grade-again-bg) px-3 py-2 text-sm font-bold text-(--color-grade-again)"
            >
              Couldn't load choices.
            </p>
            <button
              type="button"
              onClick={props.onRetryChoices}
              className="min-h-[52px] rounded-2xl px-5 text-sm font-extrabold text-(--color-on-accent)"
              style={{ background: "var(--color-accent-gradient)" }}
            >
              Try again
            </button>
          </section>
        )}

        {typing && (
          <form onSubmit={props.onSubmit} aria-busy={props.waiting || undefined} className="flex flex-col gap-3">
            <label
              htmlFor="cloze-answer"
              className="text-sm font-bold leading-relaxed text-(--color-text)"
            >
              {taskInstruction}
            </label>
            {field}
            {hintLine}
            {hintButton}
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-semibold text-(--color-text-faint)">
                {tries}
              </p>
              {submit}
            </div>
          </form>
        )}

        {choiceMode && mcOptions && (
            <section className="flex flex-col gap-3">
              <p className="text-sm font-bold leading-relaxed text-(--color-text)">
                {taskInstruction}
              </p>
              {options}
            </section>
          )}

        {after}
        <div className="border-t border-(--color-border) pt-4">
          {source}
        </div>
      </div>
    </article>
  );
}

export function ClozeCard({
  language,
  sentence,
  occurrence,
  wordCard,
  wordCardPending = false,
  attribution,
  answerMode = "typed",
  mcOptions,
  choicePrep,
  onRetryChoices,
  onRecord,
  onClassifying,
  onAdvance,
  lakeland = false,
}: {
  language: LanguageCode;
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  /** The gap's own word card, once it has loaded: its hidden answers count when typed. */
  wordCard?: ClozeWordCard;
  /** That card is still loading: an answer that isn't right without it waits (WORD_CARD_WAIT_MS at most). */
  wordCardPending?: boolean;
  attribution: ClozeAttribution;
  answerMode?: ClozeAnswerMode;
  mcOptions?: { options: string[]; correctIndex: number };
  choicePrep?: "pending" | "error";
  onRetryChoices?: () => void;
  onClassifying?: () => void;
  onRecord: (
    attempt: ClozeResolvedAttempt,
    responseMs: number,
    hintLevel: number
  ) => Promise<void>;
  onAdvance: () => void;
  /** The next build's look (ClozeCardPresentation). */
  lakeland?: boolean;
}) {
  useTrackInputModality();
  const modalityRef = useRef<AnswerModality>("pointer");
  // The ready_to_record member: the payload frozen when writing begins.
  type ReadyToRecord = Extract<ClozeInteractionState, { phase: "ready_to_record" }>;
  const [interaction, setInteraction] = useState<ClozeInteractionState>(
    createClozeInteraction
  );
  const [answer, setAnswer] = useState("");
  const [submittedAnswer, setSubmittedAnswer] = useState<string>();
  const [pickedIndex, setPickedIndex] = useState<number>();
  const [hintLevel, setHintLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recordLocked, setRecordLocked] = useState(false);
  const [pendingRetry, setPendingRetry] = useState<"correct" | "incorrect">();
  const startedAt = useRef(Date.now());
  const recording = useRef(false);
  const pendingRef = useRef<{
    next: ReadyToRecord;
    responseMs: number;
    hintLevel: number;
  } | null>(null);
  // Auto-accept must fire exactly once per card: a second keystroke landing
  // between the accepting change event and the state commit would otherwise
  // submit twice and flicker the feedback surface.
  const autoAccepted = useRef(false);
  const graceRef = useRef<ReturnType<typeof createAutoAcceptGrace> | null>(null);
  const acceptRef = useRef<(value: string) => Promise<void>>(async () => undefined);
  // The Enter pressed with the accepting letter was meant as Check (lib/typedAutoAccept).
  const releaseEnter = useRef<(() => void) | null>(null);
  const composition = useRef(createClozeCompositionState());
  const answerInput = useRef<HTMLInputElement | null>(null);
  const explicitSubmitClick = useRef(false);
  const softMissChoice = useRef<ClozeInteractionState | null>(null);

  const typingInputActive = isTypingInputActive(answerMode, choicePrep, interaction);
  useKeyboardRoom(lakeland && typingInputActive, answerInput);
  // A long sentence scrolls inside its card: after the first miss the field and the line "1 try left" come into view.
  const oneTryLeft = lakeland && typingInputActive && interaction.phase === "answering" && interaction.typedSubmissions === 1;
  useEffect(() => {
    if (oneTryLeft) showField(answerInput.current);
  }, [oneTryLeft]);
  /** The checked answer that waits for the word's card. */
  const [held, setHeld] = useState<{ answer: string; modality: AnswerModality; at: number } | null>(null);
  const judgeRef = useRef<(answer: string, modality: AnswerModality, at?: number) => Promise<void>>(async () => undefined);
  useEffect(() => {
    if (!held) return;
    const judge = () => {
      setHeld(null);
      void judgeRef.current(held.answer, held.modality, held.at);
    };
    if (!typingInputActive) setHeld(null);
    else if (!wordCardPending) judge();
    else {
      const timer = setTimeout(judge, WORD_CARD_WAIT_MS);
      return () => clearTimeout(timer);
    }
  }, [held, typingInputActive, wordCardPending]);

  // Each new sentence starts at the top of the page, however far down the one
  // before it was read.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [occurrence.occurrence_id]);

  useEffect(() => {
    autoAccepted.current = false;
    pendingRef.current = null;
    softMissChoice.current = null;
    setRecordLocked(false);
    setPendingRetry(undefined);
    setPickedIndex(undefined);
    return () => {
      releaseEnter.current?.();
      releaseEnter.current = null;
    };
  }, [occurrence.occurrence_id, occurrence.sentence_revision_id]);

  // Discard the draft and first miss only once choices are ready, before a pick.
  useLayoutEffect(() => {
    if (answerMode === "typed") return;
    setAnswer("");
    setSubmittedAnswer(undefined);
  }, [answerMode]);

  useEffect(() => {
    if (!typingInputActive) return;
    const grace = createAutoAcceptGrace({
      quietMs: AUTO_ACCEPT_QUIET_MS,
      onAccept: (value: string) => void acceptRef.current(value),
    });
    graceRef.current = grace;
    const input = answerInput.current;
    const handleCompositionCancelEvent = () => {
      composition.current = cancelClozeComposition(composition.current);
      grace.cancel();
    };
    input?.addEventListener("compositioncancel", handleCompositionCancelEvent);
    return () => {
      input?.removeEventListener("compositioncancel", handleCompositionCancelEvent);
      grace.dispose();
      if (graceRef.current === grace) graceRef.current = null;
      composition.current = resetClozeCompositionState();
      explicitSubmitClick.current = false;
    };
  }, [typingInputActive, occurrence.occurrence_id, occurrence.sentence_revision_id]);

  async function persist(next: ClozeInteractionState, answeredAt = Date.now()): Promise<void> {
    if (recording.current) return;
    let pending = pendingRef.current;
    if (pending === null) {
      if (next.phase !== "ready_to_record") return;
      // Freeze the whole record on the first write. A retry reuses it, so a
      // later reason change or a new clock reading cannot alter what is written.
      pending = {
        next,
        responseMs: answeredAt - startedAt.current,
        hintLevel,
      };
      pendingRef.current = pending;
      setRecordLocked(true);
      setPendingRetry(next.attempt.outcome);
    }
    recording.current = true;
    setBusy(true);
    setError(null);
    let moveOn = false;
    try {
      await onRecord(pending.next.attempt, pending.responseMs, pending.hintLevel);
      // A wrong answer's correction was already on screen with its Continue:
      // one Continue records and moves on.
      if (pending.next.attempt.outcome === "incorrect") moveOn = true;
      else setInteraction(markClozeAttemptRecorded(pending.next));
      pendingRef.current = null;
      setRecordLocked(false);
      setPendingRetry(undefined);
    } catch {
      setError("Couldn't save this attempt. Try again.");
    } finally {
      recording.current = false;
      setBusy(false);
    }
    if (moveOn) onAdvance();
  }

  function selectDraft() {
    answerInput.current?.focus({ preventScroll: true });
    answerInput.current?.select();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!typingInputActive) return;
    const modality = captureAnswerModality();
    const explicitSubmit = explicitSubmitClick.current;
    explicitSubmitClick.current = false;
    if (composition.current.active) {
      return;
    }
    const submitGuard = consumeClozeSubmitGuard(composition.current);
    if (!explicitSubmit && submitGuard.suppressed) {
      composition.current = submitGuard.state;
      return;
    }
    if (explicitSubmit) {
      composition.current = releaseClozeEnterGuard(composition.current);
    }
    // An Enter racing the auto-accept must not submit the same answer again.
    if (held || busy || autoAccepted.current || interaction.phase !== "answering" || answer.trim() === "") return;
    graceRef.current?.cancel();
    if (wordCardPending && !classifyClozeAnswer(answer, occurrence, clozeHiddenAnswers(occurrence, wordCard)).correct) {
      setHeld({ answer, modality, at: Date.now() });
      return;
    }
    await judge(answer, modality);
  }

  async function judge(answer: string, modality: AnswerModality, answeredAt?: number) {
    if (interaction.phase !== "answering") return;
    const hidden = clozeHiddenAnswers(occurrence, wordCard);
    // The first miss stays in the field. The same text sent again is no new
    // answer: it does nothing and costs no try, unless the word's card came since and makes it right.
    if (interaction.typedSubmissions === 1 && submittedAnswer !== undefined && sameText(answer, submittedAnswer) &&
        !classifyClozeAnswer(answer, occurrence, hidden).correct) {
      selectDraft();
      return;
    }
    // Kept with this answer across the awaited save. Input during the save
    // must not replace it, and an early return must not replace it either.
    modalityRef.current = modality;
    setSubmittedAnswer(answer);
    const next = submitClozeAnswer(interaction, answer, occurrence, hidden);
    // After a first miss the text stays, selected, so typing replaces it.
    if (next.phase === "answering") selectDraft();
    else setAnswer("");
    if (next.phase === "ready_to_record") {
      await persist(next, answeredAt);
    } else {
      if (next.phase === "classifying" && next.answerMatch === "no_match") {
        answerInput.current?.blur();
      }
      if (next.phase === "classifying") onClassifying?.();
      setInteraction(next);
      setError(null);
    }
  }

  /** A correct draft resolves after the quiet grace, through the same
   *  submission and save as Check. Keep the accepted draft in the field
   *  until feedback replaces it. The grace replaces the mark beat (595). */
  async function autoAcceptIfCorrect(value: string) {
    if (!typingInputActive) return;
    if (busy || autoAccepted.current || interaction.phase !== "answering") return;
    if (!clozeAutoAcceptDecision(interaction, value, occurrence, clozeHiddenAnswers(occurrence, wordCard)).accept) return;
    modalityRef.current = captureAnswerModality();
    autoAccepted.current = true;
    releaseEnter.current?.();
    releaseEnter.current = holdEnterAfterAutoAccept(window);
    setSubmittedAnswer(value);
    const next = submitClozeAnswer(interaction, value, occurrence, clozeHiddenAnswers(occurrence, wordCard));
    if (next.phase === "ready_to_record") {
      await persist(next);
    } else {
      setInteraction(next);
      setError(null);
    }
  }

  acceptRef.current = autoAcceptIfCorrect;
  judgeRef.current = judge;

  function handleAnswerChange(event: ChangeEvent<HTMLInputElement>) {
    if (!typingInputActive) return;
    const value = event.target.value;
    // Update the controlled draft before any composition guard returns so the
    // learner sees the IME's current text throughout composition.
    setAnswer(value);
    const nativeEvent = event.nativeEvent as unknown as {
      isComposing?: boolean;
    };
    const result = handleClozeCompositionInput(
      composition.current,
      value,
      nativeEvent.isComposing === true
    );
    composition.current = result.state;
    if (result.evaluateValue === null) {
      graceRef.current?.cancel();
      return;
    }
    graceRef.current?.input(
      result.evaluateValue,
      !busy && !autoAccepted.current &&
        clozeAutoAcceptDecision(interaction, result.evaluateValue, occurrence, clozeHiddenAnswers(occurrence, wordCard)).accept
    );
  }

  function handleCompositionStart(event: CompositionEvent<HTMLInputElement>) {
    if (!typingInputActive) return;
    graceRef.current?.compositionStart();
    composition.current = startClozeComposition(
      composition.current,
      event.currentTarget.value
    );
  }

  function handleCompositionEnd(event: CompositionEvent<HTMLInputElement>) {
    if (!typingInputActive) return;
    const value = event.currentTarget.value;
    setAnswer(value);
    // A cancelled composition may report compositionend after restoring the
    // pre-composition value. Empty data alone is insufficient: it is the
    // restored-value check that distinguishes cancellation from a commit.
    const cancelled = isCancelledClozeComposition(
      composition.current,
      value,
      event.data
    );
    const result = endClozeComposition(
      composition.current,
      value,
      cancelled
    );
    composition.current = result.state;
    graceRef.current?.compositionEnd(
      result.evaluateValue ?? value,
      result.evaluateValue !== null && !busy && !autoAccepted.current &&
        clozeAutoAcceptDecision(interaction, result.evaluateValue, occurrence, clozeHiddenAnswers(occurrence, wordCard)).accept
    );
  }

  function markExplicitSubmit() {
    explicitSubmitClick.current = true;
    queueMicrotask(() => {
      explicitSubmitClick.current = false;
    });
  }

  function handleExplicitSubmitKeyDown(
    event: KeyboardEvent<HTMLButtonElement>
  ) {
    if (event.key === "Enter" || event.key === " ") markExplicitSubmit();
  }

  function handleAnswerKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const isEnter = event.key === "Enter" || event.keyCode === 13 || event.keyCode === 229;
    if (!isEnter) {
      composition.current = releaseClozeEnterGuard(composition.current);
      return;
    }
    if (
      shouldSuppressClozeEnter(composition.current, {
        isComposing: event.nativeEvent.isComposing,
        keyCode: event.keyCode,
      })
    ) {
      event.preventDefault();
    }
  }

  function handleAnswerKeyUp(event: KeyboardEvent<HTMLInputElement>) {
    const isEnter = event.key === "Enter" || event.keyCode === 13 || event.keyCode === 229;
    if (isEnter) composition.current = releaseClozeEnterGuard(composition.current);
  }

  async function handleChooseOption(index: number) {
    const modality = captureAnswerModality();
    if (busy || interaction.phase !== "answering" || !mcOptions || index < 0 || index >= mcOptions.options.length) return;
    modalityRef.current = modality;
    setPickedIndex(index);
    setSubmittedAnswer(mcOptions.options[index]);
    const next = submitClozeMultipleChoice(
      interaction,
      index === mcOptions.correctIndex
    );
    if (next.phase === "ready_to_record") {
      await persist(next);
    } else {
      if (next.phase === "classifying") onClassifying?.();
      setInteraction(next);
      setError(null);
    }
  }

  function handleRequestHint() {
    if (!typingInputActive) return;
    if (busy) return;
    const parts = sentenceWithClozeBlank(sentence, occurrence);
    setHintLevel((current) => nextClozeHint(parts.answer, current).level);
  }

  function handleChooseFailure(failureClass: ClozeFailureClass) {
    if (pendingRef.current !== null || softMissChoice.current !== null) return;
    setInteraction((current) =>
      chooseClozeFailureClass(current, failureClass)
    );
  }

  function handleSoftMiss() {
    if (
      busy || pendingRef.current !== null || softMissChoice.current !== null ||
      answerMode !== "typed" || submittedAnswer === undefined
    ) return;
    const next = chooseClozeSoftMiss(interaction, submittedAnswer);
    if (next === interaction) return;
    softMissChoice.current = next;
    setInteraction(next);
  }

  async function handleConfirmFailure() {
    if (busy) return;
    await persist(
      pendingRef.current?.next ??
      confirmClozeFailure(softMissChoice.current ?? interaction)
    );
  }

  return (
    <ClozeCardPresentation
      acceptAsYouType
      language={language}
      sentence={sentence}
      occurrence={occurrence}
      wordCard={wordCard}
      attribution={attribution}
      interaction={interaction}
      answerMode={answerMode}
      choicePrep={choicePrep}
      onRetryChoices={onRetryChoices}
      mcOptions={mcOptions}
      answer={answer}
      waiting={held !== null}
      submittedAnswer={submittedAnswer}
      pickedIndex={pickedIndex}
      autoAccepted={autoAccepted.current}
      busy={busy}
      error={error}
      hintLevel={hintLevel}
      onAnswerChange={(event) => void handleAnswerChange(event)}
      onCompositionStart={handleCompositionStart}
      onCompositionEnd={(event) => void handleCompositionEnd(event)}
      onAnswerKeyDown={handleAnswerKeyDown}
      onAnswerKeyUp={handleAnswerKeyUp}
      onExplicitSubmitPointer={markExplicitSubmit}
      onExplicitSubmitKeyDown={handleExplicitSubmitKeyDown}
      inputRef={answerInput}
      onSubmit={handleSubmit}
      onChooseOption={(index) => void handleChooseOption(index)}
      onChooseFailure={handleChooseFailure}
      onSoftMiss={handleSoftMiss}
      onConfirmFailure={handleConfirmFailure}
      onRetryRecord={() => void persist(pendingRef.current!.next)}
      recordLocked={recordLocked}
      pendingRetry={pendingRetry}
      onRequestHint={() => { if (!held) handleRequestHint(); }}
      onAdvance={() => {
        setHeld(null);
        onAdvance();
      }}
      modality={modalityRef.current}
      lakeland={lakeland}
    />
  );
}
