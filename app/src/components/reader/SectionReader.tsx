"use client";

/**
 * Renders one resolved section and everything a learner does inside it.
 *
 * Once a section is loaded nothing here touches the network: colouring, the word
 * panel, and both mark-known actions read and write local state only. That is
 * the point of shipping resolution together with the text.
 *
 * Two performance decisions carry the whole component. Clicks and keys are
 * delegated to the container, not bound per token, because a chapter runs to
 * tens of thousands of words and that many listeners costs both memory and
 * attach time. And marking a word recomputes only the level array, never the
 * block elements, so the most common action does not re-render the document.
 *
 * The keyboard model is the same shape as the pointer one. A passage is one Tab
 * stop, not one stop per word; arrows move a roving focus inside it, Enter or
 * Space opens the panel and hands focus to it, and closing hands focus back to
 * the exact word that opened it. Blocks are memoised so an arrow press
 * re-renders the block it leaves and the block it enters, and nothing else.
 */

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  displayBlocks,
  withoutRepeatedTitle,
  hasAlt,
  mweOf,
  readToken,
  tokenCount,
  tokensByBlock,
  TOKEN_COLUMNS,
  type SectionPayload,
  type SectionToken,
} from "@/lib/reader/section";
import { languageName } from "@/lib/reader/language";
import { documentIdOf } from "@/lib/reader/documentManifest";
import { ReportFlagButton } from "@/components/ReportProblem";
import {
  wordPanelModel,
  type WordInterpretation,
} from "@/lib/reader/wordPanel";
import {
  READER_KEYBOARD_INSTRUCTION,
  entryToken,
  lexicalOrder,
  lexicalPositions,
  moveTarget,
  readerKeyCommand,
} from "./readerKeyboard";
import { ChevronIcon } from "./lakelandIcons";
import lk from "./LakelandReader.module.css";

export type KnownLevel = 0 | 1 | 2 | 3 | 4 | 5;

/**
 * The rungs a learner can actually set, in climbing order.
 *
 * NEW is deliberately absent: it is the state of a word nobody has touched
 * yet, not a choice anyone makes. Offering it as a button would mean offering
 * "un-know this", which is what the ladder's lower rungs already do.
 */
/**
 * Keep the phone sheet and desktop card inside the available viewport.
 * The measured navigation height includes wrapping and safe-area padding.
 * Overflow scrolls within the panel, so enlarged text cannot hide its actions.
 */
export const WORD_PANEL_CLASS =
  "fixed inset-x-0 bottom-[var(--app-tabbar-height,0px)] z-20 max-h-[calc(100dvh-var(--app-navigation-height,72px)-var(--app-tabbar-height,0px)-16px)] overflow-y-auto overscroll-contain rounded-t-[22px] border-t-2 border-(--color-border-hairline) bg-(--color-surface) px-[18px] pb-4 pt-2.5 shadow-[0_-10px_24px_color-mix(in_srgb,var(--color-text)_10%,transparent)] sm:fixed sm:inset-x-auto sm:right-[max(16px,calc((100vw-768px)/2+16px))] sm:top-[calc(var(--app-navigation-height,49px)+16px)] sm:bottom-auto sm:max-h-[calc(100dvh-var(--app-navigation-height,49px)-32px)] sm:w-[296px] sm:rounded-[18px] sm:border-2 sm:p-4 sm:shadow-[0_8px_0_color-mix(in_srgb,var(--color-text)_8%,transparent),0_16px_32px_color-mix(in_srgb,var(--color-text)_14%,transparent)]";

export const LADDER: { level: KnownLevel; label: string; fill: string; ink: string }[] = [
  { level: 2, label: "Seen", fill: "var(--reader-seen)", ink: "var(--color-text)" },
  { level: 3, label: "Learning", fill: "var(--reader-learning)", ink: "var(--color-text)" },
  { level: 4, label: "Almost", fill: "var(--reader-almost)", ink: "var(--color-text)" },
  {
    level: 5,
    label: "Known",
    fill: "color-mix(in srgb, var(--reader-known) 16%, transparent)",
    ink: "var(--color-text)",
  },
];

/**
 * Level 4 is known and carries no highlight, like plain prose — the property
 * that makes a fluent page look clean.
 *
 * Level 0 is a word we can analyse but have no headword for: out of the taught
 * pool, or ambiguous enough that the three-state rule refused to pick an owner.
 * It gets a dotted underline rather than a fill. Leaving it unstyled was worse
 * than it sounds — it rendered EXACTLY like level 4, so `nuorilla`, `käyvät`
 * and `voit` were indistinguishable from words the learner had mastered, which
 * is backwards for precisely the words that need the most help.
 *
 * A fill would be wrong too: these cannot be marked known, so a colour that
 * invites marking sets up an action that does not exist. The underline says
 * "we know what this is, we have nothing to teach you about it yet".
 */
const LEVEL_STYLE: Record<KnownLevel, string> = {
  0: "underline decoration-dotted decoration-[var(--color-text-faint)] underline-offset-4",
  1: "bg-[var(--reader-new)] rounded-[5px] px-[3px] py-px",
  2: "bg-[var(--reader-seen)] rounded-[5px] px-[3px] py-px",
  3: "bg-[var(--reader-learning)] rounded-[5px] px-[3px] py-px",
  4: "bg-[var(--reader-almost)] rounded-[5px] px-[3px] py-px",
  5: "",
};

/**
 * The look of the passage and its word panel. Today's classes are kept here
 * verbatim, so the flag-off page renders exactly as before; the next build
 * (the `lakeland` prop) takes the Lakeland reader's classes instead
 * (LakelandReader.module.css): the panel as a --lk-sheet sheet, a looked-up
 * word tinted --lk-lake-fill, the blue focus ring. Only
 * classes differ; the markup, its order and its behaviour are shared.
 */
