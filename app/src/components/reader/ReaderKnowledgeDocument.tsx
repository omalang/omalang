"use client";

import { stillCurrent } from "@/lib/reader/readerAccess";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  cancelLearningTap,
  cascadeLemmaKnown,
  markFromReading,
  readerCourseCards,
  settleLearningTap,
  tapLearning,
} from "@/lib/reader/actions";
import {
  buildBlockRuns,
  type ReaderDocumentRun,
} from "@/lib/reader/documentRuns";
import { readerMark } from "@/lib/reader/derivedLevel";
import type { ReaderInstanceLevel } from "@/lib/reader/knowledge";
import type { ProgressLabel } from "@/lib/progressPresentation";
import {
  type ReaderStore,
  getDocumentContent,
  getInstanceKnowledgeMarks,
  getLemmaKnownMarks,
  markLemmaLearning,
  restoreLemmaMarks,
  saveInstanceKnowledgeMark,
  type DocumentContent,
  type LemmaMarksBefore,
} from "@/lib/reader/repository";
import {
  loadSurfaceFormIndex,
  type SurfaceFormIndex,
} from "@/lib/reader/surfaceIndex";
import { isVoikkoEnabled } from "@/lib/reader/flag";
import { linkReaderTokens, type ReaderLemmaMatch } from "@/lib/reader/lemmaLinking";
import { analyzeWithVoikko } from "@/lib/reader/voikkoWorker";
import { READER_LANGUAGE_NAMES } from "@/lib/reader/language";
import type { LanguageCode } from "@/lib/content";
import { appendCustomRemove, lockEventLanguage, unlockEventLanguage } from "@/lib/events";
import { invalidate, stateByNid, subscribeDerivationRevision } from "@/lib/scheduler";
import { showToast } from "@/lib/toast";
import { displayGloss } from "@/lib/displayGloss";
import type { KnownLevel } from "./SectionReader";
import type { TokenOccurrence } from "@/lib/reader/types";
import { usePageGround } from "@/hooks/usePageGround";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import { BARE_KEY_TEXT, MARK_LINE, MARK_TEXT } from "./levelStyle";
import { QuietReadingButton } from "./QuietReadingButton";
import { ReaderListen, useLocalReaderVoice } from "./ReaderListen";
import styles from "@/components/reader/ForestReaderSupport.module.css";

type PlaceMark = { level: ReaderInstanceLevel; notionId?: string };

type ReadyState = {
  content: DocumentContent;
  matchByOccurrence: Map<string, ReaderLemmaMatch>;
  /** The course's name for each linked word; "new" is a word without a card. */
  cardByNid: Map<string, ProgressLabel>;
  /** The words marked Already knew in all own texts. */
  lemmaKnown: ReadonlySet<string>;
  /** The marks of single places. One can be stored for another word than the course links its place to now. */
  marks: ReadonlyMap<string, PlaceMark>;
  indexWarning?: string;
};

/** The numbers a tap stores for one occurrence of an own text. 1 and 3 are the old Recognize and Almost. */
const LEARNING: ReaderInstanceLevel = 2;
const ALREADY_KNEW: ReaderInstanceLevel = 4;

const LINE_CLASS = "underline decoration-2 underline-offset-[0.22em]";
/** The look's own colors: its fills, and the ink of each mark's own line. Known and Already knew are plain text.
 *  In the dark the learning line takes the amber of text: Storybook's own amber is under 3 to 1 on the fill. */
export const MARK_CLASS: Record<ProgressLabel, string> = {
  new: `${LINE_CLASS} bg-[var(--reader-new)] decoration-[var(--t-hint)] ${MARK_LINE.new}`,
  learning: `${LINE_CLASS} bg-[var(--reader-learning)] decoration-[var(--t-warning)] dark:decoration-[var(--t-amber-text)] ${MARK_LINE.learning}`,
  alreadyKnew: "",
  known: "",
};
const WORD_CLASS = "rounded-[0.28em] px-[0.08em]";

