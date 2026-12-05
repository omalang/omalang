"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  getStoredLanguage,
  LANGUAGE_NAMES,
  loadIndex,
  type LanguageCode,
} from "@/lib/content";
import { appendMarkUnknown } from "@/lib/events";
import { invalidate, knownMarkedSet } from "@/lib/scheduler";
import { TargetText } from "@/components/TargetText";
import styles from "@/components/ForestUtility.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";

interface KnownTerm {
  nid: string;
  lemma: string;
}

export default function KnownWordsPage() {
  const nextBuild = useNextBuild();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [terms, setTerms] = useState<KnownTerm[] | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());

  useEffect(() => setLang(getStoredLanguage()), []);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    Promise.all([knownMarkedSet(), loadIndex(lang)])
      .then(([known, index]) => {
        if (cancelled) return;
        // Course order, never alphabetical: a word
        // sits where the course first teaches it; unknown ids go last.
        const lemmaByNid = new Map<string, string>();
        const courseRankByNid = new Map<string, number>();
        for (const lesson of [
          ...index.lessons,
          ...(index.bonus ?? []),
          ...(index.supplemental ?? []),
        ]) {
          for (const [nid, lemma] of lesson.m) {
            if (!lemmaByNid.has(nid)) {
              lemmaByNid.set(nid, lemma);
              courseRankByNid.set(nid, courseRankByNid.size);
            }
          }
        }
        setTerms(
          [...known]
            .map((nid) => ({ nid, lemma: lemmaByNid.get(nid) ?? nid }))
            .sort(
              (a, b) =>
                (courseRankByNid.get(a.nid) ?? Number.MAX_SAFE_INTEGER) -
                (courseRankByNid.get(b.nid) ?? Number.MAX_SAFE_INTEGER)
            )
        );
      })
      .catch(() => {
        if (!cancelled) setTerms([]);
      });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  const removeMark = useCallback(
    (nid: string) => {
      if (!lang) return;
      setPending((previous) => new Set(previous).add(nid));
      void appendMarkUnknown({ concept: nid, lang })
        .then(() => {
          invalidate();
          setTerms((previous) =>
            previous?.filter((term) => term.nid !== nid) ?? previous
          );
        })
        .finally(() => {
          setPending((previous) => {
            const next = new Set(previous);
            next.delete(nid);
            return next;
          });
        });
    },
    [lang]
  );

  if (!lang) return null;

  // The Lakeland look (next build): a page behind Settings, on the surface;
  // the marked words as quiet rows, each with its Remove mark. The same list,
  // order and action.
  if (nextBuild) {
    return (
      <main className={`${lk.page} ${lk.surface}`} data-lk-screen="known-words">
        <div className={lk.column}>
          <Link href="/settings" aria-label="Back to Settings" className={lk.back}>
            <BackChevron />
          </Link>
          <h1 className={lk.title}>Already knew</h1>
          {terms !== null && (
            <p className={lk.lead}>
              {terms.length} marked in {LANGUAGE_NAMES[lang]}
            </p>
          )}

          {terms === null ? (
            <p className={lk.lead} role="status">
              Loading…
            </p>
          ) : terms.length === 0 ? (
            <p className={lk.lead}>
              No words are marked as already known.
            </p>
          ) : (
            <>
              <p className={`${lk.lead} ${lk.leadGap}`}>
                Remove a mark to return a word to its ordinary learning history.
              </p>
              <ul className={lk.list}>
                {terms.map((term) => (
                  <li key={term.nid} className={lk.item}>
                    <TargetText
                      lang={lang}
                      text={term.lemma}
                      className={lk.word}
                    />
                    <button
                      type="button"
                      disabled={pending.has(term.nid)}
                      onClick={() => removeMark(term.nid)}
                      className={lk.textAction}
                    >
                      {pending.has(term.nid) ? "Removing…" : "Remove mark"}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className={[styles.page, styles.knownWordsPage].join(" ")}>
      <header className={styles.header}>
        <Link
          href="/settings"
          aria-label="Back to Settings"
          className={styles.backLink}
        >
          ←
        </Link>
        <div className={styles.headerCopy}>
          <h1 className={styles.pageTitle}>Already knew</h1>
          {terms !== null && (
            <p className={styles.meta}>
              {terms.length} marked in {LANGUAGE_NAMES[lang]}
            </p>
          )}
        </div>
      </header>

      {terms === null ? (
        <p className={styles.loading} role="status">
          Loading…
        </p>
      ) : terms.length === 0 ? (
        <p className={styles.emptyState}>
          No words are marked as already known.
        </p>
      ) : (
        <div className={styles.content}>
          <p className={styles.helper}>
            Remove a mark to return a word to its ordinary learning history.
          </p>
          <ul className={styles.wordList}>
            {terms.map((term) => (
              <li key={term.nid} className={styles.wordRow}>
                <TargetText
                  lang={lang}
                  text={term.lemma}
                  className={styles.word}
                />
                <button
                  type="button"
                  disabled={pending.has(term.nid)}
                  onClick={() => removeMark(term.nid)}
                  className={styles.removeButton}
                >
                  {pending.has(term.nid) ? "Removing…" : "Remove mark"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </main>
  );
}
