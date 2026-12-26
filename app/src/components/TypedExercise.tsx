"use client";

import { PRODUCT } from "@/lib/product";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useMarkBeat } from "@/hooks/useMarkBeat";
import { typedStepCopy } from "./patternProductionCopy";
import { FragmentLine, type FragmentPrompt } from "@/components/FragmentLine";
import { CARD_CONTROLS_SELECTOR, ToastDock } from "@/components/ToastDock";
import { MARK_EASE_MS } from "@/lib/markBeat";
import { useFocusPromptOnMount } from "@/lib/announce";
import { useTrackInputModality } from "@/hooks/useTrackInputModality";
import { type LessonMember, shownQuestion } from "@/lib/content";
import { useAudioAnswered } from "@/lib/audio/armed";
import { useRestoredAnswer } from "@/lib/audio/restoredAnswer";
import { getEventLanguage } from "@/lib/events";
import { typedHiddenAnswers } from "@/lib/typedHiddenAnswers";
import { checkTypedAnswer, gradeTypedAnswer, languageHint, matchedHiddenVariant, typedAnswerIsPrimary, validHiddenAnswers, type TypedAnswerGrade } from "@/lib/answerCheck";
import { captureAnswerModality, type AnswerModality } from "@/lib/inputModality";
import { isPoliteAnswer } from "@/lib/politeForms";
import { getStoredForgivingCase } from "@/lib/settings";
import { acceptedAnswerNote } from "@/lib/typedAnswerNotes";
import { TargetText } from "@/components/TargetText";
import { hasUsageNote, RegisterChip, UsageFrameNote, UsageNoteSlot } from "@/components/WordUsageNotes";
import { TeachingCueSide } from "@/components/EnglishSide";
import { AnswerFeedback } from "@/components/AnswerFeedback";
import { useExerciseCheckpoint } from "@/components/ExerciseCheckpoint";
import type { SnapshotFor } from "@/lib/exerciseCheckpoint";
import {
  AUTO_ACCEPT_QUIET_MS, createAutoAcceptGrace,
  checkTypedSnapshot, hintTypedSnapshot, MAX_HINT_LETTERS, revealTypedSnapshot, holdEnterAfterAutoAccept, typeIntoSnapshot, type TypedAnswerMatch,
} from "@/lib/typedAutoAccept";
import styles from "@/components/ForestStudy.module.css";
import { useLakelandSteps } from "@/components/LakelandSessionViews";
import {
  bareTargetForTyping,
  cardTargetParts,
  typingPrefixes,
} from "@/lib/gender";
import { joinMarker } from "@/lib/joinedArticle";

export interface TypedAttemptResult {
  correct: boolean;
  hintUsed: boolean;
  typedSubmissions: number;
  responseMs: number;
  /** The course's hidden variant that made the answer right. For the attempt record only. */
  hiddenVariant?: string;
}

/* ---------------------------------------------------------------------- */
/* TYPED (touch point 5)                                                  */
/* ---------------------------------------------------------------------- */

/** Presentation only. A protected form can win outright or tie a public exact match. */
function concealWordAnswer(
  value: string, grade: TypedAnswerGrade | null,
  { member, hiddenAnswers, correctText, publicSyns, protectedForms, caseInsensitive, optionalPrefix, language }: {
    member: LessonMember;
    hiddenAnswers: string[] | undefined;
    correctText: string;
    publicSyns: string[];
    protectedForms: string[];
    caseInsensitive: boolean;
    optionalPrefix: string | readonly string[] | null;
    language: string;
  },
): boolean {
  const options = { optionalPrefix, language };
  // Misses (including Show answer) and practice have no saved success grade to reuse.
  const full = grade ?? gradeTypedAnswer(value, member.target, member.syns, caseInsensitive,
    { ...options, hiddenAnswers });
  if (full === "wrong") return false;
  if (gradeTypedAnswer(value, member.target, publicSyns, caseInsensitive, options) !== full) return true;
  if (full !== "exact") return false;

  const submitted = value.trim().normalize("NFC");
  if (submitted === member.target.trim().normalize("NFC") || submitted === correctText.normalize("NFC")) return false;
  // Only the target can shed its own article. Keep every protected form in a synonym slot.
  return gradeTypedAnswer(value, "", protectedForms, caseInsensitive, options) === "exact";
}

