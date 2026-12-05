"use client";

import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CompositionEvent,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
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
import {
  chooseClozeFailureClass,
  chooseClozeSoftMiss,
  classifyClozeAnswer,
  clozeAutoAcceptDecision,
  confirmClozeFailure,
  createClozeInteraction,
  markClozeAttemptRecorded,
  sentenceWithClozeBlank,
  submitClozeAnswer,
  submitClozeMultipleChoice,
  type ClozeInteractionState,
  type ClozeResolvedAttempt,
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
import { useAnswerPause } from "../hooks/useAnswerPause";
import { useTrackInputModality } from "../hooks/useTrackInputModality";
import { captureAnswerModality, type AnswerModality } from "../lib/inputModality";
import {
  clozeCorrectionAnnouncement,
  clozeCorrectionText,
} from "../lib/studyPace";
import { AnswerFeedback } from "./AnswerFeedback";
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
        file.language === "fi"
          ? "polku-examples-fi"
          : file.language === "sv"
            ? "polku-examples-sv"
            : null;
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

// Each reason is its label alone: the cut the line under
// each one, which restated it.
const FAILURE_OPTIONS: ReadonlyArray<{
  value: ClozeFailureClass;
  label: string;
}> = [
  { value: "target_recall", label: "I couldn't recall the target" },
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

const ALMOST_DETAIL: Partial<Record<string, string>> = {
  diagnostic_form: "Use the form shown above.",
};

function SentenceAttribution({
  attribution,
}: {
  attribution: ClozeAttribution;
}) {
  if (attribution.kind === "in_house") {
    return (
      <p className="text-xs leading-relaxed text-(--color-text-faint)">
        {IN_HOUSE_DISPLAY_LABEL}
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

interface PresentationProps {
  language: LanguageCode;
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  attribution: ClozeAttribution;
  interaction: ClozeInteractionState;
  answerMode: ClozeAnswerMode;
  mcOptions?: { options: string[]; correctIndex: number };
  answer: string;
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
  const detail = correction ? ALMOST_DETAIL[interaction.answerMatch] : undefined;
  const correctText = correction ? clozeCorrectionText(parts.answer, heading, detail) : "";
  const correctionPause = useAnswerPause({
    outcome: correction ? "wrong" : null,
    restored: false,
    correctText,
    announcement: correction ? clozeCorrectionAnnouncement(correctText, heading !== undefined) : "",
    modality: props.modality ?? "pointer",
    onAdvance: props.onConfirmFailure,
    // A wrong sentence answer waits for Continue on every pace too.
    paceAutoAdvance: false,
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
  // Replace the blank with the answer after a correct response
  // or when a correction is shown. This applies to both
  // choice and typed answers.
  const blankDisplay = shown === "correct" || correction ? parts.answer : blank;
  // A genuinely different accepted variant leaves a small record of what the
  // learner typed. Case and spacing differences classify as "exact" and add
  // nothing. Display only: trimmed, spaces collapsed, never stored (the
  // attempt carries answerMatch alone).
  const submitted = props.submittedAnswer;
  const typedVerdict =
    answerMode === "typed" && shown === "correct" && submitted !== undefined
      ? classifyClozeAnswer(submitted, occurrence)
      : null;
  const acceptedForm =
    submitted !== undefined &&
    typedVerdict !== null &&
    typedVerdict.correct &&
    (typedVerdict.answerMatch === "accepted_variant" ||
      typedVerdict.answerMatch === "optional_affix_variant")
      ? submitted.trim().replace(/\s+/gu, " ")
      : "";
  const lookingFor = typedVerdict !== null && typedVerdict.correct && typedVerdict.alternative === true ? parts.answer : "";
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
  // The English sits under the sentence, between it and the answers (owner
  // ruling); its source follows it.
  const lk = props.lakeland === true;
  const english = sentence.english_text && (
    <p
      lang="en"
      className={lk ? styles.translation : "text-balance font-(family-name:--font-display) text-2xl font-extrabold leading-snug tracking-tight text-(--color-text-dim) sm:text-3xl"}
    >
      {sentence.english_text}
    </p>
  );
  const source = <SentenceAttribution attribution={attribution} />;
  const feedback = interaction.phase === "feedback" && shown !== null && (
    <AnswerFeedback
      outcome={shown}
      correctText={shown === "wrong" ? parts.answer : ""}
      paceAutoAdvance={false}
      quickAutoAdvance={false}
      settleMs={reduced ? 0 : MARK_EASE_MS}
      typing={answerMode === "typed"}
      submittedResponse={props.submittedAnswer === undefined ? undefined :
        <span lang={choiceLang}>{props.submittedAnswer}</span>}
      correctResponse={<span lang={language}>{parts.answer}</span>}
      onAdvance={props.onAdvance}
      modality={props.modality}
    />
  );

  return (
    <article style={style} className={lk ? styles.card : "overflow-hidden rounded-[28px] border border-(--color-border) bg-(--color-surface) shadow-[0_24px_70px_color-mix(in_srgb,var(--color-bg)_55%,transparent)]"}>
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
      <div className={lk ? styles.eyebrowRow : "flex items-center justify-between gap-3 border-b border-(--color-border) bg-(--color-surface-sunken-alt) py-1 pl-5 pr-2"}>
        <p className={lk ? styles.eyebrow : "text-[11px] font-extrabold uppercase tracking-[0.16em] text-(--color-accent-pop)"}>
          {LANGUAGE_NAMES[language]} sentence
        </p>
        {/* Report a problem (beta kit item 8). The sentence shows with its
            blank, so opening the report never gives the answer away. A
            report made before answering skips to the next sentence. */}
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
                <span lang={language} className="font-bold text-(--color-text)">
                  {parts.before}______{parts.after}
                </span>
                {sentence.english_text && (
                  <span lang="en" className="mt-1 block text-(--color-text-dim)">{sentence.english_text}</span>
                )}
              </>
            ),
          }}
          onSent={(sent) => { if (sent.aboutItem && interaction.phase === "answering") props.onAdvance(); }}
        />
      </div>
      <div className={lk ? styles.body : "flex flex-col gap-5 px-5 py-6 max-[400px]:[padding-inline:12px] sm:px-7 sm:py-8"}>
        <div className={lk ? styles.sentenceBlock : "flex flex-col gap-2"}>
          <p
            lang={language}
            className={lk ? `target-text ${styles.sentence}` : "target-text text-balance font-(family-name:--font-display) text-2xl font-extrabold leading-snug tracking-tight sm:text-3xl"}
          >
            {parts.before}
            <span
              aria-label="Missing words"
              data-cloze-mark-in={blankDisplay !== blank ? "" : undefined}
              style={blankDisplay !== blank ? markStyle : undefined}
              className={lk ? (blankDisplay === blank ? styles.blank : styles.filled) : "mx-1 inline-block rounded-lg border-b-2 border-(--color-accent-pop) bg-(--color-accent-pop)/8 px-2 py-0.5 text-(--color-accent-pop)"}
            >
              {blankDisplay}
            </span>
            {parts.after}
          </p>
          {english}
          {acceptedForm !== "" && (
            <p
              data-cloze-accepted-form=""
              className={lk ? styles.caption : "text-xs font-semibold text-(--color-text-dim)"}
            >
              Your answer: <span lang={language} className="font-bold">{acceptedForm}</span>
            </p>
          )}
          {lookingFor !== "" && (
            <p
              data-cloze-looking-for=""
              className={lk ? styles.caption : "text-xs font-semibold text-(--color-text-dim)"}
            >
              We were looking for: <span lang={language} className="font-bold">{lookingFor}</span>
            </p>
          )}
          {lk && (
            <div className={styles.caption} data-cloze-attribution="">
              {source}
            </div>
          )}
        </div>

        {interaction.phase === "answering" && answerMode === "typed" && (
          <form onSubmit={props.onSubmit} className={lk ? styles.form : "flex flex-col gap-3"}>
            <label
              htmlFor="cloze-answer"
              className={lk ? styles.label : "text-sm font-bold leading-relaxed text-(--color-text)"}
            >
              {taskInstruction}
            </label>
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
              maxLength={160}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={busy}
              className={lk ? styles.field : "min-h-[52px] rounded-2xl border border-(--color-border) bg-(--color-bg) px-4 text-lg font-bold outline-none transition focus:border-(--color-accent-pop)"}
            />
            {hint && hint.level > 0 && (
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
            )}
            {hintLabel && (
              <button
                type="button"
                onClick={props.onRequestHint}
                disabled={busy}
                className={lk ? styles.more : "self-start rounded-2xl bg-(--color-surface-raised) px-4 py-2 text-xs font-extrabold text-(--color-text-dim) disabled:opacity-50"}
              >
                {hint && hint.level > 0 ? "More hint" : "Hint"}: {hintLabel}
              </button>
            )}
            <div className={lk ? styles.formFoot : "flex items-center justify-between gap-3"}>
              <p className={lk ? styles.tries : "text-xs font-semibold text-(--color-text-faint)"}>
                {interaction.typedSubmissions === 0
                  ? props.acceptAsYouType
                    ? "Accepted on match; two submissions."
                    : "Two tries."
                  : "Not yet. 1 try left"}
              </p>
              <button
                type="submit"
                onPointerDown={props.onExplicitSubmitPointer}
                onKeyDown={props.onExplicitSubmitKeyDown}
                disabled={busy}
                className={lk ? styles.primary : "min-h-[48px] rounded-2xl px-5 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-50"}
                style={lk ? undefined : { background: "var(--color-accent-gradient)" }}
              >
                Check answer
              </button>
            </div>
          </form>
        )}

        {choiceMode && mcOptions && (
            <section className={lk ? styles.choices : "flex flex-col gap-3"}>
              <p className={lk ? styles.label : "text-sm font-bold leading-relaxed text-(--color-text)"}>
                {taskInstruction}
              </p>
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
                    className={lk ? styles.choice : "flex min-h-[44px] items-center gap-3 rounded-2xl bg-(--color-surface-raised) px-4 py-3 text-left text-base font-semibold text-(--color-text) transition-transform duration-75 active:scale-[.98] disabled:opacity-50"}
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
            </section>
          )}

        {correction && interaction.phase === "classifying" && (
          <section
            {...correctionPause.attrs}
            data-cloze-mark-in=""
            style={markStyle}
            className={lk ? styles.correction : "flex flex-col gap-4"}
          >
            <div className={lk ? undefined : "rounded-2xl bg-(--color-grade-again-bg) px-4 py-3"}>
              <p className={lk ? styles.label : "text-[11px] font-extrabold uppercase tracking-[0.1em] text-(--color-text-faint)"}>
                {heading ?? "Correct response"}
              </p>
              <p lang={language} className={lk ? styles.correctAnswer : "mt-1 text-xl font-extrabold"}>
                {parts.answer}
              </p>
              {/* Item 3b: a learner who produced the right lemma in the wrong
                  form already knows the word. What they are missing is the
                  inflection, so the required form is the lesson — naming the
                  tier and showing the form is the whole point of the tier. */}
              {ALMOST_DETAIL[interaction.answerMatch] && (
                <p className={lk ? styles.correctDetail : "mt-2 text-xs font-semibold leading-relaxed text-(--color-text-dim)"}>
                  {ALMOST_DETAIL[interaction.answerMatch]}
                </p>
              )}
            </div>
            {answerMode === "typed" && interaction.answerMatch === "no_match" && (
              <>
                <button
                  type="button"
                  data-cloze-soft-miss=""
                  aria-describedby="cloze-soft-status"
                  onClick={(event) => {
                    props.onSoftMiss?.();
                    event.currentTarget.closest("section")
                      ?.querySelector<HTMLButtonElement>("[data-cloze-continue]")
                      ?.focus();
                  }}
                  disabled={
                    interaction.softMiss !== undefined || recordLocked || busy ||
                    !correctionPause.showContinue || !props.onSoftMiss
                  }
                  className={lk ? styles.more : "rounded-2xl bg-(--color-surface-raised) px-4 py-2 text-sm font-extrabold text-(--color-text) disabled:opacity-50"}
                  style={{ minHeight: 48 }}
                >
                  I meant that too
                </button>
                <p id="cloze-soft-status" role="status" aria-live="polite" aria-atomic="true">
                  {interaction.softMiss !== undefined ? "Not counted against you." : ""}
                </p>
              </>
            )}
            {/* The reason is optional: the correction and one Continue come first. */}
            {interaction.softMiss === undefined && (
            <details className={lk ? styles.reason : "rounded-2xl border border-(--color-border) bg-(--color-surface-raised) px-4 py-2 [&[open]]:pb-4"}>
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
                    Suggested from the answer match. Change it if another reason
                    fits better.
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
            )}
            {!softMissRetry && (
              <button
                type="button"
                data-cloze-continue=""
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
            )}
          </section>
        )}

        {interaction.phase === "ready_to_record" && (
          <p aria-live="polite" className={lk ? styles.saving : "text-sm font-bold text-(--color-text-dim)"}>
            Saving attempt…
          </p>
        )}

        {feedback && (lk ? <div className={styles.feedback}>{feedback}</div> : feedback)}

        {error && (
          <p
            role="alert"
            className={lk ? styles.alert : "rounded-xl bg-(--color-grade-again-bg) px-3 py-2 text-sm font-bold text-(--color-grade-again)"}
          >
            {error}
          </p>
        )}
        {error && (pendingRetry === "correct" || softMissRetry) && (
          <button
            type="button"
            onClick={props.onRetryRecord}
            disabled={busy}
            autoFocus={softMissRetry}
            className={lk ? styles.primary : "min-h-[52px] rounded-2xl px-5 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-40"}
            style={lk ? undefined : { background: "var(--color-accent-gradient)" }}
          >
            Try again
          </button>
        )}
        {!lk && (
          <div className="border-t border-(--color-border) pt-4">
            {source}
          </div>
        )}
      </div>
    </article>
  );
}

export function ClozeCard({
  language,
  sentence,
  occurrence,
  attribution,
  answerMode = "typed",
  mcOptions,
  onRecord,
  onAdvance,
  lakeland = false,
}: {
  language: LanguageCode;
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  attribution: ClozeAttribution;
  answerMode?: ClozeAnswerMode;
  mcOptions?: { options: string[]; correctIndex: number };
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

  useEffect(() => {
    composition.current = resetClozeCompositionState();
    autoAccepted.current = false;
    explicitSubmitClick.current = false;
    pendingRef.current = null;
    softMissChoice.current = null;
    setRecordLocked(false);
    setPendingRetry(undefined);
    setPickedIndex(undefined);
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
      autoAccepted.current = false;
      explicitSubmitClick.current = false;
      releaseEnter.current?.();
      releaseEnter.current = null;
    };
  }, [answerMode, occurrence.occurrence_id, occurrence.sentence_revision_id]);

  async function persist(next: ClozeInteractionState): Promise<void> {
    if (recording.current) return;
    let pending = pendingRef.current;
    if (pending === null) {
      if (next.phase !== "ready_to_record") return;
      // Freeze the whole record on the first write. A retry reuses it, so a
      // later reason change or a new clock reading cannot alter what is written.
      pending = {
        next,
        responseMs: Date.now() - startedAt.current,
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

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const modality = captureAnswerModality();
    const explicitSubmit = explicitSubmitClick.current;
    explicitSubmitClick.current = false;
    if (composition.current.active) {
      event.preventDefault();
      return;
    }
    const submitGuard = consumeClozeSubmitGuard(composition.current);
    if (!explicitSubmit && submitGuard.suppressed) {
      event.preventDefault();
      composition.current = submitGuard.state;
      return;
    }
    if (explicitSubmit) {
      composition.current = releaseClozeEnterGuard(composition.current);
    }
    event.preventDefault();
    // An Enter racing the auto-accept must not submit the same answer again.
    if (busy || autoAccepted.current || interaction.phase !== "answering" || answer.trim() === "") return;
    graceRef.current?.cancel();
    // Kept with this answer across the awaited save. Input during the save
    // must not replace it, and an early return must not replace it either.
    modalityRef.current = modality;
    setSubmittedAnswer(answer);
    const next = submitClozeAnswer(interaction, answer, occurrence);
    setAnswer("");
    if (next.phase === "ready_to_record") {
      await persist(next);
    } else {
      if (next.phase === "classifying" && next.answerMatch === "no_match") {
        answerInput.current?.blur();
      }
      setInteraction(next);
      setError(null);
    }
  }

  /** A correct draft resolves after the quiet grace, through the same
   *  submission and save as Check. Keep the accepted draft in the field
   *  until feedback replaces it. The grace replaces the mark beat (595). */
  async function autoAcceptIfCorrect(value: string) {
    if (busy || autoAccepted.current || interaction.phase !== "answering") return;
    if (!clozeAutoAcceptDecision(interaction, value, occurrence).accept) return;
    modalityRef.current = captureAnswerModality();
    autoAccepted.current = true;
    releaseEnter.current?.();
    releaseEnter.current = holdEnterAfterAutoAccept(window);
    setSubmittedAnswer(value);
    const next = submitClozeAnswer(interaction, value, occurrence);
    if (next.phase === "ready_to_record") {
      await persist(next);
    } else {
      setInteraction(next);
      setError(null);
    }
  }

  acceptRef.current = autoAcceptIfCorrect;

  function handleAnswerChange(event: ChangeEvent<HTMLInputElement>) {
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
        clozeAutoAcceptDecision(interaction, result.evaluateValue, occurrence).accept
    );
  }

  function handleCompositionStart(event: CompositionEvent<HTMLInputElement>) {
    graceRef.current?.compositionStart();
    composition.current = startClozeComposition(
      composition.current,
      event.currentTarget.value
    );
  }

  function handleCompositionEnd(event: CompositionEvent<HTMLInputElement>) {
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
        clozeAutoAcceptDecision(interaction, result.evaluateValue, occurrence).accept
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
      setInteraction(next);
      setError(null);
    }
  }

  function handleRequestHint() {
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
      attribution={attribution}
      interaction={interaction}
      answerMode={answerMode}
      mcOptions={mcOptions}
      answer={answer}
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
      onRequestHint={handleRequestHint}
      onAdvance={onAdvance}
      modality={modalityRef.current}
      lakeland={lakeland}
    />
  );
}