/** What one word shows: a mark on this occurrence speaks before one on the whole word. */
export function ownTextMark(card: ProgressLabel | undefined, lemmaKnown: boolean, instance?: ReaderInstanceLevel): ProgressLabel {
  return readerMark({
    card,
    known: instance === undefined ? lemmaKnown : instance === ALREADY_KNEW,
    marked: instance !== undefined,
  });
}

/** A place marked for another word than this is that word's. */
const belongsTo = (mark: PlaceMark | undefined, nid: string) => !mark?.notionId || mark.notionId === nid;

function withWord(words: ReadonlySet<string>, nid: string, on: boolean): ReadonlySet<string> {
  const next = new Set(words);
  if (on) next.add(nid);
  else next.delete(nid);
  return next;
}

const wordElement = (occurrenceId: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-reader-word-id]")].find((node) => node.dataset.readerWordId === occurrenceId);

export function ReaderKnowledgeDocument({ documentId,binding }: { documentId: string;binding:ReaderStore }) {
  const current=()=>stillCurrent(binding.snapshot);
  // The next build reads an imported text on the page surface; the header takes it.
  usePageGround(LAKELAND_SURFACE_GROUND);
  // This route loads documents from the browser-owned Reader store, so the
  // imported shelf is the collection that owns its documents.
  const libraryHref = "/reader/imported";
  const [state, setState] = useState<
    { kind: "loading" } | { kind: "missing" } | { kind: "ready"; data: ReadyState }
  >({ kind: "loading" });
  const readyLang = state.kind === "ready" ? state.data.content.document.targetLang : null;
  const [quiet, setQuiet] = useState(false);
  const [voiceRequested, setVoiceRequested] = useState(false);
  const [selected, setSelected] = useState<TokenOccurrence | null>(null);
  const [selectedInvokerId, setSelectedInvokerId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cascadePrompt, setCascadePrompt] = useState(false);
  /** The Already knew flashcard whose tap on Learning still has its line. */
  const [learning, setLearning] = useState<string | null>(null);
  /** The store's side of the taps on Learning, one after the other. */
  const storing = useRef<Promise<unknown>>(Promise.resolve());
  /** The last tap on Learning: how the course knows it, and how its marks are taken back. */
  const lastTap = useRef<{ nid: string; mark: (level: KnownLevel) => void; takeMarksBack: () => Promise<unknown> } | null>(null);
  /** The word last marked Learning: Tab leads from it to the line's Undo, and back. */
  const undoFrom = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSelected(null);
    setSelectedInvokerId(null);
    void (async () => {
      const content = await getDocumentContent(documentId,binding);
      if(!current())return;
      if (!content || cancelled) {
        if (!cancelled) setState({ kind: "missing" });
        return;
      }
      lockEventLanguage(content.document.targetLang);
      let indexWarning: string | undefined;
      let surfaceIndex: SurfaceFormIndex = new Map();
      try {
        surfaceIndex = await loadSurfaceFormIndex(
          content.document.targetLang as LanguageCode
        );
      } catch {
        indexWarning = "Course word links could not be loaded. Instance marks still work.";
      }
      if(cancelled||!current())return;
      let matchByOccurrence: Map<string, ReaderLemmaMatch>;
      try {
        matchByOccurrence = await linkReaderTokens(content.occurrences, surfaceIndex, {
          enabled:
            content.document.targetLang === "fi" &&
            surfaceIndex.size > 0 &&
            isVoikkoEnabled(),
          analyzer: analyzeWithVoikko,
        });
      } catch {
        if(cancelled||!current())return;
        indexWarning = "Finnish word analysis could not start. Exact course word links still work.";
        matchByOccurrence = await linkReaderTokens(content.occurrences, surfaceIndex, {
          enabled: false,
          analyzer: analyzeWithVoikko,
        });
      }
      if(cancelled||!current())return;
      const notionIds = [...new Set([...matchByOccurrence.values()].map((match) => match.nid))];
      const [instanceMarks, lemmaKnown, cardByNid] = await Promise.all([
        getInstanceKnowledgeMarks(content.document.ownerProfileId, content.document.id,binding),
        getLemmaKnownMarks(content.document.ownerProfileId, notionIds,binding),
        // Without a linked word there is no card to ask about, so the scheduler isn't started.
        notionIds.length ? stateByNid(notionIds) : new Map<string, ProgressLabel>(),
      ]);
      if (cancelled||!current()) return;
      setState({ kind: "ready", data: {
        content, matchByOccurrence, cardByNid, lemmaKnown,
        marks: new Map(instanceMarks.map((mark) => [mark.occurrenceId, mark])), indexWarning,
      } });
    })().catch(()=>{if(!cancelled&&current())setState({kind:"missing"});});
    return () => {
      cancelled = true;
      unlockEventLanguage();
    };
  }, [documentId,binding]);

  // The line with Undo belongs to this text. A phone may end a hidden app without another word.
  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === "hidden") settleLearningTap(); };
    document.addEventListener("visibilitychange", onVisibility);
    const onPageHide = () => settleLearningTap(true);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      settleLearningTap();
    };
  }, [documentId,binding]);

  // The line stands at the end of the page, behind every other word, and goes by itself.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented || !undoFrom.current) return;
      const undo = document.querySelector<HTMLElement>("[data-toast] button");
      const from = wordElement(undoFrom.current);
      if (!undo || !from) return;
      const to = document.activeElement === from && !event.shiftKey ? undo : document.activeElement === undo && event.shiftKey ? from : null;
      if (!to) return;
      event.preventDefault();
      to.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const matches = state.kind === "ready" ? state.data.matchByOccurrence : null;
  // A course word's name follows its card, as in the texts of the library.
  useEffect(() => {
    if (!matches?.size || !readyLang) return;
    void readerCourseCards(readyLang).catch(() => {});
    const nids = [...new Set([...matches.values()].map((match) => match.nid))];
    let asked = 0;
    const stop = subscribeDerivationRevision(() => {
      const mine = ++asked;
      void stateByNid(nids).then((cardByNid) => {
        if (mine !== asked || !current()) return;
        setState((now) => now.kind === "ready" && now.data.matchByOccurrence === matches ? { kind: "ready", data: { ...now.data, cardByNid } } : now);
      }).catch(() => {});
    });
    return () => { asked = -1; stop(); };
  }, [matches, readyLang]);

  const markByOccurrence = useMemo(() => {
    const result = new Map<string, ProgressLabel>();
    if (state.kind !== "ready") return result;
    const { content, matchByOccurrence, cardByNid, lemmaKnown, marks } = state.data;
    for (const { id } of content.occurrences) {
      const nid = matchByOccurrence.get(id)?.nid;
      const level = marks.get(id)?.level;
      result.set(id, nid !== undefined && nid === learning && level === LEARNING && belongsTo(marks.get(id), nid)
        ? "learning"
        : ownTextMark(nid === undefined ? undefined : cardByNid.get(nid), nid !== undefined && lemmaKnown.has(nid), level));
    }
    return result;
  }, [state, learning]);

  const selectedMatch = state.kind === "ready" && selected
    ? state.data.matchByOccurrence.get(selected.id)
    : undefined;
  const readyContent = state.kind === "ready" ? state.data.content : null;
  const voice = useLocalReaderVoice(readyContent?.document.targetLang ?? "", voiceRequested);
  const runsByBlock = useMemo<Map<string, ReaderDocumentRun[]>>(() => {
    if (!readyContent) return new Map();
    return new Map(readyContent.blocks.map((block) => [
      block.id,
      buildBlockRuns(block, readyContent.sentences, readyContent.occurrences),
    ]));
  }, [readyContent]);

  const setData = (openDocumentId: string, change: (data: ReadyState) => ReadyState) => setState((now) =>
    now.kind === "ready" && now.data.content.document.id === openDocumentId ? { kind: "ready", data: change(now.data) } : now);

  const closeMenu = () => {
    setSelected(null);
    setSelectedInvokerId(null);
    setCascadePrompt(false);
  };

  const openMenu = (occurrence: TokenOccurrence) => {
    setVoiceRequested(true);
    setSelected(occurrence);
    setSelectedInvokerId(occurrence.id);
    setCascadePrompt(false);
  };

  /** A place whose word the course doesn't know. */
  async function markPlace(level: ReaderInstanceLevel): Promise<void> {
    if (!current() || state.kind !== "ready" || !selected) return;
    const { document } = state.data.content;
    const occurrenceId = selected.id;
    setBusy(true);
    try {
      await saveInstanceKnowledgeMark({ ownerProfileId: document.ownerProfileId, documentId: document.id, occurrenceId, level }, binding);
      if(!current())return;
      setData(document.id, (data) => ({ ...data, marks: new Map(data.marks).set(occurrenceId, { level }) }));
    } catch {
      if(current())showToast({message:"Could not save this change."});
    } finally {
      if(current())setBusy(false);
    }
  }

  /**
   * "Learning" on a word of the course, as in the texts of the library: the word is learned once the line with Undo has
   * gone. The mark shows at every place of the word in this text, and its Already knew goes in all own texts.
   */
  function learnWord(): void {
    if (!current() || state.kind !== "ready" || !selected || !selectedMatch) return;
    const { nid, lemma } = selectedMatch;
    const { content: { document }, matchByOccurrence } = state.data;
    const occurrenceIds = [...matchByOccurrence].flatMap(([id, match]) => (match.nid === nid ? [id] : []));
    const from = selected.id;
    let stored: Promise<LemmaMarksBefore | null> | null = null;
    /** What is stored now, after an Undo or a failure. */
    const showStored = async () => {
      const [places, known] = await Promise.all([
        getInstanceKnowledgeMarks(document.ownerProfileId, document.id, binding),
        getLemmaKnownMarks(document.ownerProfileId, [nid], binding),
      ]);
      if (!current()) return;
      setData(document.id, (data) => ({
        ...data,
        marks: new Map(places.map((mark) => [mark.occurrenceId, mark])),
        lemmaKnown: withWord(data.lemmaKnown, nid, known.has(nid)),
      }));
    };
    const course = { currentReader: current, realizationId: Number(nid), lang: document.targetLang };
    const failed = async () => {
      if (!current()) return;
      showToast({ message: "Could not save this change." });
      await showStored().catch(() => {});
    };
    /** The marks from before the tap. False if they were never changed: then the failure has been told. */
    const takeMarksBack = async () => {
      const before = await stored;
      if (!before) return false;
      await restoreLemmaMarks(before, binding);
      await showStored();
      return true;
    };
    const mark = (level: KnownLevel) => {
      if (!current()) return;
      const first = !stored;
      let saved: Promise<boolean> | undefined;
      if (first) {
        lastTap.current = { nid, mark, takeMarksBack };
        setData(document.id, (data) => {
          const next = new Map(data.marks);
          for (const id of occurrenceIds) if (belongsTo(next.get(id), nid)) next.set(id, { level: LEARNING, notionId: nid });
          return { ...data, marks: next, lemmaKnown: withWord(data.lemmaKnown, nid, false) };
        });
        // Not from `stored`: its catch waits for the course to let go, and the course waits for this save.
        const save = storing.current.then(() => markLemmaLearning(
          { ownerProfileId: document.ownerProfileId, documentId: document.id, notionId: nid, occurrenceIds, level: LEARNING }, binding,
        ));
        saved = save.then(() => true, () => false);
        stored = save.catch(async () => {
          // Then nothing is learned or listed either.
          await cancelLearningTap(mark, current).catch(() => {});
          await failed();
          return null;
        });
        storing.current = stored;
      } else {
        storing.current = storing.current.then(takeMarksBack).catch(failed);
        // The button that was pressed goes with its line.
        if (window.document.activeElement?.closest("[data-toast]")) wordElement(from)?.focus({ preventScroll: true });
      }
      // In this same call: the tap is followed there. Only the write waits for the marks.
      void markFromReading({ ...course, level, ...(saved ? { saved } : {}) }).finally(() => { if (current()) invalidate(); }).catch(() => {
        // The course refused the tap, so its marks go back too; or its Undo, which has put them back itself.
        storing.current = storing.current.then(async () => { if (!first || await takeMarksBack()) await failed(); }).catch(failed);
      });
    };
    undoFrom.current = from;
    tapLearning({
      realizationId: course.realizationId, lang: course.lang, word: lemma, mark,
      show: (on) => setLearning((now) => (on ? nid : now === nid ? null : now)),
    });
    closeMenu();
  }

  async function markWordKnown(): Promise<void> {
    if (!current() || state.kind !== "ready" || !selectedMatch) return;
    setBusy(true);
    // Takes the place of a tap on Learning whose line still stands: nothing is learned, and the list is as before it.
    // The flashcard is the next question.
    const replaced = lastTap.current?.nid === selectedMatch.nid ? lastTap.current : null;
    let ended = replaced !== null;
    try {
      if (replaced) ended = await cancelLearningTap(replaced.mark, current);
      await storing.current;
      if(!current())return;
      // A place marked while the course didn't know its word isn't filed under the word yet. The mark for the word
      // drops what is filed under it, so those places are filed first. A mark filed under another word is that word's: it stays.
      const { document } = state.data.content;
      const kept = new Set<string>();
      const filed = new Map((await getInstanceKnowledgeMarks(document.ownerProfileId, document.id, binding)).map((mark) => [mark.occurrenceId, mark]));
      if(!current())return;
      for (const [occurrenceId, match] of state.data.matchByOccurrence) {
        const mark = match.nid === selectedMatch.nid ? filed.get(occurrenceId) : undefined;
        if (mark?.notionId && mark.notionId !== match.nid) kept.add(occurrenceId);
        if (!mark || mark.notionId) continue;
        await saveInstanceKnowledgeMark({
          ownerProfileId: document.ownerProfileId, documentId: document.id, occurrenceId, notionId: match.nid, level: mark.level,
        }, binding);
        if(!current())return;
      }
      await cascadeLemmaKnown({
        ownerProfileId: state.data.content.document.ownerProfileId,
        notionId: selectedMatch.nid,
        cascadeToCard: false, binding,
      });
      if(!current())return;
      setData(document.id, (data) => {
        const marks = new Map(data.marks);
        for (const [occurrenceId, match] of data.matchByOccurrence)
          if (match.nid === selectedMatch.nid && !kept.has(occurrenceId)) marks.delete(occurrenceId);
        return { ...data, marks, lemmaKnown: withWord(data.lemmaKnown, selectedMatch.nid, true) };
      });
      setCascadePrompt(true);
    } catch {
      // Never half of each: the word isn't Already knew, and it isn't learned either.
      if (ended && current()) await replaced?.takeMarksBack().catch(() => {});
      if(current())showToast({message:"Could not save this change."});
    } finally {
      if(current())setBusy(false);
    }
  }

  /** After the flashcard changed: read its name again, so this open text shows what reopening it would. */
  async function refreshCard(nid: string, openDocumentId: string): Promise<void> {
    let card: ProgressLabel | undefined;
    try {
      card = (await stateByNid([nid])).get(nid);
    } catch {
      return; // The flashcard is saved; its new name shows when the text is opened again.
    }
    if (!card || !current()) return;
    const label = card;
    setData(openDocumentId, (data) => ({ ...data, cardByNid: new Map(data.cardByNid).set(nid, label) }));
  }

  async function cascadeToFlashcard(): Promise<void> {
    if (!current() || state.kind !== "ready" || !selectedMatch) return;
    setBusy(true);
    try {
      await cascadeLemmaKnown({
        ownerProfileId: state.data.content.document.ownerProfileId,
        notionId: selectedMatch.nid,
        cascadeToCard: true,
      });
      if(!current())return;
      // Known is done with: the word leaves the list, as in the texts of the library.
      await appendCustomRemove({ concept: selectedMatch.nid, lang: state.data.content.document.targetLang });
      if(!current())return;
      invalidate();
      await refreshCard(selectedMatch.nid, state.data.content.document.id);
      if(!current())return;
      showToast({ message: "Flashcard marked Already knew" });
      closeMenu();
    } catch {
      if(current())showToast({message:"Could not save this change."});
    } finally {
      if(current())setBusy(false);
    }
  }

  if (state.kind === "loading") return <ReaderLoading />;
  if (state.kind === "missing") return <ReaderMissing />;

  const { content, indexWarning } = state.data;
  return (
    <main className={`${styles.page} ${styles.contentStack}`}>
      <header className={styles.proseHeader}>
        <Link href={libraryHref} className={styles.backLink}>
          ‹ Library
        </Link>
        <h1 className={styles.pageTitle} data-reader-heading tabIndex={-1}>
          {content.document.title}
        </h1>
        <p className={`${styles.proseMeta} flex flex-wrap items-center gap-x-2 text-xs font-semibold text-(--color-text-dim)`}>
          <span className="uppercase text-(--color-accent)">{READER_LANGUAGE_NAMES[content.document.targetLang]}</span>
          {!quiet && (
            <>
              <span aria-hidden>·</span>
              <span>{content.revision.characterCount.toLocaleString()} characters</span>
              <span aria-hidden>·</span>
              <span>{content.revision.sentenceCount} sentences</span>
            </>
          )}
        </p>
        {indexWarning ? <p className={styles.warning}>{indexWarning}</p> : null}
      </header>

      <div className={quiet ? styles.toolsQuiet : undefined}>
        <QuietReadingButton quiet={quiet} onToggle={() => setQuiet(value => !value)} className={styles.secondaryAction} />
      </div>
      {!quiet && <KnowledgeLegend />}
      <article className="target-text flex flex-col gap-4 text-lg leading-[1.9] text-(--color-text)">
        {content.blocks.map((block) => {
          const runs = runsByBlock.get(block.id) ?? [];
          const children = runs.map((run, index) => {
            const { occurrence } = run;
            if (!occurrence) return <span key={`${block.id}-${index}`}>{run.text}</span>;
            const analyzer = state.data.matchByOccurrence.get(occurrence.id)?.analyzer;
            const mark = markByOccurrence.get(occurrence.id) ?? "new";
            const base = `-mx-[0.04em] ${WORD_CLASS}`;
            return (
              <button
                key={occurrence.id}
                type="button"
                onClick={() => openMenu(occurrence)}
                data-reader-word-id={occurrence.id}
                data-analyzer={analyzer}
                data-mark={quiet ? undefined : mark}
                className={quiet ? base : `${base} transition-[filter,transform] hover:brightness-110 active:scale-95 motion-reduce:active:scale-none ${MARK_CLASS[mark]}`}
                aria-label={quiet ? undefined : `${run.text}, ${MARK_TEXT[mark]}`}
              >
                {run.text}
              </button>
            );
          });
          return block.type === "heading"
            ? <h2 key={block.id} className="text-xl font-extrabold">{children}</h2>
            : <p key={block.id} className="whitespace-pre-wrap">{children}</p>;
        })}
      </article>

      {selected ? (
        <WordMenu
          quiet={quiet}
          voice={voice}
          lang={content.document.targetLang}
          documentId={documentId}
          occurrence={selected}
          invokerId={selectedInvokerId ?? selected.id}
          match={selectedMatch}
          mark={markByOccurrence.get(selected.id) ?? "new"}
          busy={busy}
          cascadePrompt={cascadePrompt}
          onClose={closeMenu}
          onLearnWord={learnWord}
          onSetLevel={(level) => void markPlace(level)}
          onMarkWordKnown={() => void markWordKnown()}
          onCascade={() => void cascadeToFlashcard()}
          onSkipCascade={closeMenu}
        />
      ) : null}
    </main>
  );
}

