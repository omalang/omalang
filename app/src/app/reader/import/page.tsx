"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import { usePageGround } from "@/hooks/usePageGround";
import {
  READER_LANGUAGE_NAMES,
  admittedReaderLanguages,
  admitsReaderLanguage,
  defaultReaderLanguage,
  isReaderAvailable,
} from "@/lib/reader/language";
import {
  MAX_PASTE_BYTES,
  buildImportFromPaste,
  defaultTitleFromText,
  pasteByteLength,
  type ReaderImportArtifacts,
} from "@/lib/reader/importText";
import {useReaderSnapshot} from "@/hooks/useReaderSnapshot";
import {validateAccountPaste,sendPending,saveMessage} from "@/lib/reader/accountImport";
import {stillCurrent} from "@/lib/reader/readerAccess";
import {readerStore} from "@/lib/reader/repository";
import {showToast} from "@/lib/toast";
import { saveImportedDocument } from "@/lib/reader/repository";
import type { Lang } from "@/lib/reader/types";
import styles from "@/components/reader/ForestReaderSupport.module.css";

/**
 * Import pasted text. The learner names it (default title = first line),
 * picks fi/sv (defaulting to the active language, switchable), sees a summary,
 * and confirms. Absurd input is handled: empty paste and over-cap paste are
 * blocked with a stated 2 MB limit; wrong-language paste is a non-issue
 * because language is a free choice at import.
 */
export default function ReaderImportPage() {
  if (!isReaderAvailable()) return <ReaderUnavailable />;
  return <ReaderImport />;
}

const MAX_PASTE_MB = MAX_PASTE_BYTES / (1024 * 1024);

function ReaderImport() {
  // The next build draws the import on the page surface; the header takes it.
  usePageGround(LAKELAND_SURFACE_GROUND);
  const router = useRouter();
  const snapshot=useReaderSnapshot();
  const signedIn=snapshot.mode.kind==="owner";
  const confirming=useRef(false);
  const reviewed=useRef<typeof snapshot|null>(null);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [language, setLanguage] = useState<Lang | null>(() => defaultReaderLanguage());
  const [artifacts, setArtifacts] = useState<ReaderImportArtifacts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byteLength = useMemo(() => pasteByteLength(text), [text]);
  const overCap = byteLength > MAX_PASTE_BYTES;
  const empty = text.trim() === "";
  const effectiveTitle = titleTouched ? title : defaultTitleFromText(text);
  const choices = admittedReaderLanguages();
  const languageLabel = choices.length === 1 ? READER_LANGUAGE_NAMES[choices[0]] : "Finnish or Swedish";

  const handleTextChange = useCallback((value: string) => {
    setText(value);
    setError(null);
  }, []);

  const handleReview = useCallback(async () => {
    if (!stillCurrent(snapshot)||!language || !admitsReaderLanguage(language)) return;
    setError(null);
    setBusy(true);
    try {
      if(signedIn){
        try {validateAccountPaste(text,effectiveTitle);}
        catch(error) {
          setError(error instanceof Error?error.message:"Check the text and title.");
          return;
        }
      }
      const store=readerStore(snapshot,signedIn?"account":"device");
      const built = await buildImportFromPaste({
        text,
        language,
        ownerProfileId: store.owner,
        title: titleTouched ? title : undefined,
      });
      if(!stillCurrent(snapshot))return;
      reviewed.current=snapshot;
      setArtifacts(built);
    } catch (cause) {
      if(!stillCurrent(snapshot))return;
      setArtifacts(null);
      setError(
        !signedIn && cause instanceof Error ? cause.message : "Could not prepare this text."
      );
    } finally {
      if(stillCurrent(snapshot))setBusy(false);
    }
  }, [text, language, title, titleTouched, effectiveTitle,signedIn,snapshot]);

  const handleConfirm = useCallback(async () => {
    if (!artifacts || confirming.current || reviewed.current!==snapshot || !stillCurrent(snapshot) ||
      !admitsReaderLanguage(artifacts.document.targetLang))return;
    confirming.current=true;
    setBusy(true);
    try {
      const store=readerStore(snapshot,signedIn?"account":"device");
      if(signedIn){
        validateAccountPaste(artifacts.sourceText,artifacts.document.title);
        artifacts.document.accountSave={state:"pending"};
      }
      await saveImportedDocument(artifacts,store);
      if(!stillCurrent(snapshot))return;
      if(signedIn){
        const outcome=await sendPending(snapshot,artifacts.document.id);
        if(!stillCurrent(snapshot))return;
        const message=saveMessage(outcome);
        if(message)showToast({message});
        if(outcome==="saved"||outcome==="duplicate"){
          router.push("/reader/library");
          return;
        }
      }
      router.push("/reader/imported");
    } catch {
      if(!stillCurrent(snapshot))return;
      confirming.current=false;
      setBusy(false);
      setArtifacts(null);
      setError("Could not save this document.");
    }
  }, [artifacts, router,snapshot,signedIn]);

  if (artifacts) {
    return (
      <main className={`${styles.page} ${styles.contentStack}`}>
        <header className={styles.pageHeader}>
          <div className={styles.headerRow}>
          <button
            type="button"
            onClick={() => setArtifacts(null)}
            className={styles.backLink}
            disabled={busy}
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
            <SummaryStat label="Language" value={READER_LANGUAGE_NAMES[artifacts.document.targetLang]} />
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

        {signedIn && <p>Save privately to your account and this device. Only add text you have permission to use.</p>}
        <div className={styles.actionRow}>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={busy}
            className={styles.primaryAction}
            data-look-action="main"
          >
            {busy ? "Adding…" : "Add to library"}
          </button>
          <button
            type="button"
            onClick={() => setArtifacts(null)}
            disabled={busy}
            className={styles.secondaryAction}
            data-look-action="second"
          >
            Back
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
          placeholder={`Paste a ${languageLabel} article, chapter, or passage\u2026`}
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
          {choices.map((lang) => {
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
        disabled={empty || overCap || busy || !language}
        className={styles.primaryAction}
        data-look-action="main"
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
