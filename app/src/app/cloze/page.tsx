"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ClozeCard } from "@/components/ClozeCard";
import { CLOZE_SET_SIZE, ClozeSetSummary, clozeSetProgress, type PracticedSentence } from "@/components/ClozeSetSummary";
import { SessionExitControl } from "@/components/SessionExitControl";
import { SessionStageBar } from "@/components/SessionStageBar";
import { Button } from "@/components/ui/Button";
import uiStyles from "@/components/ui/ui.module.css";
import { SessionProgressBar } from "@/components/SessionProgressBar";
import { holdClozeLock } from "@/lib/offline/clozeLock";
import { whenFirstInteractive } from "@/lib/offline/firstInteractive";
import {
  type ClozeOccurrence,
  type ClozeSentence,
} from "@/lib/clozeContent";
import {
  CLOZE_ENTRY_ERROR,
  resolveClozeEntry,
} from "@/lib/clozeSessionEntry";
import type { RenderableClozeAttribution } from "@/lib/clozeStaticAttribution";
import { emitSentenceExposed } from "@/lib/grammarExposure";
import {
  ContentVersionChangedError,
  getStoredLanguage,
  LANGUAGE_NAMES,
  type LanguageCode,
} from "@/lib/content";
import { buildClozeAttemptPayload, recordClozeAttempt, recordClozeReview, sentenceWithClozeBlank, type ClozeResolvedAttempt } from "@/lib/clozeAttempt";
import { claimClozeRecord, freezeClozeAttemptRecord, runClozeRecord, type ClozeRecordProgress } from "@/lib/clozeRecordProgress";
import { applyLocalReview, clozeDueSnapshot, clozeLaneSnapshot } from "@/lib/scheduler";
import { clozeExposureSnapshot, clozeLemmaExposures } from "@/lib/clozeExposure";
import {
  clozeDiagnosticFormsEnabled,
  memberDiagnosticForms,
  pickDiagnosticForms,
  usableDiagnosticForms,
} from "@/lib/clozeForms";

import { loadStoredSentence, prepareSentenceOfflineShell } from "@/lib/sentenceStorage";
import {
  appendPreparedAttempt,
  buildAttemptEvent,
  lockEventLanguage,
  unlockEventLanguage,
  type ReviewEvent,
} from "@/lib/events";
import {
  getStoredClozeAnswerMode,
  getStoredTypingExercisesEnabled,
  type ClozeAnswerMode,
} from "@/lib/studyPreferences";
import { TYPING_MODALITY } from "@/lib/suspendableModalities";
import { useModalitySuspension } from "@/lib/useModalitySuspension";
import { PaceMenuItem } from "@/components/PaceMenuItem";
import { ModalitySuspensionControl } from "@/components/ModalitySuspensionControl";
import { ReportAppProblemMenuItem } from "@/components/ReportProblem";
import { SessionSettingsMenuItem } from "@/components/SessionSettingsMenuItem";
import { buildClozeChoices, loadClozeTarget } from "@/lib/distractors";
import { clozeChoiceSource, primeClozeChoiceSource } from "@/lib/clozeChoiceSource";
import { LessonMiniTrail, type MiniTrailUnit } from "@/components/LakelandLessonHeader";
import styles from "@/components/ClozeLakeland.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import type { UnlockEmblem as UnlockEmblemComponent } from "@/components/lakeland/UnlockEmblem";

interface ActiveCloze {
  language: LanguageCode;
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  attribution: RenderableClozeAttribution;
  contentVersion: string;
  presentationId: string;
  mcOptions?: { options: string[]; correctIndex: number };
}

type PageState =
  | { status: "checking_preference" }
  | { status: "typing_disabled" }
  | { status: "loading" }
  | { status: "active"; cloze: ActiveCloze }
  | { status: "complete" }
  | { status: "set_complete" }
  | { status: "unavailable" }
  | { status: "error"; message: string };

declare global {
  interface Window {
    /** Read-only scheduling observable for browser qualification runs. */
    polkuClozeScheduling?: {
      lane: typeof clozeLaneSnapshot;
      due: typeof clozeDueSnapshot;
      exposure: typeof clozeExposureSnapshot;
    };
  }
}

const EXIT_TARGET = {
  origin: "home",
  href: "/",
  label: "Return to Home",
} as const;

/** The next build's header counts the set in sentences (a lesson's, in words). */
const SENTENCES: MiniTrailUnit = { one: "sentence", other: "sentences" };