/** Keep the checkpoint verbatim. Only a canonical primary can stay in a graded drill's pending field. */
export function typedFeedbackPresentation({
  value, correctText, result, isHiddenDrill, typedGrade, matchedHidden, acceptedMiss, concealWord = false,
}: {
  value: string;
  correctText: string;
  result: { correct: boolean } | null;
  isHiddenDrill: boolean;
  typedGrade: TypedAnswerGrade | null;
  matchedHidden: boolean;
  acceptedMiss: boolean;
  concealWord?: boolean;
}) {
  const ordinary = { displayValue: value, preferTarget: false, omitComparison: false, omitSubmittedResponse: false };
  if (!result) return ordinary;
  if (concealWord) return { displayValue: "", preferTarget: true, omitComparison: true, omitSubmittedResponse: true };
  if (!isHiddenDrill) return { ...ordinary, preferTarget: matchedHidden };
  const suppress = result.correct ? matchedHidden || typedGrade === "exact" : acceptedMiss;
  if (!suppress) return ordinary;

  const canonical = result.correct && !matchedHidden && value.trim().normalize("NFC") === correctText.normalize("NFC");
  return { displayValue: canonical ? value : "", preferTarget: true, omitComparison: true, omitSubmittedResponse: true };
}

/**
 * Event-free typed exercise. Show English and ask for the target.
 * - Typing accepts the primary form after a quiet pause. Synonyms and soft
 *   misses need Enter or Check. Respelled answers wait for Continue.
 * - Case: forgiving (insensitive) unless the "Forgiving case" setting is
 *   OFF (src/lib/settings.ts). Diacritics strict, except per-language rules (answerCheck.ts).
 * - HINT: up to two letters per appearance, both with one assisted-answer
 *   penalty. Showing the answer gives a miss without submitting the draft.
 * `onResult(correct, hintUsed)` fires after the reveal beat — callers own
 * event appending and hint-as-miss accounting.
 */
