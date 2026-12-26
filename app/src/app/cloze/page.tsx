"use client";

import Link from "next/link";
import { useCourseGating, useGatingOwnerMode } from "@/lib/courseGatingState";
import { readDailyLessonSelection, usableSelection } from "@/lib/dailyLessonSelection";
import { localStore } from "@/lib/safeStorage";
import { gatingLessonListed } from "@/lib/lessonUnlocked";
import { homeLearnHref } from "@/components/lakeTrail/lessonLaunch";
import { CHOOSE_A_LESSON } from "@/lib/courseMapNames";
import { UkrainianTextRuns } from "@/components/UkrainianTextRuns";
import { useMemo, useCallback, useContext, useEffect, useRef, useState } from "react";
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
import { sentenceWithClozeBlank, type ClozeResolvedAttempt, type ClozeWordCard } from "@/lib/clozeAttempt";
import { getActiveAccountId } from "@/lib/localNamespace";
import { useSendOnLeave } from "@/lib/useSendOnLeave";
import { prepareChoices, typedCardExtras, withTypedCardExtras, type TypedCardExtras } from "./clozeChoices";
import { createClozeSaveQueue, type ClozeSaveDescriptor } from "./clozeSave";
import { clozeDueSnapshot, clozeLaneSnapshot } from "@/lib/scheduler";
import { clozeExposureSnapshot } from "@/lib/clozeExposure";
import {
  ClozeDenylistContext,
} from "@/lib/clozeForms";

import { loadStoredSentence, prepareSentenceOfflineShell } from "@/lib/sentenceStorage";
import { parsePracticeMode, selectionFlags, type PracticeMode } from "@/lib/sentencePractice";
import { ALL_DONE_FOR_NOW } from "@/lib/sentencePracticeCopy";
import { SENTENCES_HOME, sentencesReturnTarget, type SessionReturnTarget } from "@/lib/sessionNavigation";
import { lockEventLanguage, unlockEventLanguage } from "@/lib/events";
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
import { primeClozeChoiceSource } from "@/lib/clozeChoiceSource";
import { LessonMiniTrail, type MiniTrailUnit } from "@/components/LakelandLessonHeader";
import styles from "@/components/ClozeLakeland.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import type { UnlockEmblem as UnlockEmblemComponent } from "@/components/lakeland/UnlockEmblem";

interface ActiveCloze {
  /** The load that showed this card; the card is current while requestVersion equals it. */
  request: number;
  /** The set this card belongs to. */
  setId: number;
  language: LanguageCode;
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  wordCard?: ClozeWordCard;
  wordCardPending?: boolean;
  attribution: RenderableClozeAttribution;
  answerMode: ClozeAnswerMode;
  courseVersion?: string;
  choicePrep?:
    | { status: "pending"; attempt: number }
    | { status: "error"; attempt: number; versionChanged: boolean };
  contentVersion: string;
  presentationId: string;
  mcOptions?: { options: string[]; correctIndex: number };
}

type CardStage = "saving" | "locked";

type PageState =
  | { status: "checking_preference" }
  | { status: "typing_disabled" }
  /** `entry`: looking whether any sentence is open, before the two buttons. */
  | { status: "loading"; entry?: true }
  | { status: "choose" }
  | { status: "active"; cloze: ActiveCloze }
  | { status: "complete" }
  | { status: "set_complete" }
  | { status: "unavailable" }
  | { status: "all_done" }
  | { status: "error"; message: string };

function updateTypedCard(state: PageState, card: ActiveCloze, update: (current: ActiveCloze) => ActiveCloze): PageState {
  if (state.status !== "active" || state.cloze.answerMode !== "typed" ||
      state.cloze.request !== card.request || state.cloze.setId !== card.setId) return state;
  const cloze = update(state.cloze);
  return cloze === state.cloze ? state : { status: "active", cloze };
}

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

/** The next build's header counts the set in sentences (a lesson's, in words). */
const SENTENCES: MiniTrailUnit = { one: "sentence", other: "sentences" };

/**
 * The next build's empty state carries the Sentences emblem (tokens-v4 §7.3,
 * stepping stones), as Home's Sentences row does. It is fetched only when
 * this state shows, so sentence practice loads nothing more; its box keeps
 * the space, and a failed fetch (offline) leaves it empty.
 */
