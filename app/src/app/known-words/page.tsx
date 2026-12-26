"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  getStoredLanguage,
  LANGUAGE_NAMES,
  loadIndex,
  shownQuestion,
  type LanguageCode,
} from "@/lib/content";
import { appendMarkUnknown } from "@/lib/events";
import { REMOVE_MARK_FAILED } from "@/lib/learnerTerms";
import { markedWords, type MarkedWord } from "@/lib/markedWords";
import { showToast } from "@/lib/toast";
import { invalidate, knownMarkedSet } from "@/lib/scheduler";
import { LoadFailedCard } from "@/components/NoticeCard";
import { TargetText } from "@/components/TargetText";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";

export default function KnownWordsPage() {
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [terms, setTerms] = useState<MarkedWord[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<Set<string>>(new Set());

  useEffect(() => setLang(getStoredLanguage()), []);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    Promise.all([knownMarkedSet(lang), loadIndex(lang)])
      .then(([known, index]) => {
        if (cancelled) return;
        setTerms(markedWords(known, index));
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        console.warn("load-failed", reason);
        setReadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [lang, attempt]);

  const retry = useCallback(() => {
    setReadFailed(false);
    setAttempt((n) => n + 1);
  }, []);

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
        .catch(() => {
          showToast({ message: REMOVE_MARK_FAILED });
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
  return (
    <main className={`${lk.page} ${lk.surface}`} data-lk-screen="known-words">
      <div className={lk.column}>
        <Link href="/settings" aria-label="Back to Settings" className={lk.back}>
          <BackChevron />
          Settings
        </Link>
        <h1 className={lk.title}>Already knew</h1>
        {terms !== null && (
          <p className={lk.lead}>
            {terms.length} marked in {LANGUAGE_NAMES[lang]}
          </p>
        )}

        {terms === null && readFailed ? (
          <LoadFailedCard what="the list" data-read-state="failed" onRetry={retry} />
        ) : terms === null ? (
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
            <ul className={lk.list} data-look-list="">
              {terms.map((term) => (
                <li key={term.nid} className={lk.item}>
                  <TargetText
                    lang={lang}
                    text={shownQuestion(term.lemma, { language: lang, id: term.nid, bare: term.lemma })}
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
