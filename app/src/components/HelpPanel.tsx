"use client";

import { useEffect, useId, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { outsideBox } from "@/lib/modalDialog";
import { BottomSheet } from "./BottomSheet";

/**
 * The help panel of a card: the "?" of a grammar card and the "i" of a word card. The text scrolls by itself, so
 * "Close" is always in reach. Escape, a tap beside the panel and "Close" shut it, and the focus goes back to `opener`.
 * It is drawn into the page body: a card's flip wrapper has a transform, and a tap in here is no tap on the card.
 */
export function HelpPanel({
  title,
  texts,
  opener,
  onClose,
  ...marks
}: {
  title: string;
  texts: readonly string[];
  opener: RefObject<HTMLElement | null>;
  onClose: () => void;
  "data-pattern-help-overlay"?: "";
  /** Quick review waits while a dialog with this mark is open (answerPauseRuntime.ts). */
  "data-usage-note"?: "";
}) {
  const titleId = useId();
  const text = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  // Every way out closes the dialog itself, and its close event takes the panel off the page: Quick review goes on
  // when it hears that event (answerPauseRuntime.ts).
  const shut = () => close.current?.closest("dialog")?.close();

  useEffect(() => {
    // The sheet is open already: a child's effects run first.
    close.current?.focus();
    // Escape is the panel's alone, wherever the focus is: the session's own Escape must not run too.
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      shut();
    }
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener.current?.isConnected) opener.current.focus();
    };
  }, [opener]);

  return createPortal(
    <BottomSheet
      {...marks}
      titleId={titleId}
      title={title}
      className="flex-col text-left open:flex"
      // The check leaves out a close event of an earlier opening.
      onClose={(event) => { if (!event.currentTarget.open) onClose(); }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        // Tab stays inside: between "Close" and a text long enough to scroll (the arrow keys then move it).
        event.preventDefault();
        const long = text.current && text.current.scrollHeight > text.current.clientHeight;
        (long && document.activeElement !== text.current ? text : close).current?.focus();
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && outsideBox(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY)) shut();
      }}
    >
      <div ref={text} tabIndex={-1} lang="en" className="mt-2 flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain text-base/normal font-medium focus-visible:outline-2 focus-visible:outline-offset-[-2px]">
        {texts.map((line, index) => <p key={index}>{line}</p>)}
      </div>
      <button
        ref={close}
        type="button"
        onClick={shut}
        data-look-action="second"
        className="mt-4 w-full shrink-0 px-4"
      >
        Close
      </button>
    </BottomSheet>,
    document.body,
  );
}
