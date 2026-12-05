"use client";

import type { LanguageCode } from "@/lib/content";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import { CompletionReturnLink } from "./CompletionReturnLink";
import styles from "./ClozeLakeland.module.css";

/** Sentences per set. */
export const CLOZE_SET_SIZE = 10;

/**
 * The set's count, for the header and the summary alike: the sentences worked
 * through, out of the set's ten (Paja 513). Finishing a set early ends it; it
 * never fills it, so two sentences then "Finish this set now" read 2/10.
 */
export function clozeSetProgress(practiced: number): { completed: number; total: number } {
  const completed = Number.isFinite(practiced) ? Math.min(CLOZE_SET_SIZE, Math.max(0, Math.floor(practiced))) : 0;
  return { completed, total: CLOZE_SET_SIZE };
}

/** One sentence the learner worked through, with its answer filled in. */
export interface PracticedSentence {
  readonly key: string;
  readonly before: string;
  readonly answer: string;
  readonly after: string;
  readonly english: string | null;
  readonly correct: boolean;
  readonly softMiss?: boolean;
}

/**
 * The end of a set of sentences (calm pace): the sentences just worked
 * through, each completed with its answer, then Another set or Done side by
 * side. Also the end of practice when no more sentences are ready.
 *
 * The next build (`lakeland`) draws it on the study surface in the session
 * end's order: the title and counts, the sentences in Source Serif 4 with
 * their answers underlined, and the actions pinned at the thumb. Its heading
 * is an h2 there, under the page's h1.
 */
export function ClozeSetSummary({
  language,
  practiced,
  poolDone,
  onAnotherSet,
  target,
  lakeland = false,
}: {
  language: LanguageCode;
  practiced: readonly PracticedSentence[];
  /** No more sentences are ready: no "Another set". */
  poolDone: boolean;
  onAnotherSet: () => void;
  target: SessionReturnTarget;
  lakeland?: boolean;
}) {
  const missed = practiced.filter(({ correct, softMiss }) => !correct && !softMiss).length;
  const { completed } = clozeSetProgress(practiced.length);
  const lk = lakeland;
  const title = poolDone ? "Sentence practice complete" : "Set complete";
  return (
    <section data-settled="cloze-done" className={lk ? styles.summary : "flex flex-col gap-5 rounded-[28px] border border-(--color-border) bg-(--color-surface) px-5 py-7 sm:px-7"}>
      <div className={lk ? undefined : "text-center"}>
        {lk ? (
          <h2 className={styles.summaryTitle}>{title}</h2>
        ) : (
          <h1 className="font-(family-name:--font-display) text-2xl font-extrabold">
            {title}
          </h1>
        )}
        <p className={lk ? styles.summarySub : "mt-2 text-sm font-semibold text-(--color-text-dim)"}>
          {completed} {completed === 1 ? "sentence" : "sentences"}
          {missed > 0 ? ` · ${missed} to look at again` : ""}
        </p>
      </div>
      {practiced.length > 0 && (
        <ol className={lk ? styles.list : "flex flex-col gap-3 text-left"}>
          {practiced.map((item) => (
            <li key={item.key} className={lk ? styles.row : "border-b border-(--color-border-hairline) pb-3 last:border-b-0 last:pb-0"}>
              <p lang={language} className={lk ? `target-text ${styles.rowSentence}` : "target-text text-lg leading-snug"}>
                {item.before}
                <strong className={lk ? styles.rowAnswer : `font-extrabold ${item.correct || item.softMiss ? "text-(--color-text)" : "text-(--color-grade-again)"}`}>
                  {item.answer}
                </strong>
                {item.after}
              </p>
              {item.english && (
                <p lang="en" className={lk ? styles.rowEnglish : "mt-0.5 text-sm text-(--color-text-dim)"}>{item.english}</p>
              )}
              {!item.correct && !item.softMiss && (
                <p className={lk ? styles.rowNote : "mt-0.5 text-xs font-bold text-(--color-text-faint)"}>Comes back soon</p>
              )}
            </li>
          ))}
        </ol>
      )}
      <div className={lk ? styles.dock : `grid w-full gap-2 ${poolDone ? "grid-cols-1" : "grid-cols-2"}`}>
        {!poolDone && (
          <button
            type="button"
            onClick={onAnotherSet}
            className={lk ? styles.primary : "min-h-[52px] rounded-2xl px-3 text-sm font-extrabold text-(--color-on-accent)"}
            style={lk ? undefined : { background: "var(--color-accent-gradient)" }}
          >
            Another set
          </button>
        )}
        <CompletionReturnLink
          href={target.href}
          label={poolDone ? target.label : "Done"}
          className={lk
            // Once no sentence is ready, the way back is the only action: the primary.
            ? poolDone ? styles.primary : styles.secondary
            : "chunky-card inline-flex min-h-[52px] items-center justify-center rounded-2xl px-3 text-sm font-extrabold text-(--color-text)"}
        />
      </div>
    </section>
  );
}
