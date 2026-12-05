"use client";

/** Administrators can edit a word's display card, preview the result and restore the published card. */

import dynamic from "next/dynamic";
import { useState } from "react";
import { createPortal } from "react-dom";
import { getStoredLanguage } from "@/lib/content";
import { overridesSupported } from "@/lib/displayOverrides";
import { useIsOwner } from "@/lib/useIsOwner";

export interface DisplayCardSubject {
  /** The member's nid (the override's realization_id). */
  nid: string;
  target: string;
  en?: string;
  /** The card as shown now (an edit already applied, if any). */
  def?: string;
  npos?: string | null;
}

// The sheet's code and CSS load on the first click, not with the page.
const DisplayCardEditorSheet = dynamic(
  () => import("./DisplayCardEditorSheet").then(module => module.DisplayCardEditorSheet),
  { ssr: false, loading: () => null },
);

/** "Edit display" for an admin, on a vocabulary card. Nothing is rendered for
 *  anyone else (the database refuses their writes regardless). */
export function EditDisplayButton({
  subject,
  className,
  onOpened,
  onSaved,
}: {
  subject: DisplayCardSubject;
  className?: string;
  onOpened?: () => void;
  onSaved?: () => void;
}) {
  const isOwner = useIsOwner();
  const [open, setOpen] = useState(false);
  const lang = getStoredLanguage();
  if (!isOwner || !overridesSupported(lang) || !subject.nid) return null;
  return (
    <>
      <button
        type="button"
        data-edit-display=""
        className={className}
        onClick={(event) => { event.stopPropagation(); setOpen(true); onOpened?.(); }}
      >
        Edit display
      </button>
      {open && createPortal(
        <DisplayCardEditorSheet lang={lang} subject={subject} onClose={() => setOpen(false)} onSaved={onSaved} />,
        document.body,
      )}
    </>
  );
}