const TODAY_LOOK = {
  instruction: "mb-2 max-w-2xl text-sm text-(--color-text-mid)",
  toggle: "mb-3 inline-flex min-h-[44px] items-center rounded-[11px] border-2 border-(--color-border-hairline) px-3.5 text-[12px] font-black text-(--color-text-mid) aria-pressed:border-(--color-accent) aria-pressed:bg-[color-mix(in_srgb,var(--color-accent)_14%,transparent)] aria-pressed:text-(--color-text)",
  /** The open word: a solid accent ring. */
  selected: "outline-2 outline-(--color-accent) outline-offset-1",
  /*
    Focus is dashed, ink-coloured and further out; the open word is a solid
    accent ring. Two different marks, so "where I am" is never confused with
    "what is open", in either theme and with highlights off.

    Forced over the app-wide `[role="button"]:focus-visible` accent ring in
    globals.css, which is unlayered and would otherwise win the cascade over
    any utility and make focus indistinguishable from the open word. That
    global default is right for ordinary controls; a passage of words is the
    one place where it collides with a second accent ring of its own.
  */
  focus: "focus-visible:outline-2! focus-visible:outline-dashed! focus-visible:outline-offset-2! focus-visible:outline-(--color-text)!",
  panel: WORD_PANEL_CLASS + " focus-visible:outline-2 focus-visible:outline-(--color-accent)",
  panelEnter: "",
  handle: "mx-auto mb-3 h-1 w-9 rounded-full bg-[color-mix(in_srgb,var(--color-text)_16%,transparent)] sm:hidden",
  head: "flex items-start justify-between gap-3",
  eyebrow: "pt-1 text-[9.5px] font-black tracking-[.12em] text-(--color-text-faint)",
  headActions: "-mt-1 flex shrink-0 items-start gap-1",
  flag: undefined as string | undefined,
  close: "min-h-[44px] min-w-[44px] shrink-0 px-1 text-sm font-black text-(--color-text-dim) hover:text-(--color-text)",
  word: "text-xl font-semibold",
  headword: "mt-0.5 text-[12px] font-extrabold text-(--color-text-dim)",
  meaningBlock: "mt-2.5",
  meaning: "text-(--color-text)",
  changeMeaning: "mt-2 min-h-[44px] min-w-[44px] text-sm underline",
  parts: "flex flex-wrap items-center gap-1.5 text-sm",
  part: "flex items-center gap-1.5",
  partPlus: "text-(--color-text-dim)",
  partSettled: "rounded bg-(--color-surface-raised) px-1.5 py-0.5",
  partLemma: "font-medium",
  partGloss: "ml-1 text-(--color-text-dim)",
  partChoices: "flex flex-wrap items-center gap-1",
  partChoice: "min-h-[44px] min-w-[44px] rounded border border-dashed border-neutral-400 px-1.5 py-0.5 dark:border-neutral-500",
  number: "mr-1 inline-flex h-5 min-w-5 items-center justify-center rounded bg-black/10 px-1 text-[10px] font-black tabular-nums",
  choiceGloss: "ml-1 text-(--color-text-dim)",
  disputed: "mt-1.5 text-xs text-(--color-text-dim)",
  ask: "text-sm text-(--color-text-dim)",
  candidates: "mt-1.5 flex flex-wrap gap-2",
  candidate: "min-h-[44px] min-w-[44px] rounded border border-(--color-border-hairline) px-2 py-1 text-left text-sm dark:border-neutral-600",
  candidateGloss: "ml-1.5 text-(--color-text-dim)",
  none: "text-sm italic text-(--color-text-dim)",
  lookupNote: "mt-2 text-[11px] font-bold text-(--color-text-faint)",
  knowledge: "mt-3.5 border-t border-(--color-border-hairline) pt-3",
  knowledgeTitle: "text-[11.5px] font-black",
  ladder: "mt-1.5 grid grid-cols-[repeat(auto-fit,minmax(min(100%,6em),1fr))] gap-1.5 text-[11px] sm:text-[10px]",
  rung: "inline-flex min-h-[44px] min-w-[44px] flex-wrap items-center justify-center gap-0.5 whitespace-nowrap rounded-[11px] border-2 py-2.5 text-center text-[11px] font-black sm:py-[7px] sm:text-[10px]",
  rungCheck: "h-2.5 w-2.5 shrink-0",
  rungNumber: "inline-flex h-5 min-w-5 items-center justify-center rounded bg-black/10 px-1 text-[10px] font-black tabular-nums",
  ladderNote: "mt-2 text-[11px] font-bold text-(--color-text-faint)",
  partsNote: "mt-1 text-[11px] font-bold text-(--color-text-faint)",
  partCard: "mt-2.5 rounded-xl border border-(--color-border-hairline) p-3",
  partCardText: "text-sm",
  markPart: "mt-2 min-h-[44px] min-w-[44px] rounded-lg border-2 border-(--color-border-hairline) px-3 py-2 text-sm font-black",
  markPartNote: "mt-1.5 text-[11px] font-bold text-(--color-text-faint)",
  partUntaught: "mt-2 text-sm",
  pendingNote: "mt-2 text-[11px] font-bold text-(--color-text-faint)",
  noHeadword: "text-[11.5px] font-extrabold text-(--color-text-dim)",
  form: "mt-3 border-t border-(--color-border-hairline) pt-1",
  formSummary: "inline-flex min-h-[44px] cursor-pointer items-center text-[11.5px] font-black text-(--color-text-dim)",
  morphology: "text-sm text-(--color-text-dim)",
  occurrence: "mt-2 min-h-[44px] w-full rounded-xl border-2 border-(--color-border-hairline) py-3 text-[12.5px] font-black text-(--color-text-dim) sm:py-2.5 sm:text-[11.5px]",
  occurrenceNote: "mt-1.5 text-[11px] font-bold text-(--color-text-faint)",
  occurrenceMissing: "mt-2 text-[11px] font-bold text-(--color-text-faint)",
};

export type ReaderLook = typeof TODAY_LOOK;

