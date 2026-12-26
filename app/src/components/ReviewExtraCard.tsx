"use client";

/**
 * The card of an extra in Review: a grammar point, as a card to turn over and grade like
 * a word's, or a due sentence, as on the Sentences page. Every answer is written once and at once; the mix
 * (useReviewMix) only notes that it is done. A chunk of its own: a Review of words alone never loads it.
 */

import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { prepareChoices, typedCardExtras, withTypedCardExtras, type TypedCardExtras } from "@/app/cloze/clozeChoices";
import { createClozeSaveQueue } from "@/app/cloze/clozeSave";
import { ClozeCard } from "@/components/ClozeCard";
import clozeStyles from "@/components/ClozeLakeland.module.css";
import studyStyles from "@/components/ForestStudy.module.css";
import lakelandStyles from "@/components/LakelandLesson.module.css";
import { useLakelandSteps } from "@/components/LakelandSessionViews";
import { PatternHelp, patternCardMember, patternTypedExercise, patternTypingMember } from "@/components/PatternCard";
import { ReviewCard } from "@/components/ReviewCard";
import { useNextBuild } from "@/hooks/useNextBuild";
import type { ReviewMixControl } from "@/hooks/useReviewMix";
import type { ClozeResolvedAttempt, ClozeWordCard } from "@/lib/clozeAttempt";
import { primeClozeChoiceSource } from "@/lib/clozeChoiceSource";
import type { ClozeOccurrence } from "@/lib/clozeContent";
import { ClozeDenylistContext } from "@/lib/clozeForms";
import { resolveClozeEntry, type ActiveClozeEntry } from "@/lib/clozeSessionEntry";
import { ContentVersionChangedError, type LanguageCode, type Lesson } from "@/lib/content";
import { refreshEventLog, type Rating } from "@/lib/events";
import { emitSentenceExposed } from "@/lib/grammarExposure";
import { REVIEW_MUCH_LATER_INTERVAL_DAYS } from "@/lib/grammarContracts";
import {
  grammarAnswerStillWanted, grammarPointIntervals, writeGrammarPointMuchLater, writeGrammarPointReview,
  type PlayableGrammarPoint,
} from "@/lib/grammarPointReviews";
import type { GuidedItemPair } from "@/lib/guidedPack";
import { getActiveAccountId, type LocalAccountId } from "@/lib/localNamespace";
import { reviewPatternExample } from "@/lib/patternExamplePool";
import { resetEpochFor } from "@/lib/progressBoundary";
import type { MixExtra, ReviewMix } from "@/lib/reviewMix";
import { rememberUnservable } from "@/lib/reviewUnservable";
import { clozeCardIds, clozeDueSnapshot } from "@/lib/scheduler";
import { selectionFlags } from "@/lib/sentencePractice";
import { getStoredClozeAnswerMode, type ClozeAnswerMode } from "@/lib/studyPreferences";

export interface ReviewExtraCardProps {
  extra: MixExtra;
  mix: ReviewMixControl;
  /** The session's lesson, as the word cards have it. */
  lesson: Lesson;
  /** Typing is on, and not paused. */
  typing: boolean;
}

export const REVIEW_MUCH_LATER = "Review much later";
export const EXTRA_SAVE_ERROR = "Couldn’t save. Try again.";
export const SENTENCE_LOAD_ERROR = "This sentence couldn’t load.";
export const GO_ON_WITHOUT_SENTENCES = "Go on without sentences";

const MAIN_BUTTON = "primary-action min-h-[48px] rounded-2xl px-5 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-50";
const MAIN_GROUND = { background: "var(--color-accent-gradient)" };

/** Mount it with the extra's id as its key: one card for each place. */
export function ReviewExtraCard(props: ReviewExtraCardProps) {
  const { extra, mix } = props;
  // Its answer was saved before the card came back (a word's failed save had taken the screen): it isn't played twice.
  const [answered] = useState(extra.done);
  const { advance } = mix;
  useEffect(() => { if (answered) advance(extra.id); }, [advance, answered, extra.id]);
  const [opened] = useState(mix.current);
  if (answered || !opened) return null;
  if (extra.kind === "sentence") return <SentenceExtra key={extra.turn} {...props} opened={opened} />;
  const point = extra.pointId === undefined ? undefined : opened.playable.get(extra.pointId);
  return point ? <GrammarExtra {...props} opened={opened} point={point} pointId={extra.pointId!} /> : null;
}

// ---------------------------------------------------------------------------
// Grammar
// ---------------------------------------------------------------------------

const NO_CARDS = new Map<string, never>();

type GrammarAnswer = { readonly rating: Rating; readonly derived: boolean } | "later";

