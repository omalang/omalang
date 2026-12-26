"use client";

import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { keepTabInside, MODAL_FOCUSABLE, openModalDialog, outsideBox } from "@/lib/modalDialog";
import { chooseQuickReview } from "@/lib/reviewTiming";

export function useQuickReviewChange() {
  const switchRef = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const onChange = (on: boolean) => setPending(!chooseQuickReview(on));
  const dialog = pending
    ? <QuickReviewOverrideConfirm trigger={switchRef} dismiss={() => setPending(false)} />
    : null;
  return { switchRef, onChange, dialog };
}

export function QuickReviewOverrideConfirm({ trigger, dismiss }: {
  trigger: RefObject<HTMLButtonElement | null>;
  dismiss: () => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!dialog.current) return;
    return openModalDialog(dialog.current, { focus: keep.current, returnFocus: () => trigger.current });
  }, [trigger]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      aria-modal="true"
      data-look-panel="dialog"
      className="m-auto w-[calc(100%-2rem)] max-w-md p-6 text-(--color-text) backdrop:bg-black/45"
      onCancel={event => {
        event.preventDefault();
        dismiss();
      }}
      onClose={({ currentTarget }) => {
        if (currentTarget.isConnected && !currentTarget.open) dismiss();
      }}
      onKeyDown={event => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE));
        keepTabInside(event, controls, document.activeElement as HTMLElement | null)?.focus();
      }}
      onClick={event => {
        if (event.target === event.currentTarget &&
            outsideBox(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY)) dismiss();
      }}
    >
      <h2 id={title} className="text-lg font-bold">Turn on Quick review and change Pace from Manual to Default?</h2>
      <div className="mt-5" data-look-actions="">
        <button ref={keep} type="button" className="px-1" data-look-action="second" onClick={dismiss}>
          Keep Manual
        </button>
        <button type="button" className="px-1" data-look-action="main"
          onClick={() => {
            chooseQuickReview(true, { confirmManualOverride: true });
            dismiss();
          }}>
          Turn on Quick review
        </button>
      </div>
    </dialog>
  );
}