const LAKELAND_LOOK: ReaderLook = {
  instruction: lk.instruction,
  toggle: `${lk.secondary} ${lk.readerToggle}`,
  /** The looked-up word: the lake-fill tint and a lake underline. */
  selected: lk.lookedUp,
  /* The blue ring, forced over the app-wide ring as today's is; the open word
     is a tint, not a ring, so focus and "open" stay two different marks. */
  focus: "focus-visible:outline-2! focus-visible:outline-solid! focus-visible:outline-offset-2! focus-visible:outline-(--lk-focus)!",
  panel: `${lk.sheet} ${lk.wordSheet}`,
  panelEnter: lk.sheetEnter,
  handle: lk.handle,
  head: lk.sheetHead,
  eyebrow: `${lk.eyebrow} ${lk.caps}`,
  headActions: lk.sheetHeadActions,
  flag: lk.flag,
  close: lk.closeText,
  word: lk.word,
  headword: lk.headword,
  meaningBlock: lk.meaningBlock,
  meaning: lk.meaning,
  changeMeaning: lk.quietLink,
  parts: lk.parts,
  part: lk.part,
  partPlus: lk.partPlus,
  partSettled: lk.partSettled,
  partLemma: lk.partLemma,
  partGloss: lk.partGloss,
  partChoices: lk.choices,
  partChoice: `${lk.choice} ${lk.choicePart}`,
  number: lk.number,
  choiceGloss: lk.choiceGloss,
  disputed: lk.note,
  ask: lk.ask,
  candidates: lk.choices,
  candidate: lk.choice,
  candidateGloss: lk.choiceGloss,
  none: lk.meaningNone,
  lookupNote: lk.note,
  knowledge: lk.knowledge,
  knowledgeTitle: lk.knowledgeTitle,
  ladder: lk.ladder,
  rung: lk.rung,
  rungCheck: lk.rungCheck,
  rungNumber: lk.number,
  ladderNote: lk.note,
  partsNote: lk.note,
  partCard: lk.partCard,
  partCardText: "",
  markPart: lk.secondary,
  markPartNote: lk.note,
  partUntaught: lk.note,
  pendingNote: lk.note,
  noHeadword: lk.note,
  form: `${lk.disclosure} ${lk.formDisclosure}`,
  formSummary: "",
  morphology: lk.morphology,
  occurrence: `${lk.secondary} ${lk.occurrence}`,
  occurrenceNote: lk.note,
  occurrenceMissing: lk.note,
};

export interface SectionReaderProps {
  section: SectionPayload;
  /** Typeface, size and spacing from the reader's own settings. */
  proseStyle?: React.CSSProperties;
  /**
   * When false the knowledge ladder is hidden and the page reads as plain
   * prose. Words stay clickable -- this hides the marks, it does not disable
   * the reader, which is the difference between "clean page" and "read-only".
   */
  showHighlights?: boolean;
  /** Level per realization the learner has marked. */
  lemmaLevels: Map<number, KnownLevel>;
  /** Token indices marked individually, overriding their realization level. */
  instanceLevels?: Map<number, KnownLevel>;
  onMarkLemma?: (realizationId: number, level: KnownLevel) => void;
  onMarkInstance?: (tokenIndex: number, level: KnownLevel) => void;
  /** The next build's look (LAKELAND_LOOK); the markup and behaviour are the same. */
  lakeland?: boolean;
  /** Spoken (false) or standard (true) wording, when the parent holds the switch. */
  standard?: boolean;
  onStandardChange?: (next: boolean) => void;
  /** The title the page already prints above the text; a leading heading block with exactly this text is not repeated. */
  pageTitle?: string;
}

/** Occurrence choices belong to this section/language, never to global knowledge. */
export function SectionReader(props: SectionReaderProps) {
  /*
    Survives the keyed remount below, which is the only way the new content can
    know that the outgoing content was holding the user's focus.
  */
  const handoff = useRef(false);
  return (
    <SectionReaderContent
      key={props.section.lang + ":" + props.section.id}
      handoff={handoff}
      {...props}
    />
  );
}