function SentencesEmblem({ size }: { size?: number }) {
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
    <span className={styles.emblem} style={size === undefined ? undefined : { width: size, height: size }} aria-hidden="true">
      {Emblem && <Emblem kind="sentences" silhouette={false} size={size} />}
    </span>
  );
}

export default function ClozePage() {
  const denylist = useContext(ClozeDenylistContext);
  const [language, setLanguage] = useState<LanguageCode | null>(null);
  const [answerMode, setAnswerMode] = useState<ClozeAnswerMode>("typed");
  const [sessionAnswerMode, setSessionAnswerMode] =
    useState<ClozeAnswerMode | null>(null);
  const [state, setState] = useState<PageState>({
    status: "checking_preference",
  });
  const owner = useGatingOwnerMode();
  const unavailable = state.status === "unavailable";
  const emptyGating = useCourseGating(unavailable ? language : null, owner);
  const nextStep = useMemo(() => {
    if (!unavailable || !language) return null;
    const usable = usableSelection(
      readDailyLessonSelection(localStore(), language), language,
      emptyGating.state?.index.version ?? null,
      emptyGating.state ? gatingLessonListed(emptyGating.state, owner) : null,
    );
    const href = usable ? homeLearnHref(usable) : null;
    return usable && href
      ? { kind: "learn" as const, lessonTitle: usable.lessonTitle, href }
      : { kind: "choose" as const, lessonTitle: null, href: "/library" };
  }, [unavailable, language, emptyGating.state, owner]);
  // Sets of ten (calm pace): the sentences worked through in this set, for
  // a stable progress target and the set's summary.
  const [practiced, setPracticed] = useState<PracticedSentence[]>([]);
  const practicedCount = useRef(0);
  // The set has ended (its summary shows): a change of answer mode from the
  // summary's menu (typing paused) waits for Another set instead of adding an
  // eleventh sentence to this one.
  const setEnded = useRef(false);
  // The set being filled. Every set end starts a new one, so a save that
  // resolves later never changes the summary on screen or the set that
  // replaced it.
  const setId = useRef(0);
  const visitedOccurrences = useRef(new Set<string>());
  const requestVersion = useRef(0);
  const [saves, setSaves] = useState<readonly ClozeSaveDescriptor[]>([]);
  const [queue] = useState(() => createClozeSaveQueue({
    accountId: getActiveAccountId(),
    onChange: setSaves,
    onCommitted(cloze) {
      const { progress } = cloze;
      // Recorded either way; an ended set or a full one keeps its rows.
      if (cloze.setId !== setId.current || practicedCount.current >= CLOZE_SET_SIZE) return;
      const parts = sentenceWithClozeBlank(cloze.sentence, cloze.occurrence);
      const item: PracticedSentence = {
        key: progress.key,
        before: parts.before,
        answer: parts.answer,
        after: parts.after,
        correct: progress.payload.attempt.outcome === "correct",
        softMiss:
          progress.payload.answerMode === "typed" &&
          progress.payload.attempt.outcome === "incorrect" &&
          progress.payload.attempt.answerMatch === "no_match" &&
          progress.payload.attempt.softMiss !== undefined,
      };
      practicedCount.current += 1;
      setPracticed((list) => [...list, item]);
    },
  }));
  useEffect(() => queue.mount(), [queue]);
  const { track, send } = useSendOnLeave();

  const stageRef = useRef<{ request: number; setId: number; stage: CardStage } | null>(null);
  const cardStage = useCallback((card: ActiveCloze) => {
    const marker = stageRef.current;
    return marker?.request === card.request && marker.setId === card.setId ? marker.stage : "open";
  }, []);

  function setCardStage(card: ActiveCloze, stage: CardStage) {
    if (card.request !== requestVersion.current || card.setId !== setId.current) return;
    stageRef.current = { request: card.request, setId: card.setId, stage };
  }

  const storageSession = useRef("");
  /** `?mode=`, read once at mount, or the button tapped. Undefined: not chosen yet, so nothing is served. */
  const practiceModeRef = useRef<PracticeMode | undefined>(undefined);
  const [exitTarget, setExitTarget] = useState<SessionReturnTarget>(SENTENCES_HOME);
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

  const effectiveAnswerModeRef = useRef(effectiveAnswerMode);
  const denylistRef = useRef(denylist);
  const prevModeRef = useRef<ClozeAnswerMode | null>(null);
  const conversionVersion = useRef(0);

  useEffect(() => {
    effectiveAnswerModeRef.current = effectiveAnswerMode;
    denylistRef.current = denylist;
  }, [effectiveAnswerMode, denylist]);

  /** Every set end: Finish, the set's last sentence, or an exhausted pool.
   *  Later saves and late card calls from this set are then ignored. */
  const endSet = useCallback((status: "set_complete" | "complete") => {
    setId.current++;
    requestVersion.current++;
    setEnded.current = true;
    setState({ status });
    send();
  }, [send]);

  const loadNext = useCallback(async (mode = effectiveAnswerModeRef.current, freshSession = false) => {
    if (!language) return;
    const request = ++requestVersion.current;
    const set = setId.current;
    const denylist = denylistRef.current;
    if (!practiceModeRef.current) {
      // Only whether a sentence is open: the two buttons, or the page that
      // says how sentences open. The sentence found is not shown or recorded.
      setState({ status: "loading", entry: true });
      if (!storageSession.current) storageSession.current = crypto.randomUUID();
      const found = await resolveClozeEntry(language, storageSession.current, [], {
        flags: selectionFlags(undefined, 0),
      });
      if (request !== requestVersion.current) return;
      if (found.status === "searching") {
        window.setTimeout(() => { if (request === requestVersion.current) void loadNext(); }, 100);
      } else if (found.status === "error") {
        setState({ status: "error", message: found.message });
      } else {
        setState({ status: found.status === "active" || found.waiting ? "choose" : "unavailable" });
      }
      return;
    }
    if (mode === "typed" && !getStoredTypingExercisesEnabled()) {
      setState({ status: "typing_disabled" });
      return;
    }
    setState({ status: "loading" });
    try {
      if (freshSession || !storageSession.current) storageSession.current = crypto.randomUUID();
      const entry = await resolveClozeEntry(language, storageSession.current, [...visitedOccurrences.current], {
        // Multiple choice needs the blank's chunk: start locating it while
        // the worker selects, not after (a device new to this course version
        // fetches the locator, or failing that the index, in parallel).
        onSelecting: mode !== "typed"
          ? (courseVersion, knownCards) => {
            if (courseVersion !== undefined && knownCards > 0) primeClozeChoiceSource(language, courseVersion);
          }
          : undefined,
        // Counted by answers, so a reload of the same turn asks with the same flags.
        flags: selectionFlags(practiceModeRef.current, visitedOccurrences.current.size),
      });
      if (request !== requestVersion.current) return;
      if (entry.status === "searching") {
        window.setTimeout(() => { if (request === requestVersion.current) void loadNext(mode); }, 100);
        return;
      }
      if (entry.status === "exhausted") {
        if (visitedOccurrences.current.size > 0) endSet("complete");
        else if (entry.waiting && practiceModeRef.current === "review") setState({ status: "all_done" });
        else setState({ status: "unavailable" });
        return;
      }
      if (entry.status === "error") throw new Error(entry.message);
      const { sentence, occurrence, attribution, courseVersion } = entry;
      const presentationId = `cloze:${language}:${sentence.sentence_revision_id}:${occurrence.occurrence_id}`;
      const card: ActiveCloze = {
        request, setId: set, language, sentence, occurrence, attribution, courseVersion,
        contentVersion: entry.root, presentationId, answerMode: mode,
      };
      if (card.answerMode !== "typed") {
        // English definitions remain disabled in the picker.
        const choiceMode = card.answerMode === "english_definition" ? "english" : "target";
        const choices = await prepareChoices(card, choiceMode, denylist);
        if (request !== requestVersion.current) return;
        setState({ status: "active", cloze: { ...card, ...choices } });
        return;
      }
      // The word's card never delays the typed card; without it practice goes on.
      const loading = typedCardExtras(card, denylist);
      setState({ status: "active", cloze: loading ? { ...card, wordCardPending: true } : card });
      const settle = (extras?: TypedCardExtras) => {
        if (request !== requestVersion.current || set !== setId.current) return;
        setState((current) => {
          if (current.status !== "active") return current;
          const { cloze } = current;
          if (cloze.request !== request || cloze.setId !== set ||
              cloze.presentationId !== presentationId || cloze.answerMode !== "typed") return current;
          return { ...current, cloze: withTypedCardExtras(cloze, extras) };
        });
      };
      loading?.then(settle, () => settle());
    } catch (error) {
      // The course was re-shipped and this session's version is gone: the
      // next try starts a new session, which reads the current version.
      if (request !== requestVersion.current) return;
      if (error instanceof ContentVersionChangedError) storageSession.current = "";
      setState({
        status: "error",
        message: CLOZE_ENTRY_ERROR,
      });
    }
  }, [endSet, language]);

  useEffect(() => {
    const params = new URLSearchParams(window.location?.search ?? "");
    practiceModeRef.current = parsePracticeMode(params.get("mode"));
    setExitTarget(sentencesReturnTarget(params));
    setLanguage(getStoredLanguage());
    setAnswerMode(getStoredClozeAnswerMode());
  }, []);

  /**
   * Browser-observable debug read. The cloze lane is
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

  const active = state.status === "active" ? state.cloze : null;
  const { sentence, language: activeLanguage, presentationId } = active ?? {};
  useEffect(() => {
    if (!activeLanguage || !sentence || !presentationId) return;
    void emitSentenceExposed({
      language: activeLanguage,
      sessionId: storageSession.current || "cloze-session",
      presentationId,
      sentenceId: sentence.sentence_id,
      sentenceRevisionId: sentence.sentence_revision_id,
      displayText: sentence.display_text,
      sourceMode: "cloze",
    }).catch(() => {});
  }, [activeLanguage, presentationId, sentence]);

  useEffect(() => {
    if (!language) return;
    lockEventLanguage(language);
    prevModeRef.current = effectiveAnswerModeRef.current;
    if (!setEnded.current) void loadNext();
    return () => {
      requestVersion.current++;
      conversionVersion.current++;
      prevModeRef.current = null;
      unlockEventLanguage();
    };
  }, [language, loadNext]);

  const canConvert = useCallback((card: ActiveCloze) => {
    return card.answerMode === "typed" && card.request === requestVersion.current &&
      card.setId === setId.current && cardStage(card) === "open" && effectiveAnswerModeRef.current === "multiple_choice";
  }, [cardStage]);

  const startChoiceConversion = useCallback((card: ActiveCloze) => {
    if (!canConvert(card)) return;
    const attempt = ++conversionVersion.current;
    setState((state) => updateTypedCard(state, card, (current) => ({
      ...current, choicePrep: { status: "pending", attempt },
    })));

    function settle(choices?: Awaited<ReturnType<typeof prepareChoices>>, versionChanged = false) {
      if (attempt !== conversionVersion.current || !canConvert(card)) return;
      setState((state) => updateTypedCard(state, card, (current) => {
        if (current.choicePrep?.status !== "pending" || current.choicePrep.attempt !== attempt) return current;
        return choices
          ? { ...current, ...choices, answerMode: "multiple_choice", choicePrep: undefined }
          : { ...current, choicePrep: { status: "error", attempt, versionChanged } };
      }));
    }

    void prepareChoices(card, "target", denylistRef.current).then(
      settle, (error: unknown) => settle(undefined, error instanceof ContentVersionChangedError),
    );
  }, [canConvert]);

  function retryChoices(card: ActiveCloze) {
    if (card.choicePrep?.status !== "error" || card.choicePrep.attempt !== conversionVersion.current ||
        !canConvert(card)) return;
    if (card.choicePrep.versionChanged) {
      conversionVersion.current++;
      void loadNext("multiple_choice", true);
      return;
    }
    startChoiceConversion(card);
  }

  useEffect(() => {
    if (!language || prevModeRef.current === null || prevModeRef.current === effectiveAnswerMode) return;
    prevModeRef.current = effectiveAnswerMode;
    // Before the choice nothing depends on how answers are given.
    if (setEnded.current || !practiceModeRef.current) return;
    const stage = active && cardStage(active);
    if (stage === "locked") return;
    if (stage === "open" && active?.answerMode === "typed") {
      if (effectiveAnswerMode === "multiple_choice") {
        startChoiceConversion(active);
        return;
      }
      if (effectiveAnswerMode === "typed" && active.choicePrep) {
        conversionVersion.current++;
        setState((state) => updateTypedCard(state, active, (current) => ({ ...current, choicePrep: undefined })));
        return;
      }
    }
    void loadNext(effectiveAnswerMode);
  }, [language, effectiveAnswerMode, active, cardStage, startChoiceConversion, loadNext]);

  function handleRecord(
    cloze: ActiveCloze,
    attempt: ClozeResolvedAttempt,
    responseMs: number,
    hintLevel: number
  ): Promise<void> {
    const input = {
      request: cloze.request, setId: cloze.setId, language: cloze.language,
      sentence: cloze.sentence, occurrence: cloze.occurrence, contentVersion: cloze.contentVersion,
      attempt, answerMode: cloze.answerMode, responseMs, hintLevel,
    };
    const isCurrent = () => cloze.request === requestVersion.current && cloze.setId === setId.current;
    const onVisit = () => visitedOccurrences.current.add(cloze.occurrence.occurrence_id);
    const { promise, started } = queue.record(input, isCurrent, onVisit);
    if (started) {
      void track(promise).catch(() => undefined);
      setCardStage(cloze, "saving");
      const lock = () => setCardStage(cloze, "locked");
      void promise.then(lock, lock);
    }
    return promise;
  }

  /** After a sentence's feedback: the next sentence, or the set's end. A
   *  card that is no longer current (its save resolved after a set end or
   *  a reload) cannot move the page. */
  const advance = useCallback((request: number) => {
    if (request !== requestVersion.current) return;
    if (practicedCount.current >= CLOZE_SET_SIZE) endSet("set_complete");
    else void loadNext();
  }, [endSet, loadNext]);

  /** "Review" or "Learn" was tapped: that mode starts in this page. */
  function startPractice(mode: PracticeMode) {
    practiceModeRef.current = mode;
    void loadNext();
  }

  const finishSet = useCallback(() => endSet("set_complete"), [endSet]);

  const anotherSet = useCallback(() => {
    setEnded.current = false;
    practicedCount.current = 0;
    setPracticed([]);
    void loadNext();
  }, [loadNext]);

  // Hide the field on the Pause render, before the effect starts the build.
  const choicePrep = active?.answerMode === "typed" && effectiveAnswerMode === "multiple_choice" &&
    cardStage(active) === "open" ? active.choicePrep?.status ?? "pending" : undefined;
  const detached = saves.filter(save => save.request !== active?.request || save.setId !== active?.setId);
  const failed = detached.filter(save => save.status === "failed");
  function retryEarlier() {
    void track(queue.retryDetached(failed, save => save.request !== requestVersion.current || save.setId !== setId.current));
  }
  const choosing = state.status === "choose";
  const inSet = state.status === "active" || state.status === "loading";
  /** A card stands here, comes next, or was the last one: the title is for screen readers only. */
  const quietTitle = state.status === "active" || (state.status === "loading" && !state.entry) ||
    state.status === "complete" || state.status === "set_complete";
  // The header counts what the summary counts: the sentences worked through,
  // also once a set ends early or the pool runs out.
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
          exit={<SessionExitControl target={exitTarget} variant={lakeland ? "lakeland" : "bar"} />}
          progress={
            state.status !== "checking_preference" &&
            !choosing &&
            !(state.status === "loading" && state.entry) &&
            state.status !== "typing_disabled" &&
            state.status !== "unavailable" &&
            state.status !== "all_done" &&
            state.status !== "error"
              ? lakeland
                ? <LessonMiniTrail completed={completed} total={total} unit={SENTENCES} />
                : <SessionProgressBar completed={completed} total={total} variant="bar" />
              : <span />
          }
          menu={!choosing && (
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
              {/* The item above draws nothing in the old look: there the link is the only way. */}
              {!lakeland && (
                <Link
                  href="/settings"
                  className={`${uiStyles.button} ${uiStyles.quiet} inline-flex min-h-[44px] items-center`}
                >
                  Settings
                </Link>
              )}
            </>
          )}
        />
        {!lakeland && !choosing && typingPausedNote}
        {/* With a sentence on the screen, on its way or at the set's end the
            title is for screen readers only, and the language isn't said again. */}
        {choosing ? null : lakeland && quietTitle ? (
          <h1 className="sr-only">Practise in sentences</h1>
        ) : lakeland ? (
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
        {lakeland && !choosing && typingPausedNote}
      </header>

      {detached.length > 0 && (failed.length ? (
        <div>
          <p
            role="alert"
            className={lakeland ? styles.alert : "rounded-xl bg-(--color-grade-again-bg) px-3 py-2 text-sm font-bold text-(--color-grade-again)"}
          >
            {failed.length === 1 ? "Couldn't save an earlier answer." : `Couldn't save ${failed.length} earlier answers.`}
          </p>
          <button
            type="button"
            onClick={retryEarlier}
            data-look-action={lakeland ? "second" : undefined}
            className={lakeland ? styles.secondary : "mt-5 min-h-[48px] rounded-2xl border border-(--color-border) bg-(--color-surface) px-5 text-sm font-extrabold"}
          >
            Retry saving
          </button>
        </div>
      ) : (
        <p role="status" className={lakeland ? styles.note : "text-xs font-semibold text-(--color-text-dim)"}>
          Saving earlier answers…
        </p>
      ))}

      {lakeland && state.status === "loading" && !state.entry && (
        <section aria-live="polite" className={styles.resting}>
          <div className={styles.stage}>
            <div className={styles.prompt} aria-hidden="true"><span className={styles.restLine} /></div>
            <div className={styles.rule} />
            <div className={styles.answer}><p>Finding a reviewed sentence…</p></div>
          </div>
          <div className={styles.dock} aria-hidden="true"><span className={styles.restAction} /></div>
        </section>
      )}

      {(state.status === "checking_preference" || (state.status === "loading" && (!lakeland || state.entry))) && (
        <section
          aria-live="polite"
          className={lakeland ? styles.finding : "animate-pulse rounded-[28px] border border-(--color-border) bg-(--color-surface) px-6 py-16 text-center"}
        >
          <p className={lakeland ? undefined : "text-sm font-bold text-(--color-text-dim)"}>
            Finding a reviewed sentence…
          </p>
        </section>
      )}

      {choosing && (
        <section data-settled="cloze-choose" className={styles.choose}>
          <SentencesEmblem size={88} />
          <h1 className={styles.chooseTitle}>Sentences</h1>
          <div className={styles.modes}>
            <button type="button" data-look-action="main" className={styles.mode} onClick={() => startPractice("review")}>Review</button>
            <button type="button" data-look-action="main" className={styles.mode} onClick={() => startPractice("learn")}>Learn</button>
          </div>
        </section>
      )}

      {state.status === "typing_disabled" && (
        <section data-settled="cloze-typing-off" className={lakeland ? styles.state : "rounded-[28px] border border-(--color-border) bg-(--color-surface) px-6 py-8"}>
          <h2 className={lakeland ? styles.stateTitle : "text-xl font-extrabold"}>Typing is off</h2>
          <p className={lakeland ? styles.stateText : "mt-2 text-sm leading-relaxed text-(--color-text-dim)"}>
            Your saved preference won’t change.
          </p>
          <div className={lakeland ? styles.stateActions : undefined}>
            <button
              type="button"
              onClick={() => setSessionAnswerMode("multiple_choice")}
              data-look-action={lakeland ? "main" : undefined}
              className={lakeland ? styles.primary : "mt-5 min-h-[48px] rounded-2xl bg-(--color-accent-pop) px-5 text-sm font-extrabold text-(--color-on-accent)"}
            >
              Continue with multiple choice
            </button>
          </div>
        </section>
      )}

      {state.status === "unavailable" && (
        <section data-settled="cloze-none" className={lakeland ? styles.state : "rounded-[28px] border border-(--color-border) bg-(--color-surface) px-6 py-8"}>
          {/* Elevate: not a dead end — how sentences open, and the way there.
              The next build keeps trees to the thresholds: the Sentences
              emblem instead. */}
          {lakeland ? (
            <SentencesEmblem size={88} />
          ) : (
            <svg viewBox="0 0 64 40" className="mb-3 h-10 w-16 text-(--color-accent-pop)" aria-hidden="true">
              <path d="M32 6 24 18h5l-8 11h8v7h6v-7h8l-8-11h5z" fill="currentColor" opacity=".9" />
              <path d="M14 22 9 30h3l-5 7h5v3h4v-3h5l-5-7h3z" fill="currentColor" opacity=".45" />
              <path d="M50 20 45 28h3l-5 7h5v5h4v-5h5l-5-7h3z" fill="currentColor" opacity=".6" />
            </svg>
          )}
          <h2 className={lakeland ? styles.stateTitle : "text-xl font-extrabold"}>No sentences ready yet</h2>
          <p className={lakeland ? styles.stateText : "mt-2 text-sm leading-relaxed text-(--color-text-dim)"}>
            Sentences open when you know every word in them. Learn more words to unlock them.
          </p>
          <div className={lakeland ? styles.stateActions : "mt-5 flex flex-wrap gap-3"}>
            <Link
              href={nextStep?.href ?? "/library"} data-cloze-next={nextStep?.kind ?? "choose"}
              data-look-action={lakeland ? "main" : undefined}
              className={lakeland ? styles.primary : "inline-flex min-h-[48px] items-center rounded-2xl bg-(--color-accent-pop) px-5 text-sm font-extrabold text-(--color-on-accent)"}
            >
              {nextStep?.kind === "learn" ? <>Learn words in <UkrainianTextRuns text={nextStep.lessonTitle} language={language!} /></> : CHOOSE_A_LESSON}
            </Link>
            <Link
              href="/pathways"
              data-look-action={lakeland ? "second" : undefined}
              className={lakeland ? styles.secondary : "inline-flex min-h-[48px] items-center rounded-2xl bg-(--color-surface-raised) px-5 text-sm font-extrabold"}
            >
              Open the trail
            </Link>
          </div>
        </section>
      )}

      {state.status === "all_done" && (
        <section data-settled="cloze-all-done" className={lakeland ? styles.state : "rounded-[28px] border border-(--color-border) bg-(--color-surface) px-6 py-8"}>
          <h2 className={lakeland ? styles.stateTitle : "text-xl font-extrabold"}>{ALL_DONE_FOR_NOW}</h2>
          <div className={lakeland ? styles.stateActions : "mt-5 flex flex-wrap gap-3"}>
            <button
              type="button"
              onClick={() => startPractice("learn")}
              data-look-action={lakeland ? "main" : undefined}
              className={lakeland ? styles.primary : "inline-flex min-h-[48px] items-center rounded-2xl bg-(--color-accent-pop) px-5 text-sm font-extrabold text-(--color-on-accent)"}
            >
              Learn
            </button>
            <Link
              href={exitTarget.href}
              data-look-action={lakeland ? "second" : undefined}
              className={lakeland ? styles.secondary : "inline-flex min-h-[48px] items-center rounded-2xl bg-(--color-surface-raised) px-5 text-sm font-extrabold"}
            >
              {exitTarget.label}
            </Link>
          </div>
        </section>
      )}

      {state.status === "error" && (
        <section data-settled="cloze-error" className={lakeland ? styles.state : "rounded-[28px] border border-(--color-grade-again)/30 bg-(--color-grade-again-bg) px-6 py-8"}>
          <h2 className={lakeland ? styles.stateTitle : "text-xl font-extrabold"}>Sentence practice unavailable</h2>
          <p className={lakeland ? styles.stateText : "mt-2 text-sm text-(--color-text-dim)"}>{state.message}</p>
          <div className={lakeland ? styles.stateActions : undefined}>
            <button
              type="button"
              onClick={() => void loadNext()}
              data-look-action={lakeland ? "main" : undefined}
              className={lakeland ? styles.primary : "mt-5 min-h-[48px] rounded-2xl bg-(--color-surface) px-5 text-sm font-extrabold"}
            >
              Try again
            </button>
          </div>
        </section>
      )}

      {state.status === "active" && (
        <ClozeCard
          language={state.cloze.language}
          key={state.cloze.occurrence.occurrence_id}
          sentence={state.cloze.sentence}
          occurrence={state.cloze.occurrence}
          wordCard={state.cloze.wordCard}
          wordCardPending={state.cloze.wordCardPending}
          attribution={
            state.cloze.attribution.kind === "in_house"
              ? state.cloze.attribution
              : state.cloze.attribution.attribution
          }
          answerMode={state.cloze.answerMode}
          choicePrep={choicePrep}
          onRetryChoices={choicePrep === "error" ? () => retryChoices(state.cloze) : undefined}
          mcOptions={state.cloze.mcOptions}
          onClassifying={() => setCardStage(state.cloze, "locked")}
          onRecord={(attempt, responseMs, hintLevel) => handleRecord(state.cloze, attempt, responseMs, hintLevel)}
          onAdvance={() => advance(state.cloze.request)}
          lakeland={lakeland}
        />
      )}

      {(state.status === "complete" || state.status === "set_complete") && language && (
        <ClozeSetSummary
          language={language}
          practiced={practiced}
          poolDone={state.status === "complete"}
          onAnotherSet={anotherSet}
          target={exitTarget}
          lakeland={lakeland}
        />
      )}
    </main>
  );
}