function GrammarExtra({ extra, mix, lesson, typing, opened, point, pointId }: ReviewExtraCardProps & {
  opened: ReviewMix;
  point: PlayableGrammarPoint;
  pointId: string;
}) {
  const { language } = opened;
  const { item } = point;
  const { views } = useLakelandSteps();
  const [pair, setPair] = useState<GuidedItemPair | null>(null);
  const [failed, setFailed] = useState<GrammarAnswer | null>(null);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const again = extra.again === true;
  const [schedule] = useState(() => grammarPointIntervals(opened.states.get(pointId)?.card ?? null));

  // One draw for each card shown.
  useEffect(() => {
    let live = true;
    void clozeCardIds(language).catch(() => new Set<string>()).then((met) => {
      if (live) setPair(reviewPatternExample(language, item, (cardId) => met.has(cardId)));
    });
    return () => { live = false; };
  }, [item, language]);

  /** Writes the answer, once, and moves on. False: it couldn't be saved, and the same answer waits for Try again. */
  const save = useCallback(async (answer: GrammarAnswer): Promise<boolean> => {
    if (writing.current) return false;
    writing.current = true;
    setSaving(true);
    try {
      let counted = false;
      if (!again) {
        const wanted = await grammarAnswerStillWanted(opened, pointId);
        if (wanted === "write") {
          const input = { language, pointId, sessionId: opened.sessionId, baseRevision: opened.baseRevisions.get(pointId) ?? 0 };
          if (answer === "later") await writeGrammarPointMuchLater(input);
          else await writeGrammarPointReview({ ...input, rating: answer.rating, derived: answer.derived });
        }
        counted = wanted !== "gone";
      }
      setFailed(null);
      mix.commit(extra.id, counted);
      if (counted && answer !== "later" && answer.rating === 1) mix.repeat(extra.id);
      mix.advance(extra.id);
      return true;
    } catch {
      setFailed(answer);
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }, [again, extra.id, language, mix, opened, pointId]);

  if (!pair) return null;

  const help = (className?: string): ReactNode =>
    item.explanation ? <PatternHelp kind={item.kind} text={item.explanation} className={className} /> : null;
  const retry = failed && (
    <SaveAlert busy={saving} onRetry={() => void save(failed)} />
  );
  // The room of the row a word card has over it (Quick review; its line doesn't grow with the text, the Pace line does):
  // the card stands where a word's does, and its corner button is free.
  const row = views && (
    <div className={views.stepClasses.eyebrowRow} data-lk-eyebrow-row="" aria-hidden="true">
      <span className={views.stepClasses.eyebrowPace} style={{ marginTop: 33 }}>{"\u00a0"}</span>
    </div>
  );
  const production = pair.production;
  if (production && (production.mode === "choice" || typing)) {
    const exercise = patternTypedExercise({
      item, lesson, cards: NO_CARDS, example: pair,
      typingMember: patternTypingMember(item, NO_CARDS, pair, language) ?? undefined,
      onTyped: (correct) => void save({ rating: correct ? 3 : 1, derived: true }),
      slots: views ? { flag: help(lakelandStyles.flag) } : {},
    });
    return (
      <>
        {retry}
        {row}
        {views ? exercise : (
          <div className={`${studyStyles.exercise} relative flex flex-1 flex-col gap-3`}>{help()}{exercise}</div>
        )}
      </>
    );
  }
  return (
    <>
      {retry}
      {row}
      <ReviewCard
        member={patternCardMember(item, 1, NO_CARDS, pair)}
        lesson={lesson}
        direction="flip_back"
        subject="item"
        flag={help}
        record={!again}
        {...(again ? {} : { intervals: schedule.labels })}
        secondary={again || schedule.goodDays > REVIEW_MUCH_LATER_INTERVAL_DAYS
          ? null
          : { label: REVIEW_MUCH_LATER, onPress: () => void save("later") }}
        commitGrade={async (rating) => {
          if (!(await save({ rating, derived: false }))) throw new Error(EXTRA_SAVE_ERROR);
        }}
        // `save` has moved on already, for every grade.
        onGraded={() => undefined}
        onKnown={() => undefined}
        onReported={() => undefined}
      />
    </>
  );
}

function SaveAlert({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className={`${studyStyles.alert} flex flex-col gap-2 rounded-2xl border border-(--color-grade-again) p-3`}>
      <p className="text-sm font-bold text-(--color-grade-again)">{EXTRA_SAVE_ERROR}</p>
      <button type="button" data-look-action="main" className={MAIN_BUTTON} style={MAIN_GROUND} disabled={busy} onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// A sentence
// ---------------------------------------------------------------------------

interface ShownSentence {
  readonly entry: ActiveClozeEntry;
  readonly occurrence: ClozeOccurrence;
  readonly wordCard?: ClozeWordCard;
  readonly wordCardPending?: boolean;
  readonly answerMode: ClozeAnswerMode;
  readonly mcOptions?: { options: string[]; correctIndex: number };
}

type SentenceState = { status: "loading" } | { status: "active"; card: ShownSentence } | { status: "error" };

const LOADING: SentenceState = { status: "loading" };

/** Read fresh: the account is the one that opened this Review, and the language wasn't reset since (in any window). */
async function stillThisSession({ account, epoch, language }: ReviewMix): Promise<boolean> {
  if (getActiveAccountId() !== account) return false;
  const { progressResets } = await refreshEventLog();
  return getActiveAccountId() === account && resetEpochFor(progressResets, language) === epoch;
}

/** What the due sentences were at the start, was never answered, and is still due at the same time: nothing shows it. */
async function noteWhatCannotShow(language: string, mix: ReviewMix): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const due = new Map((await clozeDueSnapshot(language)).due);
  await rememberUnservable(language, mix.dueAtStart.filter(([key, at]) => !mix.served.has(key) && due.get(key) === at));
}

function SentenceExtra({ extra, mix, typing, opened }: ReviewExtraCardProps & { opened: ReviewMix }) {
  const language = opened.language as LanguageCode;
  const lakeland = useNextBuild();
  const denylist = useContext(ClozeDenylistContext);
  const [state, setState] = useState<SentenceState>(LOADING);
  const [attempt, setAttempt] = useState(0);
  /** An answer was given: the card stays as it is, also when typing is paused. */
  const answered = useRef(false);
  const saved = useRef(false);
  const typingNow = useRef(typing);
  useEffect(() => { typingNow.current = typing; }, [typing]);
  // The course was published again meanwhile: the next try reads its new version, as the Sentences page does.
  const session = useRef(opened.sessionId);
  const { advance, commit, current, dropSentences, end, replaceSentence, serve } = mix;

  /** After the save: the place is done. The card stays, with its correction, until Continue. */
  const markSaved = useCallback((occurrence: ClozeOccurrence) => {
    saved.current = true;
    serve(occurrence.occurrence_id, occurrence.cloze_item_key);
    commit(extra.id, true);
  }, [commit, extra.id, serve]);
  const [queue] = useState(() => createClozeSaveQueue({
    accountId: opened.account as LocalAccountId,
    onChange: () => undefined,
    onCommitted: ({ occurrence }) => markSaved(occurrence),
  }));
  // An answer on its way to the queue still gets there when the card leaves the screen meanwhile.
  const starting = useRef<Promise<unknown>>(Promise.resolve());
  const leaving = useRef(false);
  useEffect(() => {
    const unmount = queue.mount();
    return () => void starting.current.then(unmount, unmount);
  }, [queue]);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    answered.current = false;
    setState(LOADING);

    async function show(entry: ActiveClozeEntry) {
      const stored = getStoredClozeAnswerMode();
      const answerMode = stored === "typed" && !typingNow.current ? "multiple_choice" : stored;
      if (answerMode !== "typed") {
        const choices = await prepareChoices(entry, "target", denylist);
        if (live) setState({ status: "active", card: { entry, answerMode, ...choices } });
        return;
      }
      // The word's card never delays the typed card.
      const loading = typedCardExtras(entry, denylist);
      setState({ status: "active", card: { entry, answerMode, occurrence: entry.occurrence, wordCardPending: loading !== undefined } });
      const settle = (extras?: TypedCardExtras) => {
        if (live) setState((now) => (now.status === "active" && now.card.entry === entry && now.card.answerMode === "typed"
          ? { status: "active", card: withTypedCardExtras(now.card, extras) } : now));
      };
      await loading?.then(settle, (error: unknown) => { settle(); throw error; });
    }

    async function load() {
      const now = current();
      if (!now) return;
      const entry = await resolveClozeEntry(language, session.current, [...now.visited], {
        onSelecting: (courseVersion, knownCards) => {
          if (courseVersion !== undefined && knownCards > 0 && !(getStoredClozeAnswerMode() === "typed" && typingNow.current)) {
            primeClozeChoiceSource(language, courseVersion);
          }
        },
        flags: selectionFlags("review", 0),
      });
      if (!live) return;
      if (entry.status === "searching") {
        timer = setTimeout(() => void load(), 100);
      } else if (entry.status === "exhausted") {
        const same = await stillThisSession(opened).catch(() => null);
        if (same) await noteWhatCannotShow(language, now).catch(() => undefined);
        if (live) (same === false ? end : dropSentences)();
      } else if (entry.status === "error") {
        setState({ status: "error" });
      } else if (entry.occurrence.cloze_item_key !== undefined && now.served.has(entry.occurrence.cloze_item_key)) {
        // Another blank of a sentence item answered in this session ("I meant that too" leaves it due).
        serve(entry.occurrence.occurrence_id, undefined);
        await load();
      } else {
        await show(entry).catch((error: unknown) => {
          if (!live) return;
          if (error instanceof ContentVersionChangedError) session.current = crypto.randomUUID();
          // A typed card is on the screen by now and needs nothing more.
          setState((shown) => (shown.status === "active" ? shown : { status: "error" }));
        });
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [attempt, current, denylist, dropSentences, end, language, opened, serve]);

  const card = state.status === "active" ? state.card : null;
  const entry = card?.entry ?? null;
  useEffect(() => {
    if (!entry) return;
    void emitSentenceExposed({
      language,
      sessionId: opened.sessionId,
      presentationId: `cloze:${language}:${entry.sentence.sentence_revision_id}:${entry.occurrence.occurrence_id}`,
      sentenceId: entry.sentence.sentence_id,
      sentenceRevisionId: entry.sentence.sentence_revision_id,
      displayText: entry.sentence.display_text,
      sourceMode: "cloze",
    }).catch(() => {});
  }, [entry, language, opened.sessionId]);

  // Typing was paused with nothing answered yet: the same sentence, with choices.
  const convert = card?.answerMode === "typed" && !typing;
  const conversion = useRef(0);
  useEffect(() => () => { conversion.current += 1; }, []);
  useEffect(() => {
    if (!convert || !entry || answered.current) return;
    const mine = ++conversion.current;
    setState(LOADING);
    prepareChoices(entry, "target", denylist).then(
      (choices) => { if (conversion.current === mine) setState({ status: "active", card: { entry, answerMode: "multiple_choice", ...choices } }); },
      (error: unknown) => {
        if (conversion.current !== mine) return;
        if (error instanceof ContentVersionChangedError) session.current = crypto.randomUUID();
        setState({ status: "error" });
      },
    );
  }, [convert, denylist, entry]);

  if (state.status === "error") {
    return (
      <div role="alert" className={`${studyStyles.alert} flex flex-col gap-3 rounded-2xl p-3`}>
        <p className="text-base font-bold">{SENTENCE_LOAD_ERROR}</p>
        <button type="button" data-look-action="main" className={MAIN_BUTTON} style={MAIN_GROUND} onClick={() => setAttempt((count) => count + 1)}>
          Try again
        </button>
        <button type="button" data-look-action="second" className="chunky-card min-h-[48px] rounded-2xl px-5 text-sm font-extrabold text-(--color-text)" onClick={dropSentences}>
          {GO_ON_WITHOUT_SENTENCES}
        </button>
      </div>
    );
  }
  if (!card) return <p role="status" className="py-8 text-center text-sm font-bold text-(--color-text-dim)">Finding a reviewed sentence…</p>;

  /** Also for Try again: an answer from before a reset is never written after it. The old session ends instead. */
  async function record(shown: ShownSentence, resolved: ClozeResolvedAttempt, responseMs: number, hintLevel: number): Promise<void> {
    answered.current = true;
    const start = stillThisSession(opened).then((same) => (same ? queue.record({
      request: 1, setId: 0, language,
      sentence: shown.entry.sentence, occurrence: shown.occurrence, contentVersion: shown.entry.root,
      attempt: resolved, answerMode: shown.answerMode, responseMs, hintLevel,
    }, () => true, () => undefined) : null));
    starting.current = start;
    const save = await start;
    if (!save) return end();
    await save.promise;
    // Also when the card has left the screen before its save ended (a word's failed save).
    if (save.started) markSaved(shown.occurrence);
  }

  /** Reported before an answer: nothing counts, and the place asks for another sentence. */
  async function replace(occurrence: string): Promise<void> {
    if (leaving.current) return;
    leaving.current = true;
    if ((await stillThisSession(opened).catch(() => null)) === false) end();
    else replaceSentence(extra.id, occurrence);
  }

  return (
    <div className={lakeland ? clozeStyles.inSession : "flex flex-1 flex-col"} data-review-sentence="">
      <ClozeCard
        key={`${card.occurrence.occurrence_id}:${card.answerMode}`}
        language={language}
        sentence={card.entry.sentence}
        occurrence={card.occurrence}
        wordCard={card.wordCard}
        wordCardPending={card.wordCardPending}
        attribution={card.entry.attribution.kind === "in_house" ? card.entry.attribution : card.entry.attribution.attribution}
        answerMode={card.answerMode}
        mcOptions={card.mcOptions}
        onClassifying={() => { answered.current = true; }}
        onRecord={(resolved, responseMs, hintLevel) => record(card, resolved, responseMs, hintLevel)}
        onAdvance={() => {
          if (saved.current) advance(extra.id);
          else void replace(card.occurrence.occurrence_id);
        }}
        lakeland={lakeland}
      />
    </div>
  );
}
