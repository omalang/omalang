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
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { CARD, LanguageBadge, SECTION_LABEL } from "@/components/reader/ReaderChrome";
import { ChevronIcon, StagedIcon } from "@/components/reader/lakelandIcons";
import styles from "@/components/reader/LakelandReader.module.css";
import { deriveCustomList } from "@/lib/customLesson";
import { learnNowCounts, learnNowLaunch, learnNowHref, type LearnNowLaunch } from "@/lib/learnNowLaunch";
import { PRACTICE_NOTE, practiseWordsCopy, wordsCopy } from "@/lib/learnerTerms";
import { subscribeDerivationRevision } from "@/lib/scheduler";
import {
  PRODUCT_LANGUAGES,
  loadIndex,
  getStoredLearnCount,
  type LanguageCode,
} from "@/lib/content";

interface Row {
  lang: LanguageCode;
  held: number;
  launch: LearnNowLaunch | null;
}

/**
 * `lakeland`: the next build's hub draws the queue as Home's quiet rows, with
 * the same words, counts and destination (LakelandReaderLibrary).
 */
export function ReadingQueueCard({ lakeland = false }: { lakeland?: boolean } = {}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const busy = useRef(false);
  const mounted = useRef(false);
  const router = useRouter();
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;

    let latest = 0;
    const refresh = async () => {
      const request = ++latest;
      // Keep healthy languages visible even if another queue or index fails.
      const counted = await Promise.allSettled(
        PRODUCT_LANGUAGES.map(async (lang) => {
          const staged = await deriveCustomList({ source: "reader", lang });
          if (!staged.length) return null;
          const counts = await learnNowCounts(await loadIndex(lang), "reader");
          const launch = learnNowLaunch(counts, getStoredLearnCount());
          return launch || counts.held ? { lang, held: counts.held, launch } : null;
        })
      );
      if (cancelled || request !== latest) return;
      setRows(counted.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []));
      setFailed(counted.some(result => result.status === "rejected"));
    };

    void refresh();
    // Studying a word empties it out of the queue, so the count is stale the
    // moment a session ends. Without this the card only corrected itself on a
    // full page load, which a client-side navigation is not.
    const unsubscribe = subscribeDerivationRevision(refresh);
    return () => {
      mounted.current = false;
      cancelled = true;
      unsubscribe();
    };
  }, [revision]);

  if (!failed && rows.length === 0) return null;

  const href = (launch: LearnNowLaunch, lang: LanguageCode) =>
    learnNowHref(launch, { lang, source: "reader", origin: "reader", returnTo: "/reader/library" });

  async function open(event: MouseEvent, lang: LanguageCode) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    try {
      const counts = await learnNowCounts(await loadIndex(lang), "reader", { exact: true });
      if (!mounted.current) return;
      const launch = learnNowLaunch(counts, getStoredLearnCount());
      if (launch) router.push(href(launch, lang));
      else setRevision(n => n + 1);
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      busy.current = false;
    }
  }

  return (
    <>
      <h2 className={lakeland ? `${styles.sectionTitle} ${styles.caps}` : `mt-7 ${SECTION_LABEL}`}>WORDS FROM READING</h2>
      {failed && (
        <div role="alert" className="flex items-center justify-between gap-3 text-sm">
          Couldn’t load all your words from reading.
          <button type="button" className="min-h-11 px-2 font-bold underline" onClick={() => setRevision(n => n + 1)}>Retry</button>
        </div>
      )}
      {rows.length > 0 && <ul className={lakeland ? styles.rows : "mt-2 flex flex-col gap-2.5"} data-look-list={lakeland ? "" : undefined}>
        {rows.map(({ lang, launch, held }) => {
          const note = lakeland ? styles.rowNote : "block mt-0.5 text-[11.5px] font-extrabold text-(--color-text-dim)";
          const className = lakeland ? styles.linkRow : `flex items-center gap-2 px-4 py-3.5 ${CARD}`;
          const content = (
            <>
              {lakeland && <span className={styles.rowGlyph}><StagedIcon /></span>}
              <span className={lakeland ? styles.rowName : "flex-1 text-[15px] font-black"}>
                {launch && (
                  <>
                    {launch.mode === "practice" ? practiseWordsCopy(launch.shown)
                      : wordsCopy(launch.shown) + (launch.mode === "review" ? " to review" : " to study")}
                    <span className={note}>{launch.mode === "practice" ? PRACTICE_NOTE : "Words leave this queue after review."}</span>
                  </>
                )}
                {held > 0 && (
                  <span className={note}>
                    {held} more {held === 1 ? "word is" : "words are"} waiting for the course to cover {held === 1 ? "it" : "them"}.
                  </span>
                )}
              </span>
              {lakeland ? <span className={styles.rowTag}>{lang}</span> : <LanguageBadge lang={lang} />}
              {lakeland && launch && <ChevronIcon className={styles.chevron} />}
            </>
          );
          return (
            <li key={lang}>
              {launch ? (
                <Link href={href(launch, lang)} onClick={event => void open(event, lang)}
                  className={className} data-lk-reading-queue={lang}>{content}</Link>
              ) : <div className={className}>{content}</div>}
            </li>
          );
        })}
      </ul>}
    </>
  );
}
