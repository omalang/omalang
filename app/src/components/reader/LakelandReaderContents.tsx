"use client";

/**
 * A text's contents in the Lakeland look (next build): a page on the surface,
 * as a pathway's own screen is (frame 3l). The way back, the text's name in
 * the reading face (tokens-v4 §2 "Reader title"), its counts and credit, the
 * way in (56 px, the one filled button), then its sections as rows.
 *
 * The section last opened carries the screen's one amber point: it is where
 * the reader is in the book. Nothing here says a section was read (see the
 * page's note); the point marks the bookmark, as the page always has.
 *
 * The page owns the fetches (app/reader/document/[documentId]/page.tsx); this
 * renders them with today's copy and links.
 */

import Link from "next/link";
import { languageName } from "@/lib/reader/language";
import type { DocumentManifest, SectionEntry } from "@/lib/reader/documentManifest";
import { BackIcon, ChevronIcon } from "./lakelandIcons";
import styles from "./LakelandReader.module.css";

export interface LakelandReaderContentsProps {
  /** null while it loads; "missing" when there is no such text. */
  manifest: DocumentManifest | null | "missing";
  isPrivate: boolean;
  libraryHref: string;
  /** The bookmark, checked against this manifest. */
  resume: SectionEntry | null;
  source: { attribution?: string | null; licence?: string | null } | null;
}

function BackToReader({ href }: { href: string }) {
  return (
    <Link href={href} className={styles.back}>
      <BackIcon />
      Reader
    </Link>
  );
}

export function LakelandReaderContents({ manifest, isPrivate, libraryHref, resume, source }: LakelandReaderContentsProps) {
  if (manifest === null) {
    return (
      <main className={styles.screen} data-lk-reader="contents" aria-busy="true">
        <div className={styles.column}>
          <p className={styles.status} role="status">
            Loading…
          </p>
        </div>
      </main>
    );
  }
  if (manifest === "missing") {
    return (
      <main className={styles.screen} data-lk-reader="contents">
        <div className={styles.column}>
          <BackToReader href={libraryHref} />
          <p className={styles.status}>That document is not available.</p>
        </div>
      </main>
    );
  }

  const first = manifest.sections[0] ?? null;

  return (
    <main className={styles.screen} data-lk-reader="contents">
      <div className={styles.column}>
        <BackToReader href={libraryHref} />
        <p className={`${styles.eyebrow} ${styles.caps}`}>{isPrivate ? "YOUR LIBRARY" : "PUBLIC READING"}</p>
        <h1 className={styles.readerTitle} lang={manifest.lang}>
          {manifest.title}
        </h1>
        <p className={styles.contentsMeta}>
          {languageName(manifest.lang)} · {manifest.sections.length} sections ·{" "}
          {manifest.tokens.toLocaleString()} words
        </p>
        {/* Attribution travels with the work, not with a footer nobody opens. */}
        {source?.attribution ? <p className={styles.credit}>{source.attribution}</p> : null}
        {source?.licence ? <p className={styles.credit}>Licence: {source.licence}</p> : null}

        {resume ? (
          <div className={styles.resume}>
            <Link href={`/reader/section/${resume.id}`} className={styles.primary} data-look-action="main" data-lk-reader-resume="">
              Return to section {resume.order}: {resume.label}
            </Link>
            <p className={styles.small}>
              Returns to the start of your last opened section; it isn’t marked read.
            </p>
          </div>
        ) : first ? (
          <div className={styles.resume}>
            {/* Named, because "Start reading" that silently opens section 1 is
                the same unnamed destination the return link had to stop being. */}
            <Link href={`/reader/section/${first.id}`} className={styles.primary} data-look-action="main" data-lk-reader-resume="">
              Start at section {first.order}: {first.label}
            </Link>
          </div>
        ) : null}

        <ol className={styles.sections} data-look-list={manifest.sections.length ? "" : undefined}>
          {manifest.sections.map((entry) => {
            const current = entry.id === resume?.id;
            return (
              <li key={entry.id} className={current ? styles.current : undefined}>
                <Link href={`/reader/section/${entry.id}`} className={styles.section}>
                  {/* The section's own number: nothing records that a section was read. */}
                  <span className={styles.sectionNumber}>{entry.order}</span>
                  <span>
                    <span className={styles.sectionName} lang={manifest.lang}>
                      {entry.label}
                    </span>
                    <span className={styles.sectionMeta}>
                      {current ? (
                        <span className={styles.here} data-lk-here="">
                          <span className={styles.herePoint} aria-hidden="true" />
                          Last opened
                        </span>
                      ) : null}
                      <span>{entry.tokens.toLocaleString()} words</span>
                    </span>
                  </span>
                  <ChevronIcon className={styles.chevron} />
                </Link>
              </li>
            );
          })}
        </ol>
      </div>
    </main>
  );
}
