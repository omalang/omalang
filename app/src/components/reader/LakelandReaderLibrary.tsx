"use client";

/**
 * The Reader's hub in the Lakeland look (next build): the shelf of public
 * texts, the learner's own library and the words staged from reading, on the
 * canvas (a threshold, like Home and the trail). Round 4 drew no Reader
 * screen, so this is its system extended: an eyebrow-less page title, Home's
 * quiet rows between hairlines, lake-blue text actions and the blue focus
 * ring. No art: once the Reader is open every text reads, and the shelf needs
 * nothing but the texts.
 *
 * The page owns every fetch and decision (app/reader/library/page.tsx); this
 * renders them, with the same copy, links and states as today's shelf.
 */

import Link from "next/link";
import { useMemo } from "react";
import { ReadingQueueCard } from "@/components/reader/ReadingQueueCard";
import { languageName } from "@/lib/reader/language";
import type { CatalogueEntry } from "@/lib/reader/catalogue";
import { recallPosition, type SectionEntry } from "@/lib/reader/documentManifest";
import { AlertIcon, CheckIcon, ChevronIcon, DeviceIcon, ImportIcon } from "./lakelandIcons";
import styles from "./LakelandReader.module.css";

/** A text on the learner's own (account) shelf. */
export interface LakelandShelfEntry {
  id: string;
  title: string;
  lang: string;
  bytes: number;
  sections: number;
}

