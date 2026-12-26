"use client";

import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  cardLines,
  cachedContentIndex,
  indexCardIds,
  displayTarget,
  loadChunk,
  loadIndex,
  senseLines,
  shownQuestion,
  type LanguageCode,
  type LessonMember,
} from "../lib/content";
import { displayGloss } from "../lib/displayGloss";
import { englishLineMarks, englishMarks } from "@/lib/englishMarkers";
import { MarkedText } from "@/components/MarkedEnglish";
import { resolveGrammarCard } from "../lib/grammarCardPreview";
import { useNextBuild } from "../hooks/useNextBuild";
import { CardForms, CardLines } from "@/components/CardLines";
import { FormChips } from "./FormChips";
import styles from "./GrammarCardPreview.module.css";

interface GrammarCardPreviewContextValue {
  openCard: (cardId: string, label?: string) => void;
  courseCardIds?: ReadonlySet<string>;
}

const GrammarCardPreviewContext = createContext<GrammarCardPreviewContextValue>({
  openCard: () => undefined,
});

export function useGrammarCardPreview(): GrammarCardPreviewContextValue {
  return useContext(GrammarCardPreviewContext);
}

export interface GrammarCardLookupButtonProps {
  cardId: string;
  label: string;
  className?: string;
}

/** A sibling lookup control for a target word, answer option, or tile. */
export function GrammarCardLookupButton({
  cardId,
  label,
  className,
}: GrammarCardLookupButtonProps) {
  const { openCard, courseCardIds } = useGrammarCardPreview();
  if (!cardId) return null;
  if (courseCardIds && !courseCardIds.has(cardId)) return <>{label}</>;
  return (
    <button
      type="button"
      className={`${styles.lookup}${className ? ` ${className}` : ""}`}
      aria-label={`Look up ${label}`}
      data-card-id={cardId}
      onClick={() => openCard(cardId, label)}
    >
      {label}
    </button>
  );
}

/** Highlighted sentence text can remain a mark while retaining button semantics. */
export function GrammarCardLookupMark({ cardId, label }: { cardId: string; label: string }) {
  const { openCard, courseCardIds } = useGrammarCardPreview();
  if (courseCardIds && !courseCardIds.has(cardId)) {
    return <mark data-tested-span="true" aria-label="Tested words" className="rounded-lg bg-(--color-accent-pop)/15 px-1 text-(--color-accent-pop)">{label}</mark>;
  }
  return (
    <mark
      role="button"
      tabIndex={0}
      className={styles.lookup}
      aria-label={`Look up ${label}`}
      data-tested-span="true"
      data-card-id={cardId}
      onClick={() => openCard(cardId, label)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openCard(cardId, label);
        }
      }}
    >
      {label}
    </mark>
  );
}

interface PreviewState {
  open: boolean;
  cardId: string | null;
  label: string | undefined;
  status: "idle" | "loading" | "ready" | "error";
  member: LessonMember | null;
  error: string | null;
}

const INITIAL_STATE: PreviewState = {
  open: false,
  cardId: null,
  label: undefined,
  status: "idle",
  member: null,
  error: null,
};

function focusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex=\"-1\"])",
    ),
  );
}

