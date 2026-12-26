"use client";

import { useEffect, useRef, type DialogHTMLAttributes, type ReactNode } from "react";

/**
 * The one sheet from the lower edge: "Report a problem" and the help panels (HelpPanel) draw it. A native modal
 * dialog, open as long as it is mounted, with the handle and the title; from 640 px it stands in the middle.
 * Its frame is the look's (data-look-panel); what closes it and its content are its user's.
 */
export function BottomSheet({
  titleId,
  title,
  className,
  children,
  ...props
}: Omit<DialogHTMLAttributes<HTMLDialogElement>, "title"> & { titleId: string; title: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      {...props}
      ref={dialog}
      aria-labelledby={titleId}
      data-look-panel="sheet"
      className={`fixed inset-x-0 top-auto bottom-0 m-0 mx-auto max-h-[calc(100dvh-1rem)] w-full max-w-md overflow-y-auto overscroll-contain p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-(--color-text) backdrop:bg-black/55 sm:inset-y-0 sm:my-auto ${className ?? ""}`}
    >
      <div className="mx-auto mb-4 h-[5px] w-9 shrink-0 rounded-full bg-(--color-text-faintest) sm:hidden" />
      <h2 id={titleId} className="font-(family-name:--font-display) text-lg font-extrabold">
        {title}
      </h2>
      {children}
    </dialog>
  );
}