export interface LakelandReaderLibraryProps {
  /** The public catalogue; null while it loads. */
  entries: CatalogueEntry[] | null;
  failed: boolean;
  /** The language filter: "all" or a language code. */
  language: string;
  onLanguage: (language: string) => void;
  /** Where each shelved text was last left, when that is known. */
  returns: Readonly<Record<string, SectionEntry>>;
  localDataReady: boolean;
  /** The account's access to its local data is still being checked. */
  accessPending: boolean;
  canReadPublic: boolean;
  privateVisible: boolean;
  privateUnavailable: boolean;
  mine: readonly LakelandShelfEntry[];
  localImportsHref: string;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function LakelandReaderLibrary({
  entries,
  failed,
  language,
  onLanguage,
  returns,
  localDataReady,
  accessPending,
  canReadPublic,
  privateVisible,
  privateUnavailable,
  mine,
  localImportsHref,
}: LakelandReaderLibraryProps) {
  /*
    The texts with a stored place. The way back into one is named only once
    the account's local data is open and its manifest confirms the section
    (the page resolves both), a moment after the shelf draws; its line is held
    from the first frame while either is still unknown, so it arrives in place
    and switching to the Reader moves nothing.
  */
  const bookmarked = useMemo(() => {
    const ids = [...(entries ?? []), ...mine].map((entry) => entry.id);
    return new Set(ids.filter((id) => recallPosition(id) !== null));
  }, [entries, mine]);

  if (entries === null) {
    return (
      <main className={`${styles.screen} ${styles.canvas}`} data-lk-reader="hub" aria-busy="true">
        <div className={styles.column}>
          <p className={styles.status} role="status">
            Loading…
          </p>
        </div>
      </main>
    );
  }

  const languages = [...new Set(entries.map((entry) => entry.lang))].sort();
  const filters = [
    { id: "all", label: "All languages" },
    ...languages.map((lang) => ({ id: lang, label: languageName(lang) })),
  ];
  const shown = entries.filter((entry) => language === "all" || entry.lang === language);

  const returnLink = (documentId: string) => {
    const entry = localDataReady ? returns[documentId] : undefined;
    if (!entry) {
      return bookmarked.has(documentId) && (localDataReady || accessPending) ? (
        <span aria-hidden="true" className={`${styles.textReturn} ${styles.textReturnHeld}`} data-lk-return-held="" />
      ) : null;
    }
    return (
      <Link href={`/reader/section/${entry.id}`} className={`${styles.textButton} ${styles.textReturn}`}>
        Return to section {entry.order}: {entry.label}
      </Link>
    );
  };

  const places = (
    <ul className={`${styles.rows} ${styles.places}`}>
      <li>
        <Link href="/reader/import" className={styles.linkRow}>
          <span className={styles.rowGlyph}><ImportIcon /></span>
          <span className={styles.rowName}>Import text</span>
          <span />
          <ChevronIcon className={styles.chevron} />
        </Link>
      </li>
      <li>
        <Link href={localImportsHref} className={styles.linkRow}>
          <span className={styles.rowGlyph}><DeviceIcon /></span>
          <span className={styles.rowName}>Texts on this device</span>
          <span />
          <ChevronIcon className={styles.chevron} />
        </Link>
      </li>
    </ul>
  );

  return (
    <main className={`${styles.screen} ${styles.canvas}`} data-lk-reader="hub">
      <div className={styles.column}>
        <h1 className={styles.title}>Public texts</h1>
        {languages.length > 1 ? (
          <div role="group" aria-label="Text language" className={styles.chips}>
            {filters.map((filter) => {
              const chosen = language === filter.id;
              return (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => onLanguage(filter.id)}
                  aria-pressed={chosen}
                  className={styles.chip}
                >
                  {chosen ? <CheckIcon className={styles.chipCheck} /> : null}
                  {filter.label}
                </button>
              );
            })}
          </div>
        ) : null}

        {failed ? (
          <p className={styles.notice}>
            <AlertIcon />
            The library index could not be loaded.
          </p>
        ) : null}
        {entries.length === 0 && !failed ? (
          <p className={`${styles.status} ${styles.shelf}`}>No public texts available yet.</p>
        ) : null}

        {shown.length > 0 ? (
          <ul className={`${styles.rows} ${styles.shelf}`}>
            {shown.map((entry) => (
              <li key={entry.id} className={styles.text}>
                <h2 className={styles.textTitle} lang={entry.lang}>
                  <Link href={canReadPublic ? `/reader/document/${entry.id}` : "/login"} className={styles.textLink}>
                    {entry.title}
                  </Link>
                </h2>
                <ChevronIcon className={styles.chevron} />
                <p className={styles.textMeta}>
                  {languageName(entry.lang)} · {count(entry.sections, "section", "sections")} · {entry.tokens.toLocaleString()} words
                  {canReadPublic ? null : " · Sign in to read"}
                </p>
                {entry.attribution ? (
                  <p className={styles.textSource} title={entry.attribution}>{entry.attribution}</p>
                ) : null}
                {returnLink(entry.id)}
              </li>
            ))}
          </ul>
        ) : null}

        {localDataReady && !privateVisible ? places : null}

        {privateVisible ? (
          <>
            <h2 className={`${styles.sectionTitle} ${styles.caps}`}>YOUR LIBRARY</h2>
            {places}
            {mine.length === 0 ? (
              <div className={styles.empty}>
                <p className={styles.emptyTitle}>Nothing here yet</p>
                <p className={styles.small}>
                  Documents saved to your account appear here; device-local texts stay on this device.
                </p>
              </div>
            ) : (
              <ul className={`${styles.rows} ${styles.shelf}`}>
                {mine.map((entry) => (
                  <li key={entry.id} className={styles.text}>
                    <h3 className={styles.textTitle} lang={entry.lang}>
                      <Link href={`/reader/document/${entry.id}`} className={styles.textLink}>{entry.title}</Link>
                    </h3>
                    <ChevronIcon className={styles.chevron} />
                    <p className={styles.textMeta}>
                      {languageName(entry.lang)} · {count(entry.sections, "section", "sections")} · {Math.round(entry.bytes / 1024).toLocaleString()} KB
                    </p>
                    {returnLink(entry.id)}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : privateUnavailable ? (
          <p className={styles.notice} role="status">
            <AlertIcon />
            Your private library is temporarily unavailable. Public texts remain available.
          </p>
        ) : null}

        {localDataReady ? <ReadingQueueCard lakeland /> : null}
      </div>
    </main>
  );
}