function SectionReaderContent({
  section,
  proseStyle,
  showHighlights = true,
  lemmaLevels,
  instanceLevels,
  onMarkLemma,
  onMarkInstance,
  lakeland = false,
  standard,
  onStandardChange,
  pageTitle,
  handoff,
}: SectionReaderProps & { handoff: React.RefObject<boolean> }) {
  const look = lakeland ? LAKELAND_LOOK : TODAY_LOOK;
  /*
    Spoken or standard wording. A parent that passes `standard` owns the switch;
    otherwise it lives here and starts on the spoken wording.
  */
  const [standardInternal, setStandardInternal] = useState(false);
  const standardOn = standard ?? standardInternal;
  const [selected, setSelected] = useState<number | null>(null);
  const [interpretations, setInterpretations] = useState<Record<number, WordInterpretation>>({});
  /**
   * The word that owns the passage's single Tab stop. Null means "nobody has
   * chosen yet", which resolves to the first word rather than being stored, so
   * a section whose first word changes cannot strand the entry point.
   */
  const [roving, setRoving] = useState<number | null>(null);
  /** Bumped by keyboard activation only, so a pointer click never grabs focus. */
  const [panelFocusTick, setPanelFocusTick] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const proseRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const focusInsideRef = useRef(false);
  const instructionId = useId();

  const grouped = useMemo(() => tokensByBlock(section), [section]);
  const total = useMemo(() => tokenCount(section), [section]);
  /*
    Only the blocks on screen take part in keyboard order. A standard block
    shared by two spoken blocks is shown twice, but its words are one stop
    each: a repeated block would hand arrows the same word twice in a row.
  */
  const shown = useMemo(
    () => withoutRepeatedTitle(section, displayBlocks(section, standardOn), pageTitle),
    [section, standardOn, pageTitle]
  );
  const onScreen = useMemo(() => Array.from(new Set(shown)), [shown]);
  const order = useMemo(
    () => lexicalOrder(section, onScreen.map((b) => grouped[b] ?? [])),
    [section, grouped, onScreen]
  );
  const highlighted = useMemo(() => highlightedTokens(section, selected), [section, selected]);
  const positions = useMemo(() => lexicalPositions(order), [order]);
  const entry = entryToken(order, positions, roving);
  /** Read by the mount-time focus rescue, which must not re-run per keystroke. */
  const entryRef = useRef(entry);
  entryRef.current = entry;

  /**
   * Level per token as a flat typed array. Marking a word rebuilds this and
   * nothing else, which keeps the common interaction off the render path.
   */
  const levels = useMemo(() => {
    const result = new Uint8Array(total);
    for (let index = 0; index < total; index += 1) {
      const token = readToken(section, index);
      const instance = instanceLevels?.get(index);
      if (instance !== undefined) { result[index] = instance; continue; }
      const realizationId = token.realizationId ?? interpretations[index]?.realizationId;
      if (realizationId == null) {
        result[index] = 0;
        continue;
      }
      result[index] = lemmaLevels.get(realizationId) ?? 1;
    }
    return result;
  }, [section, lemmaLevels, instanceLevels, total, interpretations]);

  const onClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    const target = (event.target as HTMLElement).closest("[data-token]");
    if (!target) return;
    const index = Number((target as HTMLElement).dataset.token);
    setRoving(index);
    setSelected((current) => (current === index ? null : index));
  }, []);

  /**
   * Flip spoken and standard wording. The open word may sit in a block that is
   * about to leave the page, so the panel closes and the roving stop resets.
   */
  const toggleStandard = useCallback(() => {
    const next = !standardOn;
    if (onStandardChange) onStandardChange(next);
    else setStandardInternal(next);
    setSelected(null);
    setRoving(null);
  }, [standardOn, onStandardChange]);

  /**
   * Move real focus to a word. The node is already in the document, so this is
   * a single targeted lookup rather than a walk of the passage, and the scroll
   * is `nearest`: a no-op when the word is already visible, and never animated.
   */
  const focusToken = useCallback((index: number) => {
    const node = proseRef.current?.querySelector<HTMLElement>(`[data-token=${JSON.stringify(String(index))}]`);
    if (!node) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  const onProseKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>("[data-token]");
      if (!target) return;
      const command = readerKeyCommand(event);
      if (!command) return;
      const index = Number(target.dataset.token);
      if (command === "activate") {
        // Handled Space must not also scroll the page. Held keys repeat, and a
        // repeat is not a second decision to open anything.
        event.preventDefault();
        if (event.repeat) return;
        setRoving(index);
        setSelected(index);
        setPanelFocusTick((tick) => tick + 1);
        return;
      }
      event.preventDefault();
      const next = moveTarget(order, positions, index, command);
      if (next === null || next === index) return;
      setRoving(next);
      focusToken(next);
    },
    [order, positions, focusToken]
  );

  /** Focus follows the word itself, whether a Tab, a click or an arrow put it there. */
  const onProseFocus = useCallback((event: React.FocusEvent<HTMLElement>) => {
    const target = (event.target as HTMLElement).closest?.<HTMLElement>("[data-token]");
    if (target) setRoving(Number(target.dataset.token));
  }, []);

  /**
   * Close and hand focus back to the word that opened the panel.
   *
   * Only when the reader still holds focus. Someone who walked off to the
   * navigation and closed the panel from there is not asking to be dragged back
   * into the middle of a paragraph.
   */
  const closeDetails = useCallback(
    (invoker: number | null) => {
      const inside = Boolean(containerRef.current?.contains(document.activeElement));
      setSelected(null);
      if (invoker === null || !inside) return;
      setRoving(invoker);
      focusToken(invoker);
    },
    [focusToken]
  );

  /**
   * Close without touching focus, for a departure the user already made.
   *
   * Deliberately not `closeDetails`: nothing here should move focus. The
   * keyboard has just carried the learner somewhere, and the panel's job at
   * that moment is to stop covering it.
   */
  const dismissDetails = useCallback(() => setSelected(null), []);

  /*
    Escape belongs to this reader's own focus, not to the window. A window
    listener would close a panel the user is not looking at, and with focus
    return attached it would yank focus out of an unrelated control.
  */
  const onContainerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Escape" || selected === null) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      // Escape in the portaled report sheet closes the sheet, not the panel.
      if (!containerRef.current?.contains(event.target as Node)) return;
      closeDetails(selected);
    },
    [selected, closeDetails]
  );

  // Keyboard activation, and only keyboard activation, moves focus to the panel.
  useEffect(() => {
    if (panelFocusTick === 0) return;
    panelRef.current?.focus({ preventScroll: true });
  }, [panelFocusTick]);

  /*
    A section or language change remounts this content, which detaches whatever
    the learner was focused on. When that focus was ours, and only then, it
    lands on the new passage's entry word — or on the passage itself when the
    new passage has no words — rather than on the document body. When the change
    came from a control elsewhere, that control keeps its focus: recovering a
    lost focus is not the same as taking someone else's.
  */
  useEffect(() => {
    if (handoff.current) {
      handoff.current = false;
      const active = document.activeElement;
      if (!active || active === document.body || !document.contains(active)) {
        if (entryRef.current !== null) focusToken(entryRef.current);
        else proseRef.current?.focus({ preventScroll: true });
      }
    }
    return () => {
      handoff.current =
        focusInsideRef.current || Boolean(containerRef.current?.contains(document.activeElement));
    };
  }, [handoff, focusToken]);

  const token = selected === null ? null : readToken(section, selected);

  /*
    The Lakeland sheet rises only when it opens: a word chosen while it is
    already open replaces its contents in place (the panel is keyed by word,
    so without this every word would slide it up again).
  */
  const panelWasOpen = useRef(false);
  const panelEntering = lakeland && token !== null && !panelWasOpen.current;
  useEffect(() => {
    panelWasOpen.current = selected !== null;
  }, [selected]);

  return (
    <div
      ref={containerRef}
      className="relative"
      onKeyDown={onContainerKeyDown}
      onFocusCapture={() => { focusInsideRef.current = true; }}
      onBlurCapture={(event) => {
        focusInsideRef.current = Boolean(containerRef.current?.contains(event.relatedTarget as Node | null));
      }}
    >
      <p id={instructionId} className={look.instruction}>
        {READER_KEYBOARD_INSTRUCTION}
      </p>
      {hasAlt(section) ? (
        <button
          type="button"
          data-reader-toggle="standard"
          aria-pressed={standardOn}
          className={look.toggle}
          onClick={toggleStandard}
        >
          Standard wording
        </button>
      ) : null}
      <div
        ref={proseRef}
        onClick={onClick}
        onKeyDown={onProseKeyDown}
        onFocus={onProseFocus}
        // Programmatic target only: it is never in the Tab order, and exists so
        // replaced content has somewhere sensible to put an orphaned focus.
        tabIndex={-1}
        style={proseStyle}
        className="reader-prose max-w-2xl text-(--color-text) focus:outline-none"
      >
        {shown.map((blockIndex, position) => (
          <SectionBlockView
            key={position}
            text={section.blocks[blockIndex].t}
            kind={section.blocks[blockIndex].k}
            section={section}
            tokenIndices={grouped[blockIndex] ?? []}
            marked={marksIn(section, highlighted, blockIndex)}
            levels={levels}
            showHighlights={showHighlights}
            // Scoped to this block so an arrow press re-renders the block being
            // left and the block being entered, not the whole chapter.
            selected={selected !== null && blockOf(section, selected) === blockIndex ? selected : null}
            entry={entry !== null && blockOf(section, entry) === blockIndex ? entry : null}
            instructionId={instructionId}
            look={look}
          />
        ))}
      </div>
      {token ? (
        <WordPanel
          key={token.index}
          look={look}
          lakeland={lakeland}
          entering={panelEntering}
          panelRef={panelRef}
          section={section}
          token={token}
          interpretation={interpretations[token.index] ?? {}}
          onInterpretationChange={(choice) => setInterpretations(current => ({...current, [token.index]: choice}))}
          level={levels[token.index] as KnownLevel}
          onClose={() => closeDetails(token.index)}
          onKeyboardExit={dismissDetails}
          onMarkLemma={onMarkLemma}
          onMarkInstance={onMarkInstance}
        />
      ) : null}
    </div>
  );
}

