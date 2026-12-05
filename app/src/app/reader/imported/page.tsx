"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { SettingsButton } from "@/components/HeaderButtons";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import { usePageGround } from "@/hooks/usePageGround";
import { isReaderEnabled } from "@/lib/reader/flag";
import { READER_LANGUAGE_NAMES } from "@/lib/reader/language";
import { getReaderOwnerProfileId } from "@/lib/reader/readerProfile";
import {
  deleteDocument,
  listDocuments,
  type DocumentListEntry,
} from "@/lib/reader/repository";
import styles from "@/components/reader/ForestReaderSupport.module.css";

/**
 * Reader library listing (M1). A plain list of imported documents — title,
 * language, size, date — with delete. Opening a row shows a plain scrolling
 * text view; lemma linking, word status, and lookups are the NEXT milestone.
 */
export default function ReaderLibraryPage() {
  if (!isReaderEnabled()) return <ReaderUnavailable />;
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

  const refresh = useCallback(async () => {
    const owner = getReaderOwnerProfileId();
    setEntries(await listDocuments(owner));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleDelete = useCallback(
    async (id: string) => {
      await deleteDocument(id);
      setPendingDelete(null);
      await refresh();
    },
    [refresh]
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
      >
        + Import text
      </Link>
      <Link href="/reader/library" className={styles.secondaryAction}>
        Reader library
      </Link>

      {entries === null ? (
        <div className={styles.statusState} aria-live="polite">
          <p>Loading your imported texts…</p>
        </div>
      ) : entries.length === 0 ? (
        <div className={styles.emptyState}>
          <p>No documents yet</p>
        </div>
      ) : (
        <ul className={styles.list}>
          {entries.map((entry) => (
            <li
              key={entry.id}
              className={styles.listCard}
            >
              <Link
                href={`/reader/${entry.id}`}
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
              {pendingDelete === entry.id ? (
                <span className={styles.deleteActions}>
                  <button
                    type="button"
                    onClick={() => void handleDelete(entry.id)}
                    className={styles.confirmAction}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDelete(null)}
                    className={styles.cancelAction}
                  >
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={`Delete ${entry.title}`}
                  onClick={() => setPendingDelete(entry.id)}
                  className={styles.deleteAction}
                >
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