/**
 * The next build's empty state carries the Sentences emblem, as Home's Sentences row does. It is fetched only when
 * this state shows, so sentence practice loads nothing more; its box keeps
 * the space, and a failed fetch (offline) leaves it empty.
 */
function SentencesEmblem() {
  const [Emblem, setEmblem] = useState<typeof UnlockEmblemComponent | null>(null);
  useEffect(() => {
    let live = true;
    import("@/components/lakeland/UnlockEmblem").then(
      (module) => { if (live) setEmblem(() => module.UnlockEmblem); },
      () => undefined,
    );
    return () => { live = false; };
  }, []);
  return (
    <span className={styles.emblem} aria-hidden="true">
      {Emblem && <Emblem kind="sentences" silhouette={false} />}
    </span>
  );
}

export default function ClozePage() {
  const [language, setLanguage] = useState<LanguageCode | null>(null);
  const [answerMode, setAnswerMode] = useState<ClozeAnswerMode>("typed");
  const [sessionAnswerMode, setSessionAnswerMode] =
    useState<ClozeAnswerMode | null>(null);
  const [state, setState] = useState<PageState>({
    status: "checking_preference",
  });
  // Sets of ten (calm pace): the sentences worked through in this set, for
  // a stable progress target and the set's summary.
  const [practiced, setPracticed] = useState<PracticedSentence[]>([]);
  const practicedCount = useRef(0);
  // Frozen when this sentence's writes begin. A retry resumes after the last
  // write that landed and keeps the first call's payload.
  const recordProgress = useRef<ClozeRecordProgress<ClozeResolvedAttempt, ClozeAnswerMode, ReviewEvent> | null>(null);
  // The set has ended (its summary shows): a change of answer mode from the
  // summary's menu (typing paused) waits for Another set instead of adding an
  // eleventh sentence to this one.
  const setEnded = useRef(false);
  const visitedOccurrences = useRef(new Set<string>());
  const requestVersion = useRef(0);
  const storageSession = useRef("");
  const { active: typingSuspended } = useModalitySuspension(TYPING_MODALITY);
  // The next build's look (ClozeLakeland.module.css): the lesson's header and
  // study surface. Off, today's page as it was.
  const lakeland = useNextBuild();

  /**
   * Typed cloze falls back to MULTIPLE CHOICE while typing is suspended.
   *
   * The learner said "I can't type right now, keep me going" — blocking the
   * exercise would defeat the entire request. This differs deliberately from
   * the standing preference being off, which still shows the wall below: that
   * is a considered configuration the app asks you to resolve, whereas a
   * suspension is a temporary situation to be worked around.
   *
   * Cloze can substitute mid-session with no risk because each card is
   * independent — there is no queue whose shape depends on the answer mode.
   */
  const effectiveAnswerMode: ClozeAnswerMode =
    sessionAnswerMode ??
    (answerMode === "typed" && typingSuspended ? "multiple_choice" : answerMode);

  const loadNext = useCallback(async () => {
    if (!language) return;
    const request = ++requestVersion.current;
    setState({ status: "loading" });
    try {
      if (!storageSession.current) storageSession.current = crypto.randomUUID();
      const entry = await resolveClozeEntry(language, storageSession.current, [...visitedOccurrences.current], {
        // Multiple choice needs the blank's chunk: start locating it while
        // the worker selects, not after (a device new to this course version
        // fetches the locator, or failing that the index, in parallel).
        onSelecting: effectiveAnswerMode !== "typed"
          ? (courseVersion, knownCards) => {
            if (courseVersion !== undefined && knownCards > 0) primeClozeChoiceSource(language, courseVersion);
          }
          : undefined,
      });
      if (request !== requestVersion.current) return;
      if (entry.status === "searching") {
        window.setTimeout(() => { if (request === requestVersion.current) void loadNext(); }, 100);
        return;
      }
      if (entry.status === "exhausted") {
        if (visitedOccurrences.current.size > 0) setEnded.current = true;
        setState({
          status: visitedOccurrences.current.size === 0 ? "unavailable" : "complete",
        });
        return;
      }
      if (entry.status === "error") throw new Error(entry.message);
      const selection = { candidate: { sentence: entry.sentence, occurrence: entry.occurrence } };
      const formsOn = clozeDiagnosticFormsEnabled();
      // The word's own wrong forms (brief r2): the guarded list feeds grading's
      // "right word, wrong form"; the exposure ramp decides how many become options.
      const formsFor = (member: { df?: unknown }) => {
        const { sentence, occurrence } = selection.candidate;
        return usableDiagnosticForms({
          forms: memberDiagnosticForms(member),
          language,
          surface: occurrence.surface_form,
          accepted: occurrence.accepted_answers,
          visibleTokens: sentence.tokens
            .filter((token) => token.token_index < occurrence.span.token_start || token.token_index >= occurrence.span.token_end)
            .map((token) => token.display_surface),
        });
      };
      const pack = { version: entry.root };
      const attribution = entry.attribution;
      let mcOptions: ActiveCloze["mcOptions"];
      if (effectiveAnswerMode !== "typed") {
        // Answer choices come from the blank's own lesson chunk, located
        // without the course index (bugs 1 and 5, 2026-09-27): typically one
        // small request after the sentence, instead of the multi-megabyte
        // index and, whenever a lesson word ran short, every chunk.
        //
        // Both choice modes share that pool. They differ only
        // in what is offered: the target-language form that fills the blank, or
        // the English meaning of the word that belongs there.
        //
        // The english_definition arm is currently UNREACHABLE:
        // 2026-07-21 dropped that mode from the picker, and clozeAnswerMode()
        // degrades any stored value naming it. It is kept, with its options
        // builder and tests, because the machinery is correct and its
        // plausible home is a standalone vocabulary quiz that shows no
        // sentence translation. WHY IT WAS DROPPED, so nobody re-enables it
        // without re-deciding: a cloze card always shows the English, which
        // gives away MEANING but not FORM — so target-language MC stays hard
        // while a meaning grid asks for the one thing already on screen. That
        // is structural redundancy; distractor tuning cannot fix it.
        const source = await clozeChoiceSource(language, entry.courseVersion);
        let optionOccurrence = selection.candidate.occurrence;
        if (formsOn) {
          // The same chunk the choices load: no extra request.
          const { member } = await loadClozeTarget(source, selection.candidate.occurrence.learning_item.nid);
          const usable = formsFor(member);
          const exposures = await clozeLemmaExposures(language, selection.candidate.occurrence.learning_item.nid);
          selection.candidate.occurrence = { ...selection.candidate.occurrence, diagnostic_forms: usable };
          optionOccurrence = { ...selection.candidate.occurrence, diagnostic_forms: pickDiagnosticForms(usable, exposures) };
        }
        mcOptions = await buildClozeChoices({
          mode: effectiveAnswerMode === "english_definition" ? "english" : "target",
          language,
          sentence: selection.candidate.sentence,
          occurrence: optionOccurrence,
          seed: selection.candidate.occurrence.occurrence_id,
          source,
        });
      }
      if (request !== requestVersion.current) return;
      const presentationId = `cloze:${language}:${selection.candidate.sentence.sentence_revision_id}:${selection.candidate.occurrence.occurrence_id}`;
      if (formsOn && effectiveAnswerMode === "typed") {
        // Typed grading's "right word, wrong form" needs the word's forms. Load
        // them after the card renders so typed mode never waits on the chunk.
        void (async () => {
          const source = await clozeChoiceSource(language, entry.courseVersion);
          const { member } = await loadClozeTarget(source, selection.candidate.occurrence.learning_item.nid);
          const usable = formsFor(member);
          if (usable.length === 0 || request !== requestVersion.current) return;
          setState((current) => current.status === "active" && current.cloze.presentationId === presentationId
            ? { ...current, cloze: { ...current.cloze, occurrence: { ...current.cloze.occurrence, diagnostic_forms: usable } } }
            : current);
        })().catch(() => { /* forms are optional feedback */ });
      }
      setState({
        status: "active",
        cloze: {
          language,
          sentence: selection.candidate.sentence,
          occurrence: selection.candidate.occurrence,
          attribution,
          contentVersion: pack.version,
          presentationId,
          mcOptions,
        },
      });
    } catch (error) {
      // The course was re-shipped and this session's version is gone: the
      // next try starts a new session, which reads the current version.
      if (error instanceof ContentVersionChangedError) storageSession.current = "";
      if (request !== requestVersion.current) return;
      setState({
        status: "error",
        message: CLOZE_ENTRY_ERROR,
      });
    }
  }, [effectiveAnswerMode, language]);

  useEffect(() => {
    setLanguage(getStoredLanguage());
    setAnswerMode(getStoredClozeAnswerMode());
  }, []);

  /**
   * Browser-observable debug read (spec acceptance 6). The cloze lane is
   * derived state with no UI surface of its own, so a qualification run can
   * only prove "the occurrence is scheduled" by reading it back here after
   * answering a blank. Read-only and page-scoped; never writes.
   */
  useEffect(() => {
    if (!language) return;
    window.polkuClozeScheduling = {
      lane: () => clozeLaneSnapshot(language),
      due: () => clozeDueSnapshot(language),
      exposure: () => clozeExposureSnapshot(language),
    };
    return () => {
      delete window.polkuClozeScheduling;
    };
  }, [language]);

  useEffect(() => {
    if (state.status !== "active") return;
    return whenFirstInteractive(() => {
      void prepareSentenceOfflineShell().catch(() => {});
    });
  }, [state.status]);

  useEffect(() => {
    if (!language) return;
    return holdClozeLock(language);
  }, [language]);

  useEffect(() => {
    if (state.status !== "active") return;
    const { sentence, language: activeLanguage, presentationId } = state.cloze;
    void emitSentenceExposed({
      language: activeLanguage,
      sessionId: storageSession.current || "cloze-session",
      presentationId,
      sentenceId: sentence.sentence_id,
      sentenceRevisionId: sentence.sentence_revision_id,
      displayText: sentence.display_text,
      sourceMode: "cloze",
    }).catch(() => {});
  }, [state]);

  useEffect(() => {
    if (!language) return;
    lockEventLanguage(language);
    if (setEnded.current) {
      // The summary stays; the next set is answered in the new mode.
    } else if (effectiveAnswerMode !== "typed" || getStoredTypingExercisesEnabled()) {
      setState({ status: "loading" });
      void loadNext();
    } else {
      setState({ status: "typing_disabled" });
    }
    return () => {
      requestVersion.current++;
      unlockEventLanguage();
    };
  }, [effectiveAnswerMode, language, loadNext]);

  async function handleRecord(
    attempt: ClozeResolvedAttempt,
    responseMs: number,
    hintLevel: number
  ): Promise<void> {
    if (state.status !== "active") {
      throw new Error("No active cloze attempt");
    }
    const { cloze } = state;
    // Scheduling evidence leads analytical evidence: the review event the
    // cloze lane replays is appended first, then the attempt record. The
    // payload freezes on the first call for this key; a retry resumes after
    // the last write that landed.
    const progress = claimClozeRecord(
      recordProgress.current,
      `${cloze.occurrence.occurrence_id}:${practicedCount.current}`,
      { attempt, answerMode: effectiveAnswerMode, responseMs, hintLevel },
    );
    recordProgress.current = progress;
    await runClozeRecord(progress, {
      review: (p) => recordClozeReview({
        sentence: cloze.sentence,
        occurrence: cloze.occurrence,
        attempt: p.attempt,
        answerMode: p.answerMode,
        hintLevel: p.hintLevel,
      }),
      attempt: (p) => {
        const input = {
          sentence: cloze.sentence,
          occurrence: cloze.occurrence,
          clozeContentVersion: cloze.contentVersion,
          attempt: p.attempt,
          answerMode: p.answerMode,
          responseMs: p.responseMs,
          hintLevel: p.hintLevel,
        };
        if (
          p.answerMode === "typed" &&
          p.attempt.outcome === "incorrect" &&
          p.attempt.answerMatch === "no_match" &&
          p.attempt.softMiss !== undefined
        ) {
          const event = freezeClozeAttemptRecord(progress, () => buildAttemptEvent({
            concept: cloze.occurrence.learning_item.nid,
            payload: buildClozeAttemptPayload(input),
          }));
          return appendPreparedAttempt(event);
        }
        return recordClozeAttempt(input);
      },
    });
    recordProgress.current = null;
    // Keep the in-session lane fresh: without this, due delivery and the
    // debug read would show pre-answer state until the next full reload.
    if (progress.review) applyLocalReview(progress.review);
    visitedOccurrences.current.add(cloze.occurrence.occurrence_id);
    const parts = sentenceWithClozeBlank(cloze.sentence, cloze.occurrence);
    const item: PracticedSentence = {
      key: `${cloze.occurrence.occurrence_id}:${practicedCount.current}`,
      before: parts.before,
      answer: parts.answer,
      after: parts.after,
      english: cloze.sentence.english_text || null,
      correct: progress.payload.attempt.outcome === "correct",
      softMiss:
        progress.payload.answerMode === "typed" &&
        progress.payload.attempt.outcome === "incorrect" &&
        progress.payload.attempt.answerMatch === "no_match" &&
        progress.payload.attempt.softMiss !== undefined,
    };
    practicedCount.current += 1;
    setPracticed((list) => [...list, item]);
  }

  /** After a sentence's feedback: the next sentence, or the set's end. */
  const advance = useCallback(() => {
    if (practicedCount.current >= CLOZE_SET_SIZE) {
      setEnded.current = true;
      setState({ status: "set_complete" });
    } else void loadNext();
  }, [loadNext]);

  const finishSet = useCallback(() => {
    requestVersion.current++;
    setEnded.current = true;
    setState({ status: "set_complete" });
  }, []);

  const anotherSet = useCallback(() => {
    setEnded.current = false;
    practicedCount.current = 0;
    setPracticed([]);
    void loadNext();
  }, [loadNext]);

  const inSet = state.status === "active" || state.status === "loading";
  // The header counts what the summary counts: the sentences worked through,
  // also once a set ends early or the pool runs out (Paja 513).
  const { completed, total } = clozeSetProgress(practiced.length);
  const typingPausedNote = answerMode === "typed" && typingSuspended && (
    <p className={lakeland ? styles.note : "text-xs font-semibold text-(--color-text-dim)"}>
      Typing paused; using multiple choice.
    </p>
  );
  const languageName = language && (
    <span className={lakeland ? styles.language : "shrink-0 self-start whitespace-nowrap rounded-full bg-(--color-surface) px-3 py-1.5 text-xs font-extrabold text-(--color-text-dim) sm:self-auto"}>
      {LANGUAGE_NAMES[language]}
    </span>
  );

  return (
    <main
      className={lakeland ? styles.page : "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-5 px-4 py-6 sm:py-8"}
      data-lk-cloze={lakeland ? "" : undefined}
    >
      <header className={lakeland ? styles.head : "flex flex-col gap-4"}>
        {/* The typing pause and downloads live in the ⋯ menu: the moment a
            learner wants them is mid-session, facing a prompt. In the next
            build this is the lesson's header: the mini trail counts the set. */}
        <SessionStageBar
          lakeland={lakeland}
          exit={<SessionExitControl target={EXIT_TARGET} variant={lakeland ? "lakeland" : "bar"} />}
          progress={
            state.status !== "checking_preference" &&
            state.status !== "typing_disabled" &&
            state.status !== "unavailable" &&
            state.status !== "error"
              ? lakeland
                ? <LessonMiniTrail completed={completed} total={total} unit={SENTENCES} />
                : <SessionProgressBar completed={completed} total={total} variant="bar" />
              : <span />
          }
          menu={
            <>
              <PaceMenuItem />
              <ModalitySuspensionControl compact />
              <ReportAppProblemMenuItem />
              <SessionSettingsMenuItem />
              {inSet && practiced.length > 0 && (
                <Button tone="quiet" onClick={(event) => {
                  const details = event.currentTarget.closest("details");
                  if (details) {
                    details.open = false;
                    details.querySelector("summary")?.focus({ preventScroll: true });
                  }
                  finishSet();
                }}>
                  Finish this set now
                </Button>
              )}
              <Link
                href="/settings"
                className={`${uiStyles.button} ${uiStyles.quiet} inline-flex min-h-[44px] items-center`}
              >
                Settings
              </Link>
            </>
          }
        />
        {!lakeland && typingPausedNote}
        {lakeland ? (
          <div className={styles.titleRow}>
            <h1 className={styles.title}>Practise in sentences</h1>
            {languageName}
          </div>
        ) : (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
            <div className="w-full min-w-0 sm:w-auto sm:flex-1">
              <h1 className="break-normal font-(family-name:--font-display) text-xl font-extrabold tracking-tight sm:text-2xl">
                Practise in sentences
              </h1>
            </div>
            {languageName}
          </div>
        )}
        {lakeland && typingPausedNote}
      </header>

      {(state.status === "checking_preference" || state.status === "loading") && (
        <section
          aria-live="polite"
          className={lakeland ? styles.finding : "animate-pulse rounded-[28px] border border-(--color-border) bg-(--color-surface) px-6 py-16 text-center"}
        >
          <p className={lakeland ? undefined : "text-sm font-bold text-(--color-text-dim)"}>
            Finding a reviewed sentence…
          </p>
        </section>
      )}

      {state.status === "typing_disabled" && (
        <section data-settled="cloze-typing-off" className={lakeland ? styles.state : "rounded-[28px] border border-(--color-border) bg-(--color-surface) px-6 py-8"}>
          <h2 className={lakeland ? styles.stateTitle : "text-xl font-extrabold"}>Typing is off</h2>
          <p className={lakeland ? styles.stateText : "mt-2 text-sm leading-relaxed text-(--color-text-dim)"}>
            Your saved preference won’t change.
          </p>
          <button
            type="button"
            onClick={() => setSessionAnswerMode("multiple_choice")}
            className={lakeland ? styles.primary : "mt-5 min-h-[48px] rounded-2xl bg-(--color-accent-pop) px-5 text-sm font-extrabold text-(--color-on-accent)"}
          >
            Continue with multiple choice
          </button>
        </section>
      )}

      {state.status === "unavailable" && (
        <section data-settled="cloze-none" className={lakeland ? styles.state : "rounded-[28px] border border-(--color-border) bg-(--color-surface) px-6 py-8"}>
          {/* Elevate: not a dead end — how sentences open, and the way there.
              The next build keeps trees to the thresholds: the Sentences
              emblem instead. */}
          {lakeland ? (
            <SentencesEmblem />
          ) : (
            <svg viewBox="0 0 64 40" className="mb-3 h-10 w-16 text-(--color-accent-pop)" aria-hidden="true">
              <path d="M32 6 24 18h5l-8 11h8v7h6v-7h8l-8-11h5z" fill="currentColor" opacity=".9" />
              <path d="M14 22 9 30h3l-5 7h5v3h4v-3h5l-5-7h3z" fill="currentColor" opacity=".45" />
              <path d="M50 20 45 28h3l-5 7h5v5h4v-5h5l-5-7h3z" fill="currentColor" opacity=".6" />
            </svg>
          )}
          <h2 className={lakeland ? styles.stateTitle : "text-xl font-extrabold"}>No sentences ready yet</h2>
          <p className={lakeland ? styles.stateText : "mt-2 text-sm leading-relaxed text-(--color-text-dim)"}>
            Sentences open when you know every word. Learn more words to unlock them.
          </p>
          <div className={lakeland ? styles.stateActions : "mt-5 flex flex-wrap gap-3"}>
            <Link
              href="/"
              className={lakeland ? styles.primary : "inline-flex min-h-[48px] items-center rounded-2xl bg-(--color-accent-pop) px-5 text-sm font-extrabold text-(--color-on-accent)"}
            >
              Learn five words
            </Link>
            <Link
              href="/pathways"
              className={lakeland ? styles.secondary : "inline-flex min-h-[48px] items-center rounded-2xl bg-(--color-surface-raised) px-5 text-sm font-extrabold"}
            >
              Open the trail
            </Link>
          </div>
        </section>
      )}

      {state.status === "error" && (
        <section data-settled="cloze-error" className={lakeland ? styles.state : "rounded-[28px] border border-(--color-grade-again)/30 bg-(--color-grade-again-bg) px-6 py-8"}>
          <h2 className={lakeland ? styles.stateTitle : "text-xl font-extrabold"}>Sentence practice unavailable</h2>
          <p className={lakeland ? styles.stateText : "mt-2 text-sm text-(--color-text-dim)"}>{state.message}</p>
          <button
            type="button"
            onClick={() => void loadNext()}
            className={lakeland ? styles.primary : "mt-5 min-h-[48px] rounded-2xl bg-(--color-surface) px-5 text-sm font-extrabold"}
          >
            Try again
          </button>
        </section>
      )}

      {state.status === "active" && (
        <ClozeCard
          language={state.cloze.language}
          key={state.cloze.occurrence.occurrence_id}
          sentence={state.cloze.sentence}
          occurrence={state.cloze.occurrence}
          attribution={
            state.cloze.attribution.kind === "in_house"
              ? state.cloze.attribution
              : state.cloze.attribution.attribution
          }
          answerMode={effectiveAnswerMode}
          mcOptions={state.cloze.mcOptions}
          onRecord={handleRecord}
          onAdvance={advance}
          lakeland={lakeland}
        />
      )}

      {(state.status === "complete" || state.status === "set_complete") && language && (
        <ClozeSetSummary
          language={language}
          practiced={practiced}
          poolDone={state.status === "complete"}
          onAnotherSet={anotherSet}
          target={EXIT_TARGET}
          lakeland={lakeland}
        />
      )}
    </main>
  );
}