/** Which block a token lives in, straight out of its column. */
function blockOf(section: SectionPayload, index: number): number {
  return section.tokens[index * section.stride + TOKEN_COLUMNS.block];
}

/**
 * The tokens a selection lights up: the whole unit when the selected token is
 * part of one, the token alone otherwise, and nothing without a selection.
 */
export function highlightedTokens(section: SectionPayload, selected: number | null): number[] {
  if (selected === null) return [];
  const unit = mweOf(section, selected);
  return unit ? unit.tokens : [selected];
}

/** Shared empty list, so a block with no marks keeps its reference and stays memoised. */
const NO_MARKS: number[] = [];

/** The marked tokens that lie in one block. */
function marksIn(section: SectionPayload, marked: number[], blockIndex: number): number[] {
  const inBlock = marked.filter((index) => blockOf(section, index) === blockIndex);
  return inBlock.length > 0 ? inBlock : NO_MARKS;
}

const SectionBlockView = memo(function SectionBlockView({
  text,
  kind,
  section,
  tokenIndices,
  levels,
  showHighlights,
  marked,
  selected,
  entry,
  instructionId,
  look,
}: {
  text: string;
  kind: string;
  section: SectionPayload;
  tokenIndices: number[];
  levels: Uint8Array;
  showHighlights: boolean;
  /** Tokens to highlight in this block: the open unit, or the open word alone. */
  marked: number[];
  /** The open occurrence, when it belongs to this block. */
  selected: number | null;
  /** The passage's single Tab stop, when it belongs to this block. */
  entry: number | null;
  instructionId: string;
  look: ReaderLook;
}) {
  // Walk the block once, emitting the gaps between tokens as plain strings.
  // Wrapping only real tokens keeps the element count near the word count
  // rather than doubling it with spans around punctuation and whitespace.
  const children: React.ReactNode[] = [];
  let cursor = 0;
  for (const index of tokenIndices) {
    const token = readToken(section, index);
    if (token.start > cursor) children.push(text.slice(cursor, token.start));
    const surface = text.slice(token.start, token.start + token.length);
    const level = levels[index] as KnownLevel;
    // Punctuation and unanalysable chrome are not vocabulary, so they stay
    // plain text with no affordance. Everything lexical is clickable, including
    // words with no headword: the panel can still show the lemma and the
    // morphology, which is the whole reason they were resolved.
    if (!token.lexical) {
      children.push(surface);
      cursor = token.start + token.length;
      continue;
    }
    const classes = [
      // Highlights off still leaves the word selectable and clickable; only
      // the colour goes.
      showHighlights ? LEVEL_STYLE[level] : "",
      "cursor-pointer rounded-sm",
      // The open word or its unit, and the focused one: two different marks (TODAY_LOOK).
      marked.includes(index) ? look.selected : "",
      look.focus,
    ]
      .filter(Boolean)
      .join(" ");
    children.push(
      <span
        key={index}
        data-token={index}
        // A span, not a <button>: buttons come with their own box, font and
        // baseline, and a page of them stops being prose. The visible word is
        // the accessible name, and the popup semantics say what activation does.
        role="button"
        aria-haspopup="dialog"
        aria-expanded={selected === index}
        // One stop for the passage. Every other word is reachable by arrow, and
        // a positive tabindex would rewrite the page's order to say so.
        tabIndex={entry === index ? 0 : -1}
        aria-describedby={entry === index ? instructionId : undefined}
        className={classes}
      >
        {surface}
      </span>
    );
    cursor = token.start + token.length;
  }
  if (cursor < text.length) children.push(text.slice(cursor));

  if (kind === "heading") {
    return <h2 className="mt-7 mb-2.5 text-[1.35rem] font-bold">{children}</h2>;
  }
  return <p className="mb-[1.15em]">{children}</p>;
});