function KnowledgeLegend() {
  return (
    <div className={`${styles.legend} flex flex-wrap items-center gap-3 text-[11px] font-extrabold uppercase tracking-wide text-(--color-text-dim)`} aria-label="Word knowledge marks">
      {(["new", "learning"] as const).map((mark) => (
        <span key={mark} data-legend-mark={mark} className={`${WORD_CLASS} text-(--color-text) ${MARK_CLASS[mark]}`}>{MARK_TEXT[mark]}</span>
      ))}
      <span data-legend-mark="known" className="inline-flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-3 rounded-[3px] border border-(--color-text-faint)" />
        {BARE_KEY_TEXT}
      </span>
    </div>
  );
}

export function WordMenu(props: {
  quiet: boolean;
  lang: string;
  voice: SpeechSynthesisVoice | null;
  documentId: string;
  occurrence: TokenOccurrence;
  invokerId: string;
  match?: ReaderLemmaMatch;
  mark: ProgressLabel;
  busy: boolean;
  cascadePrompt: boolean;
  onClose(): void;
  onLearnWord(): void;
  onSetLevel(level: ReaderInstanceLevel): void;
  onMarkWordKnown(): void;
  onCascade(): void;
  onSkipCascade(): void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  /** A form of two words: the buttons name the one they mark. */
  const named = (choice: string) => props.match?.others?.length
    ? <span>{choice} “<span className="target-text">{props.match.lemma}</span>”</span>
    : choice;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const restoreOverflowOnFailure = () => {
      document.body.style.overflow = previousOverflow;
    };

    if (!dialog.open) {
      if (typeof dialog.showModal === "function") {
        try {
          dialog.showModal();
        } catch {
          // A real browser must never silently downgrade a failed modal
          // opening to a non-modal, body-locked dialog.
          if (process.env.NODE_ENV === "test") {
            dialog.setAttribute("open", "");
          } else {
            restoreOverflowOnFailure();
            props.onClose();
            return;
          }
      }
      } else if (process.env.NODE_ENV === "test") {
        // The unit DOM does not implement native dialog methods. Real
        // browsers take the showModal path, including native inertness and
        // focus containment.
        dialog.setAttribute("open", "");
      } else {
        restoreOverflowOnFailure();
        props.onClose();
        return;
      }
    }

    dialog.querySelector<HTMLElement>("[data-reader-dialog-close]")?.focus({
      preventScroll: true,
    });

    return () => {
      document.body.style.overflow = previousOverflow;
      if (dialog.open && typeof dialog.close === "function") dialog.close();

      const invoker = [...document.querySelectorAll<HTMLElement>("[data-reader-word-id]")]
        .find((node) => node.dataset.readerWordId === props.invokerId);
      const fallback = document.querySelector<HTMLElement>(
        "[data-reader-heading], a[href='/reader/imported'], a[href='/reader/library']"
      );
      (invoker ?? fallback)?.focus({ preventScroll: true });
    };
  }, [props.invokerId]);

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.dialog} z-40`}
      aria-modal="true"
      aria-labelledby="reader-word-title"
      // The report sheet is a dialog portaled out of this one, but React still
      // bubbles its events here: only this dialog's own events close it or trap Tab.
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        props.onClose();
      }}
      // Effect replay can deliver a queued close after this modal has reopened.
      onClose={(event) => {
        if (event.target === event.currentTarget && !event.currentTarget.open) props.onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || !event.currentTarget.contains(event.target as Node)) return;
        const focusable = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"
          )
        ).filter((node) => {
          if (
            node.hidden ||
            node.closest("[hidden], [aria-hidden='true']") ||
            node.getAttribute("aria-disabled") === "true"
          ) {
            return false;
          }
          const style = window.getComputedStyle(node);
          return style.display !== "none" && style.visibility !== "hidden";
        });
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        const card = event.currentTarget.querySelector<HTMLElement>("[data-reader-word-card]");
        if (!card) return;
        const rect = card.getBoundingClientRect();
        const inside =
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom;
        if (!inside) props.onClose();
      }}
    >
      <section
        data-reader-word-card
        aria-labelledby="reader-word-title"
        className={styles.dialogCard}
        data-look-panel="sheet"
      >
        <div className={styles.dialogHeader}>
          <div>
            <p id="reader-word-title" className={styles.dialogTitle + " target-text text-2xl font-extrabold"}>{props.occurrence.surface}</p>
            {props.match ? (
              [props.match, ...(props.match.others ?? [])].map((match) => (
                <p key={match.nid} className="mt-1 text-sm text-(--color-text-dim)">{match.lemma} · {displayGloss(match.english)}</p>
              ))
            ) : (
              <p className="mt-1 text-sm font-semibold text-(--color-text-dim)">Not in the course yet.</p>
            )}
            <ReaderListen
              key={props.occurrence.id}
              lang={props.lang}
              surface={props.occurrence.surface}
              voice={props.voice}
            />
          </div>
          <div className="flex items-start gap-1">
            <button type="button" data-reader-dialog-close onClick={props.onClose} className={styles.dialogClose} aria-label="Close word menu">×</button>
          </div>
        </div>

        {props.quiet ? null : props.cascadePrompt ? (
          <div className={styles.promptCard}>
            <p className="font-extrabold">Cleared everywhere in Reader.</p>
            <p className="mt-1 text-sm text-(--color-text-dim)">Also mark the flashcard as Already knew? This uses your Already-knew schedule.</p>
            <div className={styles.dialogAnswers} data-numbered-choices="true" role="group" aria-label="Flashcard action">
              <div className={styles.dialogActions} data-look-actions="">
              <MenuButton onClick={props.onSkipCascade} disabled={props.busy} choiceNumber={1}>Not now</MenuButton>
              <MenuButton onClick={props.onCascade} disabled={props.busy} primary choiceNumber={2}>Mark as Already knew</MenuButton>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className={styles.dialogSection}>
              <p className="mb-2 text-xs font-extrabold uppercase tracking-wide text-(--color-text-dim)">{MARK_TEXT[props.mark]}</p>
              <div data-numbered-choices="true" role="group" aria-label="Occurrence knowledge level">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <MenuButton onClick={() => props.match ? props.onLearnWord() : props.onSetLevel(LEARNING)} disabled={props.busy} choiceNumber={1}>{named(MARK_TEXT.learning)}</MenuButton>
                {/* A word the course doesn't know has nothing but this place to mark. */}
                <MenuButton onClick={() => props.match ? props.onMarkWordKnown() : props.onSetLevel(ALREADY_KNEW)} disabled={props.busy} choiceNumber={2}>
                  {named(MARK_TEXT.alreadyKnew)}
                </MenuButton>
                </div>
              </div>
            </div>
          </>
        )}
      </section>
    </dialog>
  );
}

function MenuButton({ children, onClick, disabled, primary = false, choiceNumber }: {
  children: React.ReactNode;
  onClick(): void;
  disabled: boolean;
  primary?: boolean;
  choiceNumber?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-choice-number={choiceNumber}
      aria-keyshortcuts={choiceNumber !== undefined && choiceNumber <= 9 ? String(choiceNumber) : undefined}
      className={`${styles.dialogButton} flex-1 disabled:opacity-40`}
      data-look-action={primary ? "main" : "second"}
    >
      {choiceNumber !== undefined ? (
        <span aria-hidden="true" className="mr-2 inline-flex h-5 min-w-5 items-center justify-center rounded bg-black/10 px-1 text-[10px] font-black tabular-nums">
          {choiceNumber}
        </span>
      ) : null}
      {children}
    </button>
  );
}

function ReaderLoading() {
  return <main className={`${styles.page} ${styles.statusState}`}><p>Linking course words…</p></main>;
}

function ReaderMissing() {
  return <main className={`${styles.page} ${styles.unavailable}`}><h1 className={styles.pageTitle}>Document not found</h1><Link href="/reader/imported" className={styles.secondaryAction} data-look-action="second">Back to library</Link></main>;
}