function CardPreviewDialog({
  language,
  state,
  dialogId,
  onClose,
  onRetry,
}: {
  language: LanguageCode;
  state: PreviewState;
  dialogId: string;
  onClose: () => void;
  onRetry: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = `${dialogId}-title`;
  const descriptionId = `${dialogId}-description`;
  const next = useNextBuild();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const root = dialog;
    const elements = focusableElements(root);
    (closeRef.current ?? elements[0])?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const current = focusableElements(root);
      if (current.length === 0) {
        event.preventDefault();
        return;
      }
      const first = current[0];
      const last = current[current.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, state.status]);

  return (
    <div className={styles.backdrop} data-card-preview-backdrop>
      <div
        ref={dialogRef}
        className={styles.dialog}
        data-look-panel={next ? "sheet" : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
      >
        <div className={styles.header}>
          <div>
            <p className={next ? styles.eyebrow : "text-xs font-extrabold uppercase tracking-wide text-(--color-text-dim)"}>
              Card preview
            </p>
            <h2 id={titleId} className={next ? styles.word : "mt-1 text-xl font-extrabold"}>
              {state.label ?? state.cardId ?? "Grammar card"}
            </h2>
          </div>
          <button ref={closeRef} type="button" className={styles.close} onClick={onClose} aria-label="Close card preview">
            ×
          </button>
        </div>

        <div id={descriptionId} className={next ? styles.content : "mt-5 flex flex-col gap-4"}>
          {state.status === "loading" && (
            <p role="status" aria-live="polite" className={next ? styles.loadingLine : "text-sm font-bold text-(--color-text-dim)"}>
              Loading card…
            </p>
          )}
          {state.status === "error" && (
            <div className="flex flex-col gap-3">
              <p role="alert" className={`text-sm font-bold ${styles.error}`}>
                {state.error ?? "This card is unavailable."}
              </p>
              <button type="button" onClick={onRetry} data-look-action={next ? "second" : undefined} className={next ? styles.retry : "min-h-[44px] self-start rounded-xl bg-(--color-surface-raised) px-4 text-sm font-extrabold"}>
                Retry
              </button>
            </div>
          )}
          {state.status === "ready" && state.member && (
            <CardPreviewContent language={language} member={state.member} />
          )}
        </div>
      </div>
    </div>
  );
}

/** The card as the lookup dialog shows it. */
export function CardPreviewContent({ language, member }: { language: LanguageCode; member: LessonMember }) {
  useDisplayOverridesRevision();
  const next = useNextBuild();
  const lines = senseLines(member);
  const lined = cardLines(member, language);
  const lineClass = next ? styles.sense : "text-base font-semibold text-(--color-text-dim)";
  return (
    <>
      <p lang={language} className={next ? `target-text ${styles.lemma}` : "target-text text-2xl font-extrabold leading-snug"}>
        {shownQuestion(displayTarget(member, language), { language, id: member.nid, bare: member.target })}
      </p>
      {lined ? (
        <CardLines lines={lined} marks={englishLineMarks(member, lined, language)} lang={language} showForms className={next ? styles.senses : "flex flex-col gap-1"} lineClassName={lineClass} />
      ) : (
      <div className={next ? styles.senses : "flex flex-col gap-1"}>
        {lines.map((line, index) => {
          const shown = displayGloss(line);
          return (
            <p key={`${line}:${index}`} className={lineClass}>
              <MarkedText text={shown} marks={englishMarks(member, index, shown, language)} />
            </p>
          );
        })}
      </div>
      )}
      <CardForms member={member} lang={language} centered={false}>{(forms) => <FormChips forms={forms} lang={language} centered={false} />}</CardForms>
      {!lined && <p className={next ? styles.pos : "text-xs font-bold text-(--color-text-faint)"}>
        {member.npos ?? member.pos}
      </p>}
    </>
  );
}

export function GrammarCardPreviewProvider({
  language,
  children,
  onOpenCard,
}: {
  language: LanguageCode;
  children: ReactNode;
  onOpenCard?: (cardId: string) => void;
}) {
  const [state, setState] = useState<PreviewState>(INITIAL_STATE);
  // Reuse loaded course content; an unknown set preserves existing lookups.
  const index = cachedContentIndex(language);
  const courseCardIds = useMemo(() => index ? indexCardIds(index) : undefined, [index]);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const dialogId = `grammar-card-${useId().replace(/:/g, "")}`;

  useEffect(() => {
    mountedRef.current = true;
    requestRef.current += 1;
    setState(INITIAL_STATE);
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, [language]);

  const load = useCallback(
    (cardId: string, label?: string) => {
      const requestId = ++requestRef.current;
      setState({ open: true, cardId, label, status: "loading", member: null, error: null });
      void resolveGrammarCard(language, cardId)
        .then((member) => {
          if (!mountedRef.current || requestRef.current !== requestId) return;
          setState((current) => ({ ...current, status: "ready", member, error: null }));
        })
        .catch((error: unknown) => {
          if (!mountedRef.current || requestRef.current !== requestId) return;
          setState((current) => ({
            ...current,
            status: "error",
            member: null,
            error: "This card is unavailable. Try again.",
          }));
        });
    },
    [language],
  );

  const openCard = useCallback(
    (cardId: string, label?: string) => {
      if (!cardId) return;
      if (typeof document !== "undefined") {
        restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      onOpenCard?.(cardId);
      load(cardId, label);
    },
    [load, onOpenCard],
  );

  const close = useCallback(() => {
    requestRef.current += 1;
    setState(INITIAL_STATE);
    const restore = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (restore?.isConnected) restore.focus();
  }, []);

  const retry = useCallback(() => {
    if (state.cardId) load(state.cardId, state.label);
  }, [load, state.cardId, state.label]);

  return (
    <GrammarCardPreviewContext.Provider value={{ openCard, courseCardIds }}>
      {children}
      {state.open && (
        <CardPreviewDialog
          language={language}
          state={state}
          dialogId={dialogId}
          onClose={close}
          onRetry={retry}
        />
      )}
    </GrammarCardPreviewContext.Provider>
  );
}