export function TypedExercise({
  member,
  onResult,
  affirmationIndex = 0,
  flag,
  known,
  learn,
  prompt,
  standaloneFragment = false,
}: {
  member: LessonMember;
  onResult: (result: TypedAttemptResult) => void;
  affirmationIndex?: number;
  /** The next build places the report flag and "Already knew" itself. */
  flag?: ReactNode;
  known?: ReactNode;
  /** A lesson's learn step (the next build): `known` stays, pinned at the bottom. */
  learn?: boolean;
  /**
   * FRAGMENT-TYPING: the step asks for one part of a line. The line is shown around the field, the field is named and
   * described by it and the cue, and `member` is the part alone (grading, Hint and the answer all read the part).
   */
  prompt?: FragmentPrompt;
  standaloneFragment?: boolean;
}) {
  useTrackInputModality();
  const modalityRef = useRef<AnswerModality>("pointer");
  useFocusPromptOnMount();
  const { views } = useLakelandSteps();
  const controlRegion = useRef<HTMLDivElement>(null);
  const promptId = useId();
  const lang = getEventLanguage();
  const parts = cardTargetParts(member, lang);
  const correctText = joinMarker(parts.article ?? parts.infinitiveMarker, parts.value);
  // One value for an ordinary card; a list for a card with lines, kept the same between renders
  // because the quiet-pause acceptance below restarts when it changes.
  const optionalPrefix = useMemo(() => typingPrefixes(member, lang), [member, lang]);
  const hintTarget = bareTargetForTyping(member, lang);
  const hiddenAnswers = useMemo(() => typedHiddenAnswers(member, lang), [member, lang]);
  const {state, update, restored} = useExerciseCheckpoint(
    {kind: "typed", nid: member.nid, target: member.target, syns: member.syns, hiddenAnswers, optionalPrefix, language: lang},
    () => ({
      schema: 1, kind: "typed", nid: member.nid,
      caseInsensitive: getStoredForgivingCase(), value: "", result: null,
      hintUsed: false, typedSubmissions: 0,
    }),
  );
  const hintsRef = useRef<number>(state.hintUsed ? MAX_HINT_LETTERS : 0);
  const [hintsGiven, setHintsGiven] = useState(hintsRef.current);
  const {value, result, hintUsed} = state;
  const hidden = result && hiddenAnswers?.length ? validHiddenAnswers(hiddenAnswers) : [];
  const isWord = !prompt && !standaloneFragment;
  const isHiddenDrill = Boolean(prompt && hidden.length > 0);
  const typedGrade = result?.correct
    ? gradeTypedAnswer(value, member.target, member.syns, state.caseInsensitive,
        {optionalPrefix, language: lang, hiddenAnswers})
    : null;
  // Fragments keep their own hidden-answer and pending-field rules.
  const matchedHidden = !isWord && typedGrade !== null && hidden.length > 0 &&
    gradeTypedAnswer(value, member.target, member.syns, state.caseInsensitive, {optionalPrefix, language: lang}) !== typedGrade;
  let concealWord = false;
  let concealRetry: ((retry: string) => boolean) | undefined;
  let publicSyns = member.syns;
  if (isWord && result) {
    if (!PRODUCT.flags.synonyms) publicSyns = [];
    const protectedForms = !PRODUCT.flags.synonyms && member.syns.length
      ? hidden.concat(validHiddenAnswers(member.syns)) : hidden;
    if (protectedForms.length) {
      const context = {
        member, hiddenAnswers, correctText, publicSyns, protectedForms, caseInsensitive: state.caseInsensitive, optionalPrefix, language: lang,
      };
      concealWord = concealWordAnswer(value, typedGrade, context);
      concealRetry = retry => concealWordAnswer(retry, null, context);
    }
  }
  const spelling = !concealWord && !matchedHidden && (typedGrade === "spelling" || typedGrade === "soft")
    ? typedGrade : undefined;
  // Only a public form can supply a spelling correction. Prefer the primary on equal tiers.
  const candidates = isWord ? publicSyns : member.syns;
  const matchedForm = spelling === undefined || candidates.length === 0 ? undefined
    : [member.target, ...candidates].find((form) =>
        gradeTypedAnswer(value, form, [], state.caseInsensitive, {optionalPrefix, language: lang}) === spelling);
  const spellingText = matchedForm !== undefined && matchedForm !== member.target ? matchedForm : undefined;
  const polite = typedGrade !== null && spelling === undefined && isPoliteAnswer({
    typed: value, target: member.target, others: member.syns.concat(hidden), grade: typedGrade,
    caseInsensitive: state.caseInsensitive, optionalPrefix, language: lang,
  });
  const restoredFeedback = useRef(restored && result !== null).current;
  const [autoAccepted, setAutoAccepted] = useState(false);
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restoredFeedback || autoAccepted });
  const inputRef = useRef<HTMLInputElement>(null);
  const startedAt = useRef(Date.now());
  const revealed = shown !== null;
  useRestoredAnswer(member, restoredFeedback);
  useAudioAnswered(member, revealed);
  const graceRef = useRef<ReturnType<typeof createAutoAcceptGrace> | null>(null);
  const composingRef = useRef(false);

  useEffect(() => { inputRef.current?.focus(); }, []);

  // Check's own verdict; typing reuses it to accept a match (lib/typedAutoAccept). The course language turns on its
  // optional subject pronouns (lib/proDrop, PRODROP-GRADING): word card, review and Pattern typed steps all grade here.
  const matches = useCallback<TypedAnswerMatch>((draft, caseInsensitive) =>
    checkTypedAnswer(draft, member.target, member.syns, caseInsensitive, {optionalPrefix, language: lang, hiddenAnswers}),
  [member.target, member.syns, hiddenAnswers, optionalPrefix, lang]);
  const softMiss = useCallback<TypedAnswerMatch>((draft, caseInsensitive) =>
    gradeTypedAnswer(draft, member.target, member.syns, caseInsensitive, {optionalPrefix, language: lang, hiddenAnswers}) === "soft",
  [member.target, member.syns, hiddenAnswers, optionalPrefix, lang]);
  // Typing accepts the PRIMARY form only, at once, whatever longer synonym starts with it; a synonym is accepted on
  // Check or Enter. Check above still takes every accepted form.
  const acceptsNow = useCallback<TypedAnswerMatch>((draft: string, caseInsensitive: boolean) =>
    typedAnswerIsPrimary(draft, member.target, caseInsensitive, {optionalPrefix, language: lang}),
  [member.target, optionalPrefix, lang]);
  const elapsed = useCallback(() => Date.now() - startedAt.current, []);
  // The Enter pressed with the matching letter was meant as Check: hold it
  // briefly so it doesn't also Continue past the resting answer.
  const releaseEnter = useRef<(() => void) | null>(null);
  useEffect(() => () => releaseEnter.current?.(), []);
  const acceptingUpdate = useCallback((transition: (previous: SnapshotFor<"typed">) => SnapshotFor<"typed">) => {
    let accepted = false;
    update(previous => {
      const next = transition(previous);
      accepted = previous.result === null && next.result !== null && next.result.correct;
      return next;
    });
    if (accepted) {
      setAutoAccepted(true);
      modalityRef.current = captureAnswerModality();
      releaseEnter.current = holdEnterAfterAutoAccept(window);
    }
  }, [update]);

  useEffect(() => {
    const grace = createAutoAcceptGrace({
      quietMs: AUTO_ACCEPT_QUIET_MS,
      onAccept: (draft: string): void => {
        acceptingUpdate(previous =>
          previous.result === null &&
          previous.value === draft &&
          acceptsNow(previous.value, previous.caseInsensitive)
            ? checkTypedSnapshot(previous, matches, elapsed, softMiss)
            : previous
        );
      },
    });
    graceRef.current = grace;
    const input = inputRef.current;
    const compositionStart = (): void => {
      composingRef.current = true;
      grace.compositionStart();
    };
    const compositionEnd = (): void => {
      composingRef.current = false;
      if (input) {
        grace.compositionEnd(input.value, acceptsNow(input.value, state.caseInsensitive));
      }
    };
    input?.addEventListener("compositionstart", compositionStart);
    input?.addEventListener("compositionend", compositionEnd);
    return () => {
      input?.removeEventListener("compositionstart", compositionStart);
      input?.removeEventListener("compositionend", compositionEnd);
      grace.dispose();
      if (graceRef.current === grace) graceRef.current = null;
      composingRef.current = false;
    };
  }, [acceptingUpdate, acceptsNow, matches, elapsed, softMiss, state.caseInsensitive]);

  const handleAdvance = useCallback(() => {
    if (!result) return;
    // Worked out here, not saved: the checkpoint keeps its shape. Only the course file's own list counts.
    const hiddenVariant = result.correct
      ? matchedHiddenVariant(value, member.target, member.syns, state.caseInsensitive,
          {optionalPrefix, language: lang, hiddenAnswers: member.hidden_answers})
      : undefined;
    onResult(hiddenVariant === undefined ? result : { ...result, hiddenVariant });
  }, [onResult, result, value, member, state.caseInsensitive, optionalPrefix, lang]);

  const handleChange = useCallback((next: string) => {
    update(previous => {
      if (previous.result) return previous;
      // Save the draft immediately; only its acceptance waits for quiet.
      const draft = typeIntoSnapshot(previous, next, () => false, elapsed);
      graceRef.current?.input(draft.value, acceptsNow(draft.value, draft.caseInsensitive));
      return draft;
    });
  }, [update, acceptsNow, elapsed]);

  const handleSubmit = useCallback((event?: React.FormEvent) => {
    event?.preventDefault();
    if (composingRef.current) return;
    graceRef.current?.cancel();
    modalityRef.current = captureAnswerModality();
    update(previous => checkTypedSnapshot(previous, matches, elapsed, softMiss));
  }, [update, matches, elapsed, softMiss]);

  const handleReveal = useCallback(() => {
    if (composingRef.current) return;
    graceRef.current?.cancel();
    modalityRef.current = captureAnswerModality();
    update(previous => revealTypedSnapshot(previous, elapsed));
  }, [update, elapsed]);

  const handleHint = useCallback(() => {
    if (hintsRef.current >= MAX_HINT_LETTERS) return;
    const given = hintsRef.current;
    if (composingRef.current) return;
    graceRef.current?.cancel();
    modalityRef.current = captureAnswerModality();
    update(previous => {
      if (previous.result) return previous;
      const draft = hintTypedSnapshot(previous, given,
        (value, caseInsensitive) => languageHint(lang).hintNextInput(value, hintTarget, caseInsensitive), () => false, elapsed);
      if (draft === previous) return previous;
      hintsRef.current = given + 1;
      setHintsGiven(given + 1);
      graceRef.current?.input(draft.value, draft.result === null && acceptsNow(draft.value, draft.caseInsensitive));
      return draft;
    });
    inputRef.current?.focus();
  }, [update, hintTarget, acceptsNow, elapsed, lang]);

  const acceptedMiss = result?.correct === false && isHiddenDrill && matches(value, state.caseInsensitive);
  const { displayValue, preferTarget, omitComparison, omitSubmittedResponse } = typedFeedbackPresentation({
    value, correctText, result, isHiddenDrill, typedGrade, matchedHidden, acceptedMiss, concealWord,
  });
  if (views) {
    return (
      <views.TypeView
        standaloneFragment={standaloneFragment}
        preferTarget={preferTarget}
        omitComparison={omitComparison}
        clearRetryOnCorrect={concealRetry ?? isHiddenDrill}
        spelling={spelling}
        spellingText={spellingText}
        polite={polite}
        member={member}
        lang={lang}
        value={displayValue}
        result={result}
        autoAccepted={autoAccepted}
        hintUsed={hintUsed}
        restored={restoredFeedback}
        affirmationIndex={affirmationIndex}
        inputRef={inputRef}
        onChange={handleChange}
        onSubmit={handleSubmit}
        onHint={handleHint}
        onReveal={handleReveal}
        hintsLeft={MAX_HINT_LETTERS - hintsGiven}
        checkRetry={v => matches(v, state.caseInsensitive)}
        onAdvance={handleAdvance}
        modality={modalityRef.current}
        flag={flag}
        known={known}
        learn={learn}
        prompt={prompt}
      />
    );
  }

  const copy = typedStepCopy(prompt, standaloneFragment);
  return (
    <div ref={controlRegion} className={`${styles.exercise} flex flex-1 flex-col gap-3`} style={style}>
      <ToastDock dock={controlRegion} actions={controlRegion} controls={CARD_CONTROLS_SELECTOR} />
      <div className={`${styles.studyCard} ${styles.typedCard} chunky-card relative flex min-h-[220px] flex-1 flex-col items-center justify-center gap-4 overflow-hidden rounded-[18px] px-6 py-8 text-center`}>
        <span className="flex max-w-full flex-wrap items-center justify-center gap-1.5 px-[calc(48px-0.75rem)]">
          <span className={`${styles.promptMeta} rounded-full bg-(--color-surface-raised) px-3.5 py-1.5 text-xs font-bold text-(--color-text-dim)`}>
            {copy.instruction}
          </span>
          <RegisterChip member={member} revealed={revealed} />
          {hasUsageNote(member) && <UsageNoteSlot member={member} revealed={revealed} />}
        </span>
        <TeachingCueSide
          member={member}
          lang={lang}
          as="h2"
          id={prompt ? `${promptId}-cue` : undefined}
          className="text-3xl font-extrabold leading-[1.15] tracking-tight"
        />
        {prompt && <FragmentLine prompt={prompt} lang={lang} id={`${promptId}-line`} className="text-xl font-semibold leading-snug" />}
        {!revealed ? (
          <form onSubmit={handleSubmit} className={`${styles.typedForm} flex w-full max-w-xs flex-col gap-2`}>
            <input
              ref={inputRef}
              type="text"
              lang={lang}
              aria-label={copy.field}
              aria-describedby={prompt ? `${promptId}-cue ${promptId}-line` : undefined}
              inputMode="text"
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={4096}
              value={displayValue}
              readOnly={pending}
              onChange={(e) => handleChange(e.target.value)}
              placeholder={pending && preferTarget ? "" : "Type here…"}
              className={`${styles.typedInput} min-h-[44px] w-full rounded-2xl border-2 border-(--color-card-border) bg-(--color-surface-sunken) px-4 py-3 text-center text-lg font-semibold text-(--color-text) outline-none focus:border-(--color-accent)`}
            />
            <div className={`${styles.actionRow} review-action-row flex gap-2`}>
              <button
                type="button"
                onClick={handleHint}
                disabled={pending || hintsGiven >= MAX_HINT_LETTERS}
                className={`${styles.secondaryButton} min-h-[44px] flex-1 rounded-2xl border border-(--color-border-hairline) px-4 py-2 text-sm font-bold transition-transform duration-75 active:scale-[.97] motion-reduce:active:scale-none ${
                  hintUsed
                    ? "text-(--color-grade-hard)"
                    : "text-(--color-text-dim) hover:bg-(--color-surface-raised)"
                }`}
                title={hintsGiven === 0 ? "Fill in the next letter" : hintsGiven < MAX_HINT_LETTERS ? "Fill in one more letter" : "No more hints"}
              >
                Hint
              </button>
              <button
                type="submit"
                disabled={pending || !value.trim()}
                className={`${styles.primaryButton} primary-action min-h-[44px] flex-1 rounded-2xl px-6 py-2 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-40`}
                style={{ background: "var(--color-accent-gradient)" }}
              >
                Check
              </button>
            </div>
          </form>
        ) : shown ? (
          <>
          <UsageFrameNote member={member} lang={lang} />
          <AnswerFeedback
            restored={restoredFeedback}
            submittedResponse={omitSubmittedResponse ? undefined : <span lang={lang}>{value || "No answer"}</span>}
            outcome={shown.correct ? "correct" : "wrong"}
            correctText={shown.correct && !spelling ? "" : (spellingText ?? correctText)}
            modality={modalityRef.current}
            settleMs={reduced ? 0 : MARK_EASE_MS}
            typing
            correctResponse={
              shown.correct && !spelling ? undefined : (
                <TargetText lang={lang} text={shownQuestion(spellingText ?? correctText, { language: lang, id: member.nid, bare: member.target })} className="text-xl font-extrabold text-(--color-text)" />
              )
            }
            onAdvance={handleAdvance}
            affirmationIndex={affirmationIndex}
            note={acceptedAnswerNote({
              kind: spelling ?? (polite ? "polite" : undefined), typed: value, matched: spellingText ?? member.target, taught: spellingText ?? correctText,
            })}
            noteLang={lang}
          />
          </>
        ) : null}
      </div>
    </div>
  );
}
