"use client";

import { ReportFlagButton } from "@/components/ReportProblem";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { cascadeLemmaKnown, routeWordFromReading } from "@/lib/reader/actions";
import {
  buildBlockRuns,
  type ReaderDocumentRun,
} from "@/lib/reader/documentRuns";
import {
  resolveReaderKnowledgeLevel,
  type ReaderInstanceLevel,
  type ReaderKnowledgeLevel,
} from "@/lib/reader/knowledge";
import {
  getStoredFromReadingAutoAddEnabled,
  setStoredFromReadingAutoAddEnabled,
} from "@/lib/reader/preferences";
import {
  getDocumentContent,
  getInstanceKnowledgeMarks,
  getLemmaKnownMarks,
  saveInstanceKnowledgeMark,
  type DocumentContent,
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
import { lockEventLanguage, unlockEventLanguage } from "@/lib/events";
import { getState, invalidate } from "@/lib/scheduler";
import { showToast } from "@/lib/toast";
import type { TokenOccurrence } from "@/lib/reader/types";
import { usePageGround } from "@/hooks/usePageGround";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import styles from "@/components/reader/ForestReaderSupport.module.css";

type ReadyState = {
  content: DocumentContent;
  matchByOccurrence: Map<string, ReaderLemmaMatch>;
  levelByOccurrence: Map<string, ReaderKnowledgeLevel>;
  instanceByOccurrence: Map<string, ReaderInstanceLevel>;
  indexWarning?: string;
};

const LEVEL_CLASS: Record<ReaderKnowledgeLevel, string> = {
  0: "bg-[#68d8f4]/45 decoration-[#1aa7ca]",
  1: "bg-[#ffd166]/55 decoration-[#d49b16]",
  2: "bg-[#f4a261]/48 decoration-[#d87631]",
  3: "bg-[#e97855]/38 decoration-[#c85137]",
  4: "bg-transparent decoration-transparent",
};

export function ReaderKnowledgeDocument() {
  const { documentId } = useParams<{ documentId: string }>();
  // The next build reads an imported text on the page surface; the header takes it.
  usePageGround(LAKELAND_SURFACE_GROUND);
  // This route loads documents from the browser-owned Reader store, so the
  // imported shelf is the collection that owns its documents.
  const libraryHref = "/reader/imported";
  const [state, setState] = useState<
    { kind: "loading" } | { kind: "missing" } | { kind: "ready"; data: ReadyState }
  >({ kind: "loading" });
  const [selected, setSelected] = useState<TokenOccurrence | null>(null);
  const [selectedInvokerId, setSelectedInvokerId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cascadePrompt, setCascadePrompt] = useState(false);
  const [fromReadingPrompt, setFromReadingPrompt] = useState(false);
  const [autoAdd, setAutoAdd] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSelected(null);
    setSelectedInvokerId(null);
    setAutoAdd(getStoredFromReadingAutoAddEnabled());
    void (async () => {
      const content = await getDocumentContent(documentId);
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
        indexWarning = "Finnish word analysis could not start. Exact course word links still work.";
        matchByOccurrence = await linkReaderTokens(content.occurrences, surfaceIndex, {
          enabled: false,
          analyzer: analyzeWithVoikko,
        });
      }
      const notionIds = [...new Set([...matchByOccurrence.values()].map((match) => match.nid))];
      const [instanceMarks, lemmaKnown, scheduled] = await Promise.all([
        getInstanceKnowledgeMarks(content.document.ownerProfileId, content.document.id),
        getLemmaKnownMarks(content.document.ownerProfileId, notionIds),
        Promise.all(notionIds.map(async (nid) => [nid, (await getState(nid))?.card.scheduled_days ?? null] as const)),
      ]);
      if (cancelled) return;
      const instanceByOccurrence = new Map(
        instanceMarks.map((mark) => [mark.occurrenceId, mark.level])
      );
      const daysByNid = new Map(scheduled);
      const levelByOccurrence = new Map<string, ReaderKnowledgeLevel>();
      for (const occurrence of content.occurrences) {
        const match = matchByOccurrence.get(occurrence.id);
        levelByOccurrence.set(occurrence.id, resolveReaderKnowledgeLevel({
          scheduledDays: match ? daysByNid.get(match.nid) ?? null : null,
          lemmaKnown: match ? lemmaKnown.has(match.nid) : false,
          instanceLevel: instanceByOccurrence.get(occurrence.id),
        }));
      }
      setState({ kind: "ready", data: {
        content, matchByOccurrence, levelByOccurrence,
        instanceByOccurrence, indexWarning,
      } });
    })();
    return () => {
      cancelled = true;
      unlockEventLanguage();
    };
  }, [documentId]);

  const selectedMatch = state.kind === "ready" && selected
    ? state.data.matchByOccurrence.get(selected.id)
    : undefined;
  const readyContent = state.kind === "ready" ? state.data.content : null;
  const runsByBlock = useMemo<Map<string, ReaderDocumentRun[]>>(() => {
    if (!readyContent) return new Map();
    return new Map(readyContent.blocks.map((block) => [
      block.id,
      buildBlockRuns(block, readyContent.sentences, readyContent.occurrences),
    ]));
  }, [readyContent]);

  const closeMenu = () => {
    setSelected(null);
    setSelectedInvokerId(null);
    setCascadePrompt(false);
    setFromReadingPrompt(false);
  };

  const openMenu = (occurrence: TokenOccurrence) => {
    setSelected(occurrence);
    setSelectedInvokerId(occurrence.id);
    setCascadePrompt(false);
    setFromReadingPrompt(false);
  };

  async function setInstanceLevel(level: ReaderInstanceLevel): Promise<void> {
    if (state.kind !== "ready" || !selected) return;
    setBusy(true);
    try {
      await saveInstanceKnowledgeMark({
        ownerProfileId: state.data.content.document.ownerProfileId,
        documentId: state.data.content.document.id,
        occurrenceId: selected.id,
        notionId: selectedMatch?.nid,
        level,
      });
      const instanceByOccurrence = new Map(state.data.instanceByOccurrence);
      instanceByOccurrence.set(selected.id, level);
      const levelByOccurrence = new Map(state.data.levelByOccurrence);
      levelByOccurrence.set(selected.id, level);
      setState({ kind: "ready", data: { ...state.data, instanceByOccurrence, levelByOccurrence } });
      if ((level === 1 || level === 3) && selectedMatch) {
        if (autoAdd) {
          await routeWordFromReading({ notionId: selectedMatch.nid, approved: true });
          showToast({ message: "Added to From reading" });
        } else {
          setFromReadingPrompt(true);
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function markWordKnown(): Promise<void> {
    if (state.kind !== "ready" || !selectedMatch) return;
    setBusy(true);
    try {
      await cascadeLemmaKnown({
        ownerProfileId: state.data.content.document.ownerProfileId,
        notionId: selectedMatch.nid,
        cascadeToCard: false,
      });
      const levelByOccurrence = new Map(state.data.levelByOccurrence);
      const instanceByOccurrence = new Map(state.data.instanceByOccurrence);
      for (const [occurrenceId, match] of state.data.matchByOccurrence) {
        if (match.nid === selectedMatch.nid) {
          levelByOccurrence.set(occurrenceId, 4);
          instanceByOccurrence.delete(occurrenceId);
        }
      }
      setState({ kind: "ready", data: { ...state.data, levelByOccurrence, instanceByOccurrence } });
      setCascadePrompt(true);
      setFromReadingPrompt(false);
    } finally {
      setBusy(false);
    }
  }

  async function cascadeToFlashcard(): Promise<void> {
    if (state.kind !== "ready" || !selectedMatch) return;
    setBusy(true);
    try {
      await cascadeLemmaKnown({
        ownerProfileId: state.data.content.document.ownerProfileId,
        notionId: selectedMatch.nid,
        cascadeToCard: true,
      });
      invalidate();
      showToast({ message: "Flashcard marked Already knew" });
      closeMenu();
    } finally {
      setBusy(false);
    }
  }

  async function addFromReading(): Promise<void> {
    if (!selectedMatch) return;
    setBusy(true);
    try {
      await routeWordFromReading({ notionId: selectedMatch.nid, approved: true });
      showToast({ message: "Added to From reading" });
      setFromReadingPrompt(false);
    } finally {
      setBusy(false);
    }
  }

  if (state.kind === "loading") return <ReaderLoading />;
  if (state.kind === "missing") return <ReaderMissing />;

  const { content, levelByOccurrence, indexWarning } = state.data;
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
          <span aria-hidden>·</span>
          <span>{content.revision.characterCount.toLocaleString()} characters</span>
          <span aria-hidden>·</span>
          <span>{content.revision.sentenceCount} sentences</span>
        </p>
        {indexWarning ? <p className={styles.warning}>{indexWarning}</p> : null}
      </header>

      <KnowledgeLegend />
      <article className="target-text flex flex-col gap-4 text-lg leading-[1.9] text-(--color-text)">
        {content.blocks.map((block) => {
          const runs = runsByBlock.get(block.id) ?? [];
          const children = runs.map((run, index) => run.occurrence ? (
            <button
              key={run.occurrence.id}
              type="button"
              onClick={() => openMenu(run.occurrence!)}
              data-reader-word-id={run.occurrence.id}
              data-analyzer={state.data.matchByOccurrence.get(run.occurrence.id)?.analyzer}
              className={`-mx-[0.04em] rounded-[0.28em] px-[0.08em] underline decoration-2 underline-offset-[0.22em] transition-[filter,transform] hover:brightness-110 active:scale-95 ${state.data.matchByOccurrence.get(run.occurrence.id)?.analyzer === "voikko" ? "decoration-dotted" : "decoration-solid"} ${LEVEL_CLASS[levelByOccurrence.get(run.occurrence.id) ?? 0]}`}
              aria-label={`${run.text}, knowledge level ${levelByOccurrence.get(run.occurrence.id) ?? 0}`}
            >
              {run.text}
            </button>
          ) : <span key={`${block.id}-${index}`}>{run.text}</span>);
          return block.type === "heading"
            ? <h2 key={block.id} className="text-xl font-extrabold">{children}</h2>
            : <p key={block.id} className="whitespace-pre-wrap">{children}</p>;
        })}
      </article>

      {selected ? (
        <WordMenu
          documentId={documentId}
          occurrence={selected}
          invokerId={selectedInvokerId ?? selected.id}
          match={selectedMatch}
          level={levelByOccurrence.get(selected.id) ?? 0}
          busy={busy}
          cascadePrompt={cascadePrompt}
          fromReadingPrompt={fromReadingPrompt}
          autoAdd={autoAdd}
          onClose={closeMenu}
          onSetLevel={(level) => void setInstanceLevel(level)}
          onMarkWordKnown={() => void markWordKnown()}
          onCascade={() => void cascadeToFlashcard()}
          onSkipCascade={closeMenu}
          onAddFromReading={() => void addFromReading()}
          onAutoAddChange={(enabled) => {
            setAutoAdd(enabled);
            setStoredFromReadingAutoAddEnabled(enabled);
          }}
        />
      ) : null}
    </main>
  );
}

function KnowledgeLegend() {
  return (
    <div className={`${styles.legend} flex flex-wrap items-center gap-3 text-[11px] font-extrabold uppercase tracking-wide text-(--color-text-dim)`} aria-label="Word knowledge colors">
      <LegendDot color="bg-[#68d8f4]" label="New" />
      <LegendDot color="bg-[#ffd166]" label="Recognize" />
      <LegendDot color="bg-[#f4a261]" label="Learning" />
      <LegendDot color="bg-[#e97855]" label="Almost" />
      <LegendDot color="bg-transparent ring-1 ring-(--color-text-faint)" label="Known" />
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return <span className="flex items-center gap-1.5"><span className={`h-2.5 w-2.5 rounded-full ${color}`} />{label}</span>;
}

function WordMenu(props: {
  documentId: string;
  occurrence: TokenOccurrence;
  invokerId: string;
  match?: ReaderLemmaMatch;
  level: ReaderKnowledgeLevel;
  busy: boolean;
  cascadePrompt: boolean;
  fromReadingPrompt: boolean;
  autoAdd: boolean;
  onClose(): void;
  onSetLevel(level: ReaderInstanceLevel): void;
  onMarkWordKnown(): void;
  onCascade(): void;
  onSkipCascade(): void;
  onAddFromReading(): void;
  onAutoAddChange(enabled: boolean): void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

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
      onClose={(event) => { if (event.target === event.currentTarget) props.onClose(); }}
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
        className={`${styles.dialogCard} shadow-2xl`}
      >
        <div className={styles.dialogHeader}>
          <div>
            <p id="reader-word-title" className={styles.dialogTitle + " target-text text-2xl font-extrabold"}>{props.occurrence.surface}</p>
            {props.match ? (
              <p className="mt-1 text-sm text-(--color-text-dim)">{props.match.lemma} · {props.match.english}</p>
            ) : (
              <p className="mt-1 text-sm font-semibold text-(--color-text-dim)">Not in the course yet.</p>
            )}
          </div>
          <div className="flex items-start gap-1">
            {/* Report a problem (beta kit item 8): never hides the word's card. */}
            <ReportFlagButton
              label="Report a problem with this word"
              target={{
                screen: "reader",
                concept: props.match ? props.match.nid : `reader:${props.documentId}`,
                card: props.match
                  ? { target: props.match.lemma, syns: [], en: props.match.english }
                  : { target: props.occurrence.surface, syns: [] },
                ids: { document_id: props.documentId },
                subject: (
                  <span className="font-bold text-(--color-text)">
                    {props.occurrence.surface}
                    {props.match ? ` · ${props.match.lemma} · ${props.match.english}` : ""}
                  </span>
                ),
              }}
            />
            <button type="button" data-reader-dialog-close onClick={props.onClose} className={styles.dialogClose} aria-label="Close word menu">×</button>
          </div>
        </div>

        {props.cascadePrompt ? (
          <div className={styles.promptCard}>
            <p className="font-extrabold">Cleared everywhere in Reader.</p>
            <p className="mt-1 text-sm text-(--color-text-dim)">Also mark the flashcard as Already knew? This uses your Already-knew schedule.</p>
            <div
              className={styles.dialogActions}
              data-numbered-choices="true"
              role="group"
              aria-label="Flashcard action"
            >
              <MenuButton onClick={props.onSkipCascade} disabled={props.busy} choiceNumber={1}>Not now</MenuButton>
              <MenuButton onClick={props.onCascade} disabled={props.busy} primary choiceNumber={2}>Mark as Already knew</MenuButton>
            </div>
          </div>
        ) : (
          <>
            <div className={styles.dialogSection}>
              <p className="mb-2 text-xs font-extrabold uppercase tracking-wide text-(--color-text-dim)">This occurrence · level {props.level}</p>
              <div
                className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                data-numbered-choices="true"
                role="group"
                aria-label="Occurrence knowledge level"
              >
                <MenuButton onClick={() => props.onSetLevel(1)} disabled={props.busy} choiceNumber={1}>Recognize</MenuButton>
                <MenuButton onClick={() => props.onSetLevel(3)} disabled={props.busy} choiceNumber={2}>Almost</MenuButton>
                <MenuButton onClick={() => props.onSetLevel(4)} disabled={props.busy} choiceNumber={3}>Known</MenuButton>
              </div>
              <button type="button" onClick={() => props.onSetLevel(4)} disabled={props.busy} className={`${styles.dialogButton} mt-2 w-full disabled:opacity-40`}>
                Mark known — this instance only
              </button>
            </div>

            {props.match ? (
              <button type="button" onClick={props.onMarkWordKnown} disabled={props.busy} className={`${styles.dialogButton} ${styles.dialogPrimary} mt-4 w-full disabled:opacity-40`}>
                Mark word known — every document
              </button>
            ) : null}

            {props.fromReadingPrompt && props.match ? (
              <div className={styles.promptCard}>
                <p className="font-extrabold">Add this word to From reading?</p>
                <p className="mt-1 text-xs text-(--color-text-dim)">Adds it to From reading; a card is created when you study.</p>
                <label className={`${styles.checkboxRow} mt-3`}>
                  <input type="checkbox" checked={props.autoAdd} onChange={(event) => props.onAutoAddChange(event.target.checked)} />
                  Always add after a partial mark
                </label>
                <div
                  className={styles.dialogActions}
                  data-numbered-choices="true"
                  role="group"
                  aria-label="From reading action"
                >
                  <MenuButton onClick={props.onClose} disabled={props.busy} choiceNumber={1}>Skip</MenuButton>
                  <MenuButton onClick={props.onAddFromReading} disabled={props.busy} primary choiceNumber={2}>Add to From reading</MenuButton>
                </div>
              </div>
            ) : null}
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
      className={`${styles.dialogButton} ${primary ? styles.dialogPrimary : ""} flex-1 disabled:opacity-40`}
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
  return <main className={`${styles.page} ${styles.unavailable}`}><h1 className={styles.pageTitle}>Document not found</h1><Link href="/reader/imported" className={styles.secondaryAction}>Back to library</Link></main>;
}
