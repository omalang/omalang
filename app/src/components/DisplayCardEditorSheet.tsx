"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { posLabel } from "@/components/PosChip";
import {
  addEntry, addLine, editorStatus, initialLines, moveLine, previewLine, removeEntry, removeLine, setEntry,
} from "@/lib/displayEditorModel";
import {
  MAX_ENTRIES, MAX_ENTRY_LENGTH, MAX_LINES, getOverride, resetDisplayOverride,
  saveDisplayOverride, shippedCard, splitDef, type DisplayLines,
} from "@/lib/displayOverrides";
import { showToast } from "@/lib/toast";
import styles from "./DisplayCardEditor.module.css";
import type { DisplayCardSubject } from "./DisplayCardEditor";

export function DisplayCardEditorSheet({
  lang,
  subject,
  onClose,
  onSaved,
}: {
  lang: string;
  subject: DisplayCardSubject;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const existing = getOverride(lang, subject.nid);
  const course = useMemo(
    () => shippedCard(lang, subject.nid, { def: subject.def, en: subject.en, target: subject.target }),
    [lang, subject.nid, subject.def, subject.en, subject.target],
  );
  const start = useMemo<DisplayLines>(
    () => (existing ? existing.lines.map((l) => [...l]) : initialLines(subject.def, subject.en ?? "")),
    // The form starts from the card as it was when the sheet opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [lines, setLines] = useState<DisplayLines>(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = editorStatus(lines, start);
  const pos = posLabel(subject.npos ?? course.npos);
  const courseText = splitDef(course.base).map(previewLine).join("  /  ");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    element?.querySelector<HTMLInputElement>("input")?.focus();
    return () => element?.close();
  }, []);

  const save = async () => {
    if (!status.canSave || busy) return;
    setBusy(true);
    setError(null);
    try {
      await saveDisplayOverride({
        lang, realizationId: subject.nid, lines: status.cleaned, baseDef: course.base, target: subject.target,
      });
      showToast({ message: "Display updated for everyone." });
      onSaved?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save. Try again.");
      setBusy(false);
    }
  };

  const reset = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await resetDisplayOverride(lang, subject.nid);
      showToast({ message: "Display reset to the course version." });
      onSaved?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reset. Try again.");
      setBusy(false);
    }
  };

  const shown = status.cleaned.length ? status.cleaned : [];
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      data-display-editor=""
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}
      className={styles.sheet}
    >
      <div className={styles.grabber} />
      <p className={styles.eyebrow}>Edit display · for everyone</p>
      <h2 id={titleId} className={styles.title}>
        {subject.target}
        {pos && <span className={styles.pos}>{pos}</span>}
      </h2>
      <p className={styles.course} data-display-course="">
        Course version: <b>{courseText || "none"}</b>
      </p>

      <form onSubmit={(event) => { event.preventDefault(); void save(); }} noValidate>
        <ul className={styles.rows}>
          {lines.map((line, i) => (
            <li key={i} className={styles.row}>
              <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }} data-display-line={i}>
                <div className={styles.rowHead}>
                  <legend className={styles.legend}>Line {i + 1}</legend>
                  <div className={styles.tools}>
                    <Icon label={`Move line ${i + 1} up`} disabled={i === 0} onClick={() => setLines(moveLine(lines, i, -1))}>↑</Icon>
                    <Icon label={`Move line ${i + 1} down`} disabled={i === lines.length - 1} onClick={() => setLines(moveLine(lines, i, 1))}>↓</Icon>
                    <Icon label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines(removeLine(lines, i))}>×</Icon>
                  </div>
                </div>
                <div className={styles.entries}>
                  {line.map((entry, j) => (
                    <div key={j} className={styles.entry}>
                      <input
                        type="text"
                        value={entry}
                        aria-label={`Line ${i + 1}, entry ${j + 1}`}
                        aria-invalid={entry.length > MAX_ENTRY_LENGTH || /[,;\n\r]/.test(entry) || undefined}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        enterKeyHint="done"
                        className={styles.input}
                        onChange={(event) => setLines(setEntry(lines, i, j, event.target.value))}
                      />
                      <Icon label={`Remove entry ${j + 1} of line ${i + 1}`} onClick={() => setLines(removeEntry(lines, i, j))}>×</Icon>
                    </div>
                  ))}
                  {line.length < MAX_ENTRIES && (
                    <button type="button" className={styles.text} style={{ justifySelf: "start" }} onClick={() => setLines(addEntry(lines, i))}>
                      + add
                    </button>
                  )}
                </div>
              </fieldset>
            </li>
          ))}
        </ul>
        {lines.length < MAX_LINES && (
          <button type="button" className={styles.text} onClick={() => setLines(addLine(lines))}>+ add line</button>
        )}

        <p className={styles.previewLabel} id={`${titleId}-preview`}>Preview</p>
        <div className={styles.preview} role="group" aria-labelledby={`${titleId}-preview`} data-display-preview="">
          {shown.length === 0 ? (
            <p className={styles.previewSense}>Nothing yet</p>
          ) : (
            shown.map((entries, i) => (
              <p key={i} className={i === 0 ? styles.previewMain : styles.previewSense}>{previewLine(entries)}</p>
            ))
          )}
        </div>

        {lines.some((l) => l.some((e) => e.trim() !== "")) && status.problems.length > 0 && (
          <ul className={styles.problems} role="alert" data-display-problems="">
            {status.problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        {error && <p role="alert" className={styles.error} data-display-error="">{error}</p>}

        <div className={styles.actions}>
          <button type="button" className={styles.secondary} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className={styles.primary} disabled={!status.canSave || busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
        {existing && (
          <button type="button" className={`${styles.text} ${styles.reset}`} disabled={busy} onClick={() => void reset()}>
            Reset to course
          </button>
        )}
      </form>
    </dialog>
  );
}

function Icon({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={styles.icon} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <span aria-hidden="true">{children}</span>
    </button>
  );
}