/** The unit a panel's word belongs to, shown above the word itself. */
export function MultiwordEntry({
  section,
  tokenIndex,
  look,
}: {
  section: SectionPayload;
  tokenIndex: number;
  look: ReaderLook;
}) {
  const unit = mweOf(section, tokenIndex);
  if (!unit) return null;
  return (
    <div data-multiword="true">
      <p className={look.headword} lang={section.lang}>{unit.lemma}</p>
      <p className={look.meaning}>{unit.meaning_en}</p>
    </div>
  );
}

/** A short gloss for a compound part, or null when the payload has none. */
function glossFor(section: SectionPayload, realizationId: number | null) {
  if (!realizationId) return null;
  const realization = section.realizations[String(realizationId)];
  const gloss = realization?.en?.[0];
  return gloss ? gloss : null;
}

function WordPanel({
  section,
  token,
  interpretation,
  onInterpretationChange,
  level,
  onClose,
  onKeyboardExit,
  onMarkLemma,
  onMarkInstance,
  panelRef,
  look,
  lakeland,
  entering,
}: {
  section: SectionPayload;
  token: SectionToken;
  interpretation: WordInterpretation;
  onInterpretationChange: (choice: WordInterpretation) => void;
  level: KnownLevel;
  onClose: () => void;
  /** Tab or Shift+Tab has carried focus out of the panel; close, move nothing. */
  onKeyboardExit: () => void;
  onMarkLemma?: (realizationId: number, level: KnownLevel) => void;
  onMarkInstance?: (tokenIndex: number, level: KnownLevel) => void;
  panelRef: React.RefObject<HTMLElement | null>;
  look: ReaderLook;
  lakeland: boolean;
  /** The panel is opening (not replacing another word's): the sheet rises. */
  entering: boolean;
}) {
  /*
    Choosing a meaning deletes the button that was chosen. Without this, focus
    falls to the document body and a keyboard user is silently dumped at the top
    of the page, so the panel takes its own focus back — but only if it had it,
    and only if the choice actually destroyed the control.
  */
  const recoverRef = useRef(false);
  const noteChoice = () => {
    recoverRef.current = Boolean(panelRef.current?.contains(document.activeElement));
  };
  useEffect(() => {
    if (!recoverRef.current) return;
    recoverRef.current = false;
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
  });

  /*
    Tabbing out of the panel is a departure, not a request to be sent back --
    but on a phone the panel is a sheet fixed over the lower half of the
    screen, so leaving it open lands the learner on a word it is sitting on
    top of. Focus was moved correctly and could not be seen, which is the same
    failure as not moving it at all. So the sheet closes as focus crosses its
    own edge: the Tab order is the browser's, nothing is dragged back, and
    what the user just moved to is what they can see.

    Keyboard only, and only on the press that actually leaves. A pointer click
    elsewhere still leaves the panel open -- that is what a nonmodal panel is
    for -- and a Tab that lands on the panel's own next button clears the flag
    without closing anything. Escape and Close keep their exact-occurrence
    return; this path is for the departure they do not cover.
  */
  const leavingRef = useRef(false);
  // The report sheet is portaled out of the panel, but React still bubbles its
  // events here. A Tab inside the sheet is not a departure from the panel.
  const fromPanel = (event: React.SyntheticEvent) =>
    Boolean(panelRef.current?.contains(event.target as Node));
  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!fromPanel(event)) return;
    leavingRef.current =
      event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey;
  };
  const onPanelBlur = (event: React.FocusEvent<HTMLElement>) => {
    if (!fromPanel(event)) return;
    if (!leavingRef.current) return;
    leavingRef.current = false;
    const next = event.relatedTarget as Node | null;
    if (next && panelRef.current?.contains(next)) return;
    onKeyboardExit();
  };

  /*
    Meaning first, explicit headword knowledge next, form and occurrence detail
    behind the disclosure. The order is computed rather than laid out here: see
    `wordPanelModel`, where the separations this panel exists to keep are
    decisions about data instead of an arrangement of markup.
  */
  const model = wordPanelModel(section, token, interpretation);
  const { surface, headword, meaning, knowledge } = model;
  const language = languageName(section.lang);
  const reportDocumentId = documentIdOf(section.id);
  /*
    What the learner just decided, in one line. The panel's own focus carries
    the new gloss when a control disappeared, but a compound part choice leaves
    focus exactly where it was, so nothing would otherwise be announced. Scoped
    to interpretation changes: arrow movement has no live region of its own.
  */
  const chosenSummary = [
    interpretation.realizationId !== undefined && meaning.kind === "gloss"
      ? "Selected meaning: " +
        meaning.headword +
        (meaning.glosses.length ? " — " + meaning.glosses.join("; ") : "")
      : null,
    ...Object.values(interpretation.parts ?? {}).map(
      (part) => "Selected part: " + part.lemma + (glossFor(section, part.realizationId) ? " — " + glossFor(section, part.realizationId) : "")
    ),
  ]
    .filter(Boolean)
    .join(". ");

  return (
    <aside
      ref={panelRef}
      role="dialog"
      aria-label={"Word details: " + surface}
      // Focusable on purpose and never in the Tab order: keyboard activation
      // hands focus here, and Tab from here walks the panel's own buttons.
      // Deliberately not aria-modal -- the page behind stays live and reachable.
      tabIndex={-1}
      onKeyDown={onPanelKeyDown}
      onBlur={onPanelBlur}
      className={entering ? `${look.panel} ${look.panelEnter}` : look.panel}
    >
      <p role="status" aria-live="polite" className="sr-only">
        {chosenSummary}
      </p>
      {/* Grab handle: the affordance that says "this sheet moves", and the
          thing that makes a bottom sheet read as a sheet rather than as a bar
          welded to the bottom of the screen. Phone only -- a floating card
          needs no such hint. */}
      <div
        aria-hidden
        className={look.handle}
      />
      {/* Close first in the reading order and pinned to the top of a sheet that
          scrolls: enlarged text can make this panel taller than the phone, and
          the way out must not be the thing that falls off the bottom. */}
      <div className={look.head}>
        <p className={look.eyebrow}>
          WORD LOOKUP
        </p>
        <div className={look.headActions}>
          {/* Report a problem (beta kit item 8). A section carries no nid, so
              the report names this occurrence: section and token. */}
          <ReportFlagButton
            className={look.flag}
            label="Report a problem with this word"
            target={{
              screen: "reader",
              concept: `reader:${section.id}:${token.index}`,
              card: {
                target: meaning.kind === "gloss" ? meaning.headword : headword ?? surface,
                syns: [],
                ...(meaning.kind === "gloss" && meaning.glosses.length ? { en: meaning.glosses.join("; ") } : {}),
              },
              ids: { section_id: section.id, ...(reportDocumentId ? { document_id: reportDocumentId } : {}) },
              subject: (
                <span className="font-bold text-(--color-text)">
                  <span lang={section.lang}>{surface}</span>
                  {meaning.kind === "gloss" && meaning.glosses.length ? ` · ${meaning.glosses.join("; ")}` : ""}
                </span>
              ),
            }}
          />
          <button
            onClick={onClose}
            className={look.close}
            aria-label="Close"
          >
            Close
          </button>
        </div>
      </div>
      <MultiwordEntry section={section} tokenIndex={token.index} look={look} />
      <p className={look.word} lang={section.lang}>
        {surface}
      </p>
      {headword && headword !== surface.toLowerCase() ? (
        <p className={look.headword}>
          Headword · <span lang={section.lang}>{headword}</span>
        </p>
      ) : null}

      {/* 1. WHAT IT MEANS. The reader tapped a word they did not know; the
          answer to that comes before any request to rate it. */}
      <div className={look.meaningBlock}>
      {meaning.kind === "gloss" ? (
        <div>
          <p className={look.meaning}>
            {meaning.glosses.length
              ? meaning.glosses.join("; ")
              : "No English meaning is supplied for this headword."}
          </p>
          {meaning.chosen ? (
            <button className={look.changeMeaning} onClick={() => { noteChoice(); onInterpretationChange({}); }}>Change meaning</button>
          ) : null}
        </div>
      ) : meaning.kind === "compound" ? (
        /*
          A compound is not a question. `vanhempainillat` is vanhempi AND ilta
          -- "parents' evenings" -- so the old panel asked which of the two it
          was, and neither answer was right. Showing the word's construction is
          both correct and the more useful thing for a learner: seeing
          `iltapäivätoimintaan` as ilta + päivä + toimia teaches three words
          instead of posing an unanswerable one.

          Where the analyses disagree about ONE part, that part alone is asked
          about, because the rest of the word is settled.
        */
        <div>
          <div className={look.parts}>
            {meaning.parts.map((part, index) => (
              <span key={index} className={look.part}>
                {index > 0 ? <span className={look.partPlus}>+</span> : null}
                {part.settled ? (
                  <span className={look.partSettled}>
                    <span className={look.partLemma}>{part.options[0].lemma}</span>
                    {glossFor(section, part.options[0].realizationId) ? (
                      <span className={look.partGloss}>
                        {glossFor(section, part.options[0].realizationId)}
                      </span>
                    ) : null}
                  </span>
                ) : (
                  <span
                    data-numbered-choices="true"
                    role="group"
                    aria-label="Choose a compound meaning"
                    className={look.partChoices}
                  >
                    {part.options.map((option, optionIndex) => (
                      <button
                        key={option.lemma}
                        data-choice-number={optionIndex + 1}
                        aria-keyshortcuts={optionIndex < 9 ? String(optionIndex + 1) : undefined}
                        aria-pressed={interpretation.parts?.[index]?.lemma === option.lemma}
                        onClick={() => { noteChoice(); onInterpretationChange({
                          ...interpretation,
                          parts: {...interpretation.parts, [index]: option},
                        }); }}
                        className={look.partChoice}
                      >
                        <span aria-hidden="true" className={look.number}>
                          {optionIndex + 1}
                        </span>
                        <span className={look.partLemma}>{option.lemma}</span>
                        {glossFor(section, option.realizationId) ? (
                          <span className={look.partGloss}>
                            {glossFor(section, option.realizationId)}
                          </span>
                        ) : null}
                      </button>
                    ))}
                    {part.options.length > 9 ? (
                      <span
                        data-numbered-instruction="static"
                        role="status"
                        aria-live="polite"
                        className="keyboard-numbered-instruction basis-full"
                      >
                        Type a choice number, then press Enter.
                      </span>
                    ) : null}
                  </span>
                )}
              </span>
            ))}
          </div>
          {meaning.disputed ? (
            <p className={look.disputed}>
              One part of this word has two readings — pick the one that fits.
            </p>
          ) : null}
        </div>
      ) : meaning.kind === "candidates" ? (
        /*
          Ambiguity is a question for the reader, not a failure. Saying "not in
          the course vocabulary" here was plainly false — `kodin` is the
          genitive of `koti` — and it also threw away the one disambiguation a
          person makes effortlessly from context and a machine cannot make from
          a lone surface.
        */
        <div>
          <p className={look.ask}>Which word is this?</p>
          <div
            data-numbered-choices="true"
            role="group"
            aria-label="Choose a meaning"
            className={look.candidates}
          >
            {meaning.options.map((option, optionIndex) => (
              <button
                key={option.id}
                data-choice-number={optionIndex + 1}
                aria-keyshortcuts={optionIndex < 9 ? String(optionIndex + 1) : undefined}
                onClick={() => { noteChoice(); onInterpretationChange({realizationId: option.id}); }}
                className={look.candidate}
              >
                <span aria-hidden="true" className={look.number}>
                  {optionIndex + 1}
                </span>
                <span className={look.partLemma}>{option.headword}</span>
                {option.glosses.length ? (
                  <span className={look.candidateGloss}>
                    {option.glosses.slice(0, 2).join("; ")}
                  </span>
                ) : null}
              </button>
            ))}
            {meaning.options.length > 9 ? (
              <span
                data-numbered-instruction="static"
                role="status"
                aria-live="polite"
                className="keyboard-numbered-instruction basis-full"
              >
                Type a choice number, then press Enter.
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <p className={look.none}>
          {meaning.reason === "untaught"
            ? "Not in the course vocabulary yet."
            : "No analysis for this word."}
        </p>
      )}
        {/* Said once, under the meaning it is about. Opening a word, choosing
            a reading and settling a compound part all leave the schedule
            exactly as they found it. */}
        <p className={look.lookupNote}>
          Looking up a meaning does not record knowledge.
        </p>
      </div>

      {/*
        2. WHAT THE READER SAYS THEY KNOW. Explicit, named after the headword it
        applies to, and never implied by having looked the word up.
      */}
      <section
        aria-label="Word knowledge"
        className={look.knowledge}
      >
        {knowledge.kind === "headword" ? (
          <>
            <div className={look.knowledgeTitle}>
              Your knowledge of “{knowledge.headword}”
            </div>
            <div
              data-numbered-choices="true"
              role="group"
              aria-label="Knowledge level"
              className={look.ladder}
            >
              {LADDER.map((rung, rungIndex) => (
                <button
                  key={rung.level}
                  data-choice-number={rungIndex + 1}
                  aria-keyshortcuts={rungIndex < 9 ? String(rungIndex + 1) : undefined}
                  onClick={() => onMarkLemma?.(knowledge.realizationId, rung.level)}
                  aria-pressed={level === rung.level}
                  // Each rung wears the colour it applies to the word, so the
                  // ladder is legible without reading it. (The Lakeland rung
                  // takes its ink and chosen edge from its classes.)
                  style={lakeland ? { background: rung.fill } : {
                    background: rung.fill,
                    color: rung.ink,
                    borderColor: level === rung.level ? rung.ink : "transparent",
                  }}
                  className={look.rung}
                >
                  {level === rung.level ? (
                    <svg aria-hidden="true" viewBox="0 0 16 16" className={look.rungCheck} fill="none" stroke="currentColor" strokeWidth="2.5">
                      <path d="m3 8 3 3 7-7" />
                    </svg>
                  ) : null}
                  <span aria-hidden="true" className={look.rungNumber}>
                    {rungIndex + 1}
                  </span>
                  {lakeland ? <span className={lk.rungName}>{rung.label}</span> : rung.label}
                </button>
              ))}
            </div>
            {/* The language is named because it is part of the identity: a
                Finnish document can be open while the course is set to
                Swedish, and this mark belongs to the document's language. */}
            <p className={look.ladderNote}>
              Applies to this {language} headword wherever it occurs. It is
              separate from understanding this one occurrence.
            </p>
          </>
        ) : knowledge.kind === "parts" ? (
          <>
            <div className={look.knowledgeTitle}>
              Knowledge of a compound part
            </div>
            <p className={look.partsNote}>
              Choosing a reading above does not mark it Known.
            </p>
            {knowledge.chosen.map((part) => (
              <div
                key={part.index}
                className={look.partCard}
              >
                <p className={look.partCardText || undefined}>
                  Selected meaning: {part.lemma}
                  {glossFor(section, part.realizationId)
                    ? " — " + glossFor(section, part.realizationId)
                    : ""}
                </p>
                {part.realizationId !== null ? (
                  <>
                    <button
                      className={look.markPart}
                      onClick={() => onMarkLemma?.(part.realizationId as number, 5)}
                    >
                      Mark “{part.lemma}” Known
                    </button>
                    <p className={look.markPartNote}>
                      Applies to this {language} headword wherever it occurs. It
                      does not mark the whole compound or its other parts.
                    </p>
                  </>
                ) : (
                  <p className={look.partUntaught}>
                    This part is not in the course vocabulary yet.
                  </p>
                )}
              </div>
            ))}
            {knowledge.pending ? (
              <p className={look.pendingNote}>
                Choose a reading for the undecided part to get its own knowledge
                action.
              </p>
            ) : null}
          </>
        ) : (
          <p className={look.noHeadword}>
            {knowledge.reason === "choose-meaning"
              ? "Choose a meaning above before recording knowledge of a headword."
              : "No taught headword to mark."}
          </p>
        )}
      </section>

      {/*
        3. THE FORM IN FRONT OF THEM. Morphology and the single-occurrence mark
        are real and stay reachable, but they answer a narrower question than
        "what does this mean", so they sit behind one disclosure instead of
        competing with the meaning above.
      */}
      <details className={look.form}>
        <summary className={look.formSummary || undefined}>
          {lakeland ? <ChevronIcon /> : null}
          Word form and occurrence actions
        </summary>
        <p className={look.morphology}>
          {model.morphology.length > 0
            ? model.morphology.join(" · ")
            : "No morphology is supplied for this word."}
        </p>
        {model.occurrence.available ? (
          <>
            {/*
              Marking one occurrence is deliberately separate from marking the
              headword. `voit` in a given sentence may be understood while the
              verb as a whole is not, and collapsing the two would overstate
              what the learner knows.
            */}
            <button
              onClick={() => onMarkInstance?.(token.index, 5)}
              className={look.occurrence}
            >
              ✓ Known — this occurrence only
            </button>
            <p className={look.occurrenceNote}>
              Marks this position in this section. The headword is unchanged.
            </p>
          </>
        ) : (
          <p className={look.occurrenceMissing}>
            {model.occurrence.reason === "compound"
              ? // Named rather than shown as a control that cannot be pressed:
                // a whole compound has no single headword to mark, and marking
                // one is outside this change.
                "Marking a whole compound occurrence is not available. The part actions above apply to the part you chose."
              : "Marking one occurrence needs a taught headword for this word."}
          </p>
        )}
      </details>
    </aside>
  );
}
