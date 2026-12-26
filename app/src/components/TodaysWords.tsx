"use client";

import { useEffect, useState } from "react";
import type { LessonMember } from "@/lib/content";
import { shownQuestion } from "@/lib/content";
import { isClozeReviewEvent, loadEventLog } from "@/lib/events";
import { asStored, plainSenses } from "@/lib/displayGloss";
import { MEANING_UNAVAILABLE, recapGloss, recapGlosses } from "@/lib/learnerGloss";
import { filterReported, knownMarkedSet } from "@/lib/scheduler";

/** Rows shown before "Show all" in a long review list. */
const REVIEWED_PREVIEW = 8;

/** The words among these that a report has taken out of the lessons. */
export async function reportedWords(members: LessonMember[], language: string): Promise<ReadonlySet<string>> {
  const kept = new Set((await filterReported(members, language)).map(({ nid }) => nid));
  return new Set(members.flatMap(({ nid }) => (kept.has(nid) ? [] : [nid])));
}

export async function againNids(
  language: string, reviewNids: ReadonlySet<string>, since?: number | null,
): Promise<Set<string>> {
  const failed = new Set<string>();
  if (since == null || !Number.isFinite(since) || !reviewNids.size) return failed;
  for (const event of (await loadEventLog()).reviews) {
    if (event.rating === 1 && event.lang === language && !isClozeReviewEvent(event) &&
        reviewNids.has(event.concept) && Date.parse(event.ts) >= since - 1_000) {
      failed.add(event.concept);
    }
  }
  return failed;
}

export interface TodaysWordsProps {
  language: string;
  newWords?: readonly LessonMember[];
  reviewWords?: readonly LessonMember[];
  since?: number | null;
  /** The example under the heading comes only from words the list shows, once the reports are read (a Guided lesson's end). */
  listedExample?: boolean;
}

/** A session's words as its end lists them, grouped. */
export interface TodaysWordsView {
  /** Answered Again in this session: listed first. */
  readonly again: readonly LessonMember[];
  readonly fresh: readonly LessonMember[];
  /** The reports are read: no reported word is among these any more. */
  readonly checked: boolean;
  /** The rest of what was reviewed, as far as it is shown (see showAll). */
  readonly reviewed: readonly LessonMember[];
  readonly reviewedTotal: number;
  /** More than one group, so each gets a title. */
  readonly titled: boolean;
  /** New words the learner marked "already knew". */
  readonly knew: ReadonlySet<string>;
  /** A long review list is cut at REVIEWED_PREVIEW until "Show all". */
  readonly more: boolean;
  readonly showAll: () => void;
  /**
   * Each word's meaning as its study card showed it,
   * with its sense label only where two words in the list would read the same.
   */
  readonly gloss: (member: LessonMember) => string;
}

/**
 * "Today's words":
 * every session ends by showing what happened, word by word. New words with
 * their meaning; in reviews, the ones answered Again come first, then the
 * rest of what was reviewed. Null for a session without words.
 *
 * Again words are read from this session's own review events (rating 1 since
 * `since`), so a Daily session, whose review outcomes are folded away by the
 * time it completes, lists them too. A word reported during the session left
 * it, so it is not listed: the meaning the learner flagged is not shown back.
 */
