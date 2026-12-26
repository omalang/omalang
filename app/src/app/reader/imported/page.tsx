"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { SettingsButton } from "@/components/HeaderButtons";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import { usePageGround } from "@/hooks/usePageGround";
import { DELETE_TEXT_FAILED, IMPORTED_TEXTS_LOAD_FAILED, LIST_NOT_CURRENT, RETRY } from "@/lib/learnerTerms";
import { showToast } from "@/lib/toast";
import { READER_LANGUAGE_NAMES, admitsReaderLanguage, isReaderAvailable } from "@/lib/reader/language";
import {useReaderSnapshot} from "@/hooks/useReaderSnapshot";
import {stillCurrent} from "@/lib/reader/readerAccess";
import { announceSave, saveMessage, sendPending } from "@/lib/reader/accountImport";
import {
  deleteDocument,readerStore,
  listDocuments,
  type DocumentListEntry,
} from "@/lib/reader/repository";
import styles from "@/components/reader/ForestReaderSupport.module.css";

/**
 * Reader library listing. A plain list of imported documents — title,
 * language, size, date — with delete. Opening a row shows a plain scrolling
 * text view; lemma linking, word status, and lookups are the NEXT milestone.
 */
export default function ReaderLibraryPage() {
  if (!isReaderAvailable()) return <ReaderUnavailable />;
  return <ReaderLibrary />;
}

function formatDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatSize(byteLength: number): string {
  if (byteLength >= 1024 * 1024) return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`;
  if (byteLength >= 1024) return `${Math.round(byteLength / 1024)} KB`;
  return `${byteLength} B`;
}

function ReaderLibrary() {
  // The next build draws the list on the page surface; the header takes it.
  usePageGround(LAKELAND_SURFACE_GROUND);
  const [entries, setEntries] = useState<DocumentListEntry[] | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const [readFailed, setReadFailed] = useState(false);
  const [reading, setReading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const readSeq = useRef(0);
  const snapshot=useReaderSnapshot();
  const [retrying, setRetrying] = useState<string | null>(null);
  const retryingRef = useRef(false);
  const keyOf = (entry: DocumentListEntry) => entry.store + ":" + entry.id;

  async function retrySave(entry: DocumentListEntry) {
    if (
      retryingRef.current ||
      entry.store !== "account" ||
      entry.accountSave?.state !== "pending" ||
      snapshot.mode.kind !== "owner" ||
      !stillCurrent(snapshot)
    ) return;
    retryingRef.current = true;
    setRetrying(keyOf(entry));
    try {
      const result = await sendPending(snapshot, entry.id);
      if (!stillCurrent(snapshot)) return;
      if (result === "pending" || result === "cancelled") void refresh();
      else announceSave(result);
    } finally {
      if (stillCurrent(snapshot)) {
        retryingRef.current = false;
        setRetrying(null);
      }
    }
  }

  const refresh = useCallback(async () => {
    if(!stillCurrent(snapshot))return;
    const seq = ++readSeq.current;
    setReading(true);
    try {
      const stores=[readerStore(snapshot,"device")];
      if(snapshot.mode.kind==="owner")stores.unshift(readerStore(snapshot,"account"));
      const next=(await Promise.all(stores.map(binding=>listDocuments(binding.owner,binding))))
        .flat().filter(entry=>admitsReaderLanguage(entry.language));
      if (!stillCurrent(snapshot)||seq !== readSeq.current) return;
      setEntries(next);
      setReadFailed(false);
    } catch {
      if (!stillCurrent(snapshot)||seq !== readSeq.current) return;
      // Keep the last valid list marked stale until a read succeeds.
      setReadFailed(true);
    } finally {
      if (stillCurrent(snapshot)&&seq === readSeq.current) setReading(false);
    }
  }, [snapshot]);

  const retry = useCallback(() => {
    if (!reading) void refresh();
  }, [reading, refresh]);

  useEffect(() => {
    void refresh();
    const update=()=>void refresh();
    window.addEventListener("reader-save",update);
    return ()=>window.removeEventListener("reader-save",update);
  }, [refresh]);

  const handleDelete = useCallback(
    async (entry:DocumentListEntry) => {
      if(!stillCurrent(snapshot))return;
      const id=keyOf(entry);
      if (deletingId !== null) return;
      setDeletingId(id);
      try {
        await deleteDocument(entry.id,readerStore(snapshot,entry.store));
        if(!stillCurrent(snapshot))return;
      } catch {
        if(stillCurrent(snapshot))showToast({ message: DELETE_TEXT_FAILED });
        return;
      } finally {
        if(stillCurrent(snapshot))setDeletingId(null);
      }
      setPendingDelete(null);
      await refresh();
    },
    [deletingId, refresh,snapshot]
  );

  const retryButton = (
    <button
      type="button"
      className={styles.secondaryAction}
      data-look-action="second"
      onClick={retry}
      disabled={reading}
      aria-busy={reading || undefined}
    >
      {RETRY}
    </button>
  );

  return (
    <main className={`${styles.page} ${styles.contentStack}`}>
      <header className={styles.pageHeader}>
        <div className={styles.headerRow}>
          <div className={styles.headerCopy}>
            <h1 className={styles.pageTitle}>Imported texts</h1>
          </div>
          <div>
          <SettingsButton />
          </div>
        </div>
        <p className={styles.pageIntro}>
          Saved on this device.
        </p>
      </header>

      <Link
        href="/reader/import"
        className={styles.primaryAction}
        data-look-action="main"
      >
        + Import text
      </Link>
      <Link href="/reader/library" className={styles.secondaryAction} data-look-action="second">
        Reader library
      </Link>

      {entries !== null && readFailed && (
        <div className={styles.statusState} data-read-state="stale">
          <p role="status" aria-live="polite">{LIST_NOT_CURRENT}</p>
          {retryButton}
        </div>
      )}
      {entries === null && readFailed ? (
        <div className={styles.statusState} data-read-state="failed">
          <p role="status" aria-live="polite">{IMPORTED_TEXTS_LOAD_FAILED}</p>
          {retryButton}
        </div>
      ) : entries === null ? (
        <div className={styles.statusState} aria-live="polite">
          <p>Loading your imported texts…</p>
        </div>
      ) : entries.length === 0 ? (
        <div className={styles.emptyState}>
          <p>No documents yet</p>
        </div>
      ) : (
        <ul className={styles.list} data-look-list="">
          {entries.map((entry) => {
            const key=keyOf(entry);
            const deleting = deletingId === key;
            const save = entry.store === "account" ? entry.accountSave : undefined;
            const pending = save?.state === "pending";
            const collision=entry.store==="device" && entries.some(other=>other.store==="account" && other.id===entry.id);
            return (
              <li
                key={key}
                className={styles.listCard}
              >
                <Link
                  href={`/reader/${entry.id}${collision?"?store=device":""}`}
                  className={styles.documentLink}
                >
                  <span className={styles.documentTitle}>
                    {entry.title}
                  </span>
                  <span className={styles.documentMeta}>
                    <strong>
                      {READER_LANGUAGE_NAMES[entry.language]}
                    </strong>
                    <span aria-hidden>·</span>
                    <span className="tabular-nums">{formatSize(entry.byteLength)}</span>
                    <span aria-hidden>·</span>
                    <span className="tabular-nums">{formatDate(entry.createdAt)}</span>
                  </span>
                </Link>
                <span role="status" className={styles.saveStatus}>
                  {pending
                    ? saveMessage(save.refusal?.kind ?? "pending") ??
                      "Saved on this device. Waiting to save to your account."
                    : save?.state === "saved" ? "Saved to your account" : "Only on this device"}
                </span>
                {pending && <button type="button" className={styles.cancelAction} disabled={!!retrying||deleting} onClick={()=>void retrySave(entry)}>
                  {retrying===key?"Saving…":"Retry"}
                </button>}
                {pendingDelete === key && save && <p role="alert" className={styles.deleteQuestion}>{pending?
                  "Delete the only device copy and stop retries? A save already sent may still finish.":
                  "Remove this device copy? The text will stay in your account."}</p>}
                {pendingDelete === key ? (
                  <span className={styles.deleteActions}>
                    <button
                      type="button"
                      onClick={() => void handleDelete(entry)}
                      disabled={deleting}
                      aria-busy={deleting || undefined}
                      className={styles.confirmAction}
                    >
                      {deleting ? "Deleting…" : "Delete"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(null)}
                      disabled={deleting}
                      className={styles.cancelAction}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`Delete ${entry.title}`}
                    onClick={() => setPendingDelete(key)}
                    disabled={deletingId !== null}
                    className={styles.deleteAction}
                  >
                    Delete
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
