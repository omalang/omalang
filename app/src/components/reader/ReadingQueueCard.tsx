"use client";

/**
 * Words staged from reading, and the way into studying them.
 *
 * The queue itself is not a new screen: `reading:<lang>` resolves through the
 * ordinary session machinery, so these words are learned on the same lesson
 * screen as everything else, with the same card types and the same FSRS state.
 * This is only the door.
 *
 * ONE ROW PER LANGUAGE, not one row for the app's language. The owner reads
 * across languages — a Finnish document open while the course is set to
 * Swedish — and words staged that way are correctly filed under the document's
 * language. Showing only the active course's queue is what made them look lost:
 * they were reachable at `reading:fi` and nothing in the interface said so.
 *
 * It also shows two numbers when they disagree. A staged word appears in a
 * session only if its nid is in the shipped content index; `hydrateNids` skips
 * the rest in silence. Measured against the built sections that is 26 of 1,967
 * distinct headwords, but they are words like `jos` and `joka` — common enough
 * that a learner will reach for them, and losing those without a word said
 * would read as the app ignoring you.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { CARD, LanguageBadge, SECTION_LABEL } from "@/components/reader/ReaderChrome";
import { ChevronIcon, StagedIcon } from "@/components/reader/lakelandIcons";
import styles from "@/components/reader/LakelandReader.module.css";
import { deriveCustomList, readingQueueCounts } from "@/lib/customLesson";
import { buildSessionUrl } from "@/lib/sessionNavigation";
import { subscribeDerivationRevision } from "@/lib/scheduler";
import {
  PRODUCT_LANGUAGES,
  loadIndex,
  readingSessionId,
  getStoredLearnCount,
  type LanguageCode,
} from "@/lib/content";

interface Row {
  lang: LanguageCode;
  staged: number;
  ready: number;
}

/**
 * `lakeland`: the next build's hub draws the queue as Home's quiet rows, with
 * the same words, counts and destination (LakelandReaderLibrary).
 */
export function ReadingQueueCard({ lakeland = false }: { lakeland?: boolean } = {}) {
  // `null` means the answer has not arrived; an empty array is a real answer
  // and renders as nothing at all, since an empty queue is not worth a card.
  const [rows, setRows] = useState<Row[] | null>(null);

  useEffect(() => {
    let cancelled = false;

    const read = async () => {
      // Ask the event log first, which is cheap and needs no content: only
      // languages that actually have staged words are worth an index fetch.
      const staged = await Promise.all(
        PRODUCT_LANGUAGES.map(async (lang) => ({
          lang,
          count: (await deriveCustomList({ source: "reader", lang })).length,
        }))
      );
      const present = staged.filter((entry) => entry.count > 0);
      // Each language stands alone: one course index that fails to load must
      // not hide the queues of the languages that did load.
      const counted = await Promise.allSettled(
        present.map(async ({ lang }) => {
          const index = await loadIndex(lang);
          return { lang, ...(await readingQueueCounts(index)) };
        })
      );
      if (!cancelled) {
        setRows(counted.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])));
      }
    };

    const refresh = () =>
      // A failure here must not take the library down with it: the shelves are
      // the page's job and this is an extra.
      read().catch(() => {
        if (!cancelled) setRows([]);
      });

    refresh();
    // Studying a word empties it out of the queue, so the count is stale the
    // moment a session ends. Without this the card only corrected itself on a
    // full page load, which a client-side navigation is not.
    const unsubscribe = subscribeDerivationRevision(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  if (!rows || rows.length === 0) return null;

  const href = (lang: LanguageCode) =>
    buildSessionUrl({
      lessonId: readingSessionId(lang),
      mode: "learn",
      count: getStoredLearnCount(),
      origin: "reader",
      returnTo: "/reader/library",
    });

  if (lakeland) {
    return (
      <>
        <h2 className={`${styles.sectionTitle} ${styles.caps}`}>WORDS FROM READING</h2>
        <ul className={styles.rows}>
          {rows.map((row) => {
            const held = row.staged - row.ready;
            return (
              <li key={row.lang}>
                <Link href={href(row.lang)} className={styles.linkRow} data-lk-reading-queue={row.lang}>
                  <span className={styles.rowGlyph}><StagedIcon /></span>
                  <span className={styles.rowName}>
                    {row.ready} {row.ready === 1 ? "word" : "words"} to study
                    <span className={styles.rowNote}>Words leave this queue after review.</span>
                    {held > 0 ? (
                      <span className={styles.rowNote}>
                        {held} more {held === 1 ? "word is" : "words are"} waiting
                        for the course to cover {held === 1 ? "it" : "them"}.
                      </span>
                    ) : null}
                  </span>
                  <span className={styles.rowTag}>{row.lang}</span>
                  <ChevronIcon className={styles.chevron} />
                </Link>
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  return (
    <>
      <h2 className={`mt-7 ${SECTION_LABEL}`}>WORDS FROM READING</h2>
      <ul className="mt-2 flex flex-col gap-2.5">
        {rows.map((row) => {
          const held = row.staged - row.ready;
          return (
            <li key={row.lang}>
              <Link
                href={buildSessionUrl({
                  lessonId: readingSessionId(row.lang),
                  mode: "learn",
                  count: getStoredLearnCount(),
                  origin: "reader",
                  returnTo: "/reader/library",
                })}
                className={`block px-4 py-3.5 transition-colors ${CARD} hover:border-[color-mix(in_srgb,var(--color-accent)_40%,transparent)]`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="flex-1 text-[15px] font-black">
                    {row.ready} {row.ready === 1 ? "word" : "words"} to study
                  </span>
                  {/* Named even when there is only one row: a queue you can
                      study while the course sits in another language should
                      say which language it is. */}
                  <LanguageBadge lang={row.lang} />
                </div>
                <p className="mt-0.5 text-[11.5px] font-extrabold text-(--color-text-dim)">
                  Words leave this queue after review.
                </p>
                {held > 0 ? (
                  // Named rather than hidden. These are staged and kept -- the
                  // event is durable -- but they have no lesson placement, so
                  // no card can be built until the course covers them.
                  <p className="mt-2 text-[10.5px] font-bold text-(--color-text-faint)">
                    {held} more {held === 1 ? "word is" : "words are"} waiting
                    for the course to cover {held === 1 ? "it" : "them"}.
                  </p>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}