export function useTodaysWords({
  language,
  newWords = [],
  reviewWords = [],
  since = null,
}: TodaysWordsProps): TodaysWordsView | null {
  const [knew, setKnew] = useState<ReadonlySet<string>>(() => new Set());
  const [again, setAgain] = useState<ReadonlySet<string>>(() => new Set());
  const [reported, setReported] = useState<ReadonlySet<string>>(() => new Set());
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const newKey = newWords.map(({ nid }) => nid).join(",");
  const reviewKey = reviewWords.map(({ nid }) => nid).join(",");

  const listKey = `${language}|${newKey}|${reviewKey}`;

  useEffect(() => {
    if (!newKey && !reviewKey) return;
    let live = true;
    const newNids = newKey ? newKey.split(",") : [];
    const reviewNids = new Set(reviewKey ? reviewKey.split(",") : []);
    const members = [...newWords, ...reviewWords];
    void (async () => {
      const marked = newNids.length ? await knownMarkedSet(language) : new Set<string>();
      const failed = await againNids(language, reviewNids, since);
      const left = await reportedWords(members, language);
      if (!live) return;
      setKnew(new Set(newNids.filter((nid) => marked.has(nid))));
      setAgain(failed);
      setReported(left);
      setCheckedKey(listKey);
    })().catch(() => undefined);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the keys stand for the word lists
  }, [newKey, reviewKey, since, language]);

  const shownNew = newWords.filter(({ nid }) => !reported.has(nid));
  const shownReview = reviewWords.filter(({ nid }) => !reported.has(nid));
  if (shownNew.length + shownReview.length === 0) return null;
  const againWords = shownReview.filter(({ nid }) => again.has(nid));
  const restReviewed = shownReview.filter(({ nid }) => !again.has(nid));
  const glosses = asStored(() => recapGlosses([...againWords, ...shownNew, ...restReviewed]));
  return {
    again: againWords,
    fresh: shownNew,
    checked: checkedKey === listKey,
    reviewed: showAll ? restReviewed : restReviewed.slice(0, REVIEWED_PREVIEW),
    reviewedTotal: restReviewed.length,
    titled: [againWords.length, shownNew.length, restReviewed.length].filter(Boolean).length > 1,
    knew,
    more: !showAll && restReviewed.length > REVIEWED_PREVIEW,
    showAll: () => setShowAll(true),
    gloss: (member) => {
      const shown = plainSenses(glosses.get(member.nid) ?? recapGloss(member));
      return shown === MEANING_UNAVAILABLE ? shown
        : shownQuestion(shown, { language, id: member.nid, bare: member.target, line: 1 });
    },
  };
}

export function TodaysWords(props: TodaysWordsProps) {
  const { language } = props;
  const view = useTodaysWords(props);
  if (!view) return null;
  const { again: againWords, fresh: shownNew, reviewed: shownReviewed, reviewedTotal, titled, knew, gloss } = view;

  return (
    <section aria-labelledby="todays-words-title" className="w-full text-left">
      <h2 id="todays-words-title" className="text-xs font-extrabold uppercase tracking-[0.12em] text-(--color-text-dim)">
        Today’s words
      </h2>
      {againWords.length > 0 && (
        <WordRows language={language} gloss={gloss} title={titled ? "To practise again" : null} words={againWords} />
      )}
      {shownNew.length > 0 && (
        <WordRows language={language} gloss={gloss} title={titled ? "New" : null} words={shownNew}
          note={(nid) => (knew.has(nid) ? "already knew" : null)} />
      )}
      {reviewedTotal > 0 && (
        <WordRows language={language} gloss={gloss} title={titled ? "Reviewed" : null} words={shownReviewed} />
      )}
      {view.more && (
        <button type="button" onClick={view.showAll}
          className="mt-1 min-h-[44px] text-sm font-bold text-(--color-text-dim) underline underline-offset-4">
          Show all {reviewedTotal} reviewed
        </button>
      )}
    </section>
  );
}

function WordRows({
  language,
  gloss,
  title,
  words,
  note,
}: {
  language: string;
  gloss: (member: LessonMember) => string;
  title: string | null;
  words: readonly LessonMember[];
  note?: (nid: string) => string | null;
}) {
  return (
    <>
      {title && <h3 className="mt-3 text-sm font-bold text-(--color-text-dim)">{title}</h3>}
      <ul className="mt-1 flex flex-col">
        {words.map((member) => {
          const extra = note?.(member.nid);
          return (
            <li key={member.nid} className="flex min-h-[40px] flex-wrap items-baseline gap-2 py-1.5">
              <span lang={language} className="shrink-0 text-lg font-extrabold text-(--color-text)">
                {shownQuestion(member.target, { language, id: member.nid, bare: member.target })}
              </span>
              <span aria-hidden="true" className="min-w-4 flex-1 self-center border-b border-dotted border-(--color-border-hairline)" />
              <span className="ml-auto min-w-[min(8rem,100%)] max-w-full text-right text-sm font-medium text-(--color-text-dim)">
                {gloss(member)}
                {extra && <span className="block text-xs text-(--color-text-faint)">{extra}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
