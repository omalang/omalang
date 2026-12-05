"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import { usePageGround } from "@/hooks/usePageGround";
import { isReaderEnabled } from "@/lib/reader/flag";
import {
  READER_LANGUAGES,
  READER_LANGUAGE_NAMES,
  defaultReaderLanguage,
} from "@/lib/reader/language";
import {
  MAX_PASTE_BYTES,
  buildImportFromPaste,
  defaultTitleFromText,
  pasteByteLength,
  type ReaderImportArtifacts,
} from "@/lib/reader/importText";
import { getReaderOwnerProfileId } from "@/lib/reader/readerProfile";
import { saveImportedDocument } from "@/lib/reader/repository";
import type { Lang } from "@/lib/reader/types";
import styles from "@/components/reader/ForestReaderSupport.module.css";

/**
 * Paste-text import flow (M1). File import is a later milestone — no file
 * parsing here. Learner pastes text, names it (default title = first line),
 * picks fi/sv (defaulting to the active language, switchable), sees a summary,
 * and confirms. Absurd input is handled: empty paste and over-cap paste are
 * blocked with a stated 2 MB limit; wrong-language paste is a non-issue
 * because language is a free choice at import.
 */
export default function ReaderImportPage() {
  if (!isReaderEnabled()) return <ReaderUnavailable />;
  return <ReaderImport />;
}

const MAX_PASTE_MB = MAX_PASTE_BYTES / (1024 * 1024);

function ReaderImport() {
  // The next build draws the import on the page surface; the header takes it.
  usePageGround(LAKELAND_SURFACE_GROUND);
  const router = useRouter();
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [language, setLanguage] = useState<Lang>(() => defaultReaderLanguage());
  const [artifacts, setArtifacts] = useState<ReaderImportArtifacts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byteLength = useMemo(() => pasteByteLength(text), [text]);
  const overCap = byteLength > MAX_PASTE_BYTES;
  const empty = text.trim() === "";
  const effectiveTitle = titleTouched ? title : defaultTitleFromText(text);

  const handleTextChange = useCallback((value: string) => {
    setText(value);
    setError(null);
  }, []);

  const handleReview = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const built = await buildImportFromPaste({
        text,
        language,
        ownerProfileId: getReaderOwnerProfileId(),
        title: titleTouched ? title : undefined,
      });
      setArtifacts(built);
    } catch (cause) {
      setArtifacts(null);
      setError(
        cause instanceof Error ? cause.message : "Could not prepare this text."
      );
    } finally {
      setBusy(false);
    }
  }, [text, language, title, titleTouched]);

  const handleConfirm = useCallback(async () => {
    if (!artifacts) return;
    setBusy(true);
    try {
      await saveImportedDocument(artifacts);
      router.push("/reader/imported");
    } catch {
      setBusy(false);
      setError("Could not save this document.");
    }
  }, [artifacts, router]);

  if (artifacts) {
    return (
      <main className={`${styles.page} ${styles.contentStack}`}>
        <header className={styles.pageHeader}>
          <div className={styles.headerRow}>
          <button
            type="button"
            onClick={() => setArtifacts(null)}
            className={styles.backLink}
            aria-label="Back to edit"
          >
            ‹
          </button>
          <div className={styles.headerCopy}>
            <p className={styles.eyebrow}>Reader library</p>
            <h1 className={styles.pageTitle}>Confirm import</h1>
          </div>
          </div>
        </header>

        <div className={styles.summaryCard}>
          <div className="flex flex-col gap-1">
            <span className={styles.sectionLabel}>
              Title
            </span>
            <span className={styles.summaryTitle}>
              {artifacts.document.title}
            </span>
          </div>
          <dl className={styles.summaryGrid}>
            <SummaryStat label="Language" value={READER_LANGUAGE_NAMES[language]} />
            <SummaryStat label="Words" value={artifacts.wordCount.toLocaleString()} />
            <SummaryStat
              label="Reading time"
              value={`${artifacts.estimatedReadingMinutes} min`}
            />
            <SummaryStat
              label="Characters"
              value={artifacts.characterCount.toLocaleString()}
            />
          </dl>
        </div>

        {error ? (
          <p className={styles.error} role="alert">{error}</p>
        ) : null}

        <div className={styles.actionRow}>
          <button
            type="button"
            onClick={() => setArtifacts(null)}
            disabled={busy}
            className={styles.secondaryAction}
          >
            Back
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={busy}
            className={styles.primaryAction}
          >
            {busy ? "Adding…" : "Add to library"}
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className={`${styles.page} ${styles.form}`}>
      <header className={styles.pageHeader}>
        <div className={styles.headerRow}>
        <Link
          href="/reader/library"
          className={styles.backLink}
          aria-label="Back to library"
        >
          ‹
        </Link>
        <div className={styles.headerCopy}>
          <p className={styles.eyebrow}>Reader library</p>
          <h1 className={styles.pageTitle}>Import text</h1>
        </div>
        </div>
        <p className={styles.pageIntro}>Imported texts stay private.</p>
      </header>

      <div className={styles.field}>
        <label
          htmlFor="reader-paste"
          className={styles.fieldLabel}
        >
          Paste text
        </label>
        <textarea
          id="reader-paste"
          value={text}
          onChange={(event) => handleTextChange(event.target.value)}
          rows={12}
          placeholder="Paste a Finnish or Swedish article, chapter, or passage…"
          className={styles.textArea}
        />
        <div className={styles.fieldMeta}>
          <span className={overCap ? styles.error : "tabular-nums"}>
            {(byteLength / (1024 * 1024)).toFixed(2)} / {MAX_PASTE_MB} MB
          </span>
        </div>
        {overCap ? (
          <p className={styles.error} role="alert">
            Over the {MAX_PASTE_MB} MB limit. Shorten the text.
          </p>
        ) : null}
      </div>

      <div className={styles.field}>
        <label
          htmlFor="reader-title"
          className={styles.fieldLabel}
        >
          Title
        </label>
        <input
          id="reader-title"
          value={effectiveTitle}
          onChange={(event) => {
            setTitle(event.target.value);
            setTitleTouched(true);
          }}
          placeholder="Untitled"
          className={styles.textInput}
        />
      </div>

      <div className={styles.languageGroup}>
        <span className={styles.sectionLabel}>
          Language
        </span>
        <div className={styles.choiceRow}>
          {READER_LANGUAGES.map((lang) => {
            const active = lang === language;
            return (
              <button
                key={lang}
                type="button"
                onClick={() => setLanguage(lang)}
                aria-pressed={active}
                className={`${styles.choice} ${active ? styles.choiceActive : ""}`}
              >
                {READER_LANGUAGE_NAMES[lang]}
              </button>
            );
          })}
        </div>
      </div>

      {error ? (
        <p className={styles.error} role="alert">{error}</p>
      ) : null}

      <button
        type="button"
        onClick={() => void handleReview()}
        disabled={empty || overCap || busy}
        className={styles.primaryAction}
      >
        {busy ? "Preparing…" : "Continue"}
      </button>
    </main>
  );
}

function SummaryStat({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.summaryStat}>
      <dt className={styles.fieldLabel}>{label}</dt>
      <dd className={styles.summaryValue}>{value}</dd>
    </div>
  );
}
