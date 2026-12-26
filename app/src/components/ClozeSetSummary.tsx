"use client";

import type { LanguageCode } from "@/lib/content";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import { CompletionReturnLink } from "./CompletionReturnLink";
import { Scene } from "./scene/Scene";
import setEnd from "./SetEndView.module.css";
import styles from "./ClozeLakeland.module.css";

/** Sentences per set. */
export const CLOZE_SET_SIZE = 10;

/**
 * The set's count, for the header and the summary alike: the sentences worked
 * through, out of the set's ten. Finishing a set early ends it; it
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
  readonly correct: boolean;
  readonly softMiss?: boolean;
}

/**
 * The end of a set of sentences (calm pace): the sentences just worked
 * through, each completed with its answer, then Another set or Done side by
 * side. Also the end of practice when no more sentences are ready.
 *
 * The next build (`lakeland`) draws it as the end of a set of words
 * (SetEndView): the picture band, the title and counts, the sentences on the
 * look's card with their answers underlined, and the actions in sight at the
 * bottom. Its heading is an h2 there, under the page's h1.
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
  const title = poolDone ? "Sentence practice complete" : "Set complete";
  const count = (
    <>
      {completed} {completed === 1 ? "sentence" : "sentences"}
      {missed > 0 ? ` · ${missed} to look at again` : ""}
    </>
  );
  if (lakeland) {
    return (
      <section data-settled="cloze-done" className={styles.summary}>
        <div className={setEnd.column}>
          <Scene place="session-end" form="end" className={setEnd.band} />
          <div className={styles.endHead}>
            <h2 className={setEnd.title}>{title}</h2>
            <p className={styles.summarySub}>{count}</p>
          </div>
          {practiced.length > 0 && (
            <ol className={styles.list} data-look-list="">
              {practiced.map((item) => (
                <li key={item.key} className={styles.row}>
                  <p lang={language} className={`target-text ${styles.rowSentence}`}>
                    {item.before}
                    <strong className={styles.rowAnswer}>{item.answer}</strong>
                    {item.after}
                  </p>
                  {!item.correct && !item.softMiss && <p className={styles.rowNote}>Comes back soon</p>}
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className={setEnd.dock}>
          <div className={styles.endActions}>
            {!poolDone && (
              <button type="button" onClick={onAnotherSet} data-look-action="main" className={styles.primary}>
                Another set
              </button>
            )}
            {/* Once no sentence is ready, the way back is the only action: the main one. */}
            <CompletionReturnLink
              href={target.href}
              label={poolDone ? target.label : "Done"}
              className={poolDone ? styles.wayBack : `${styles.wayBack} ${styles.wayBackSecond}`}
            />
          </div>
        </div>
      </section>
    );
  }
  return (
    <section data-settled="cloze-done" className="flex flex-col gap-5 rounded-[28px] border border-(--color-border) bg-(--color-surface) px-5 py-7 sm:px-7">
      <div className="text-center">
        <h1 className="font-(family-name:--font-display) text-2xl font-extrabold">
          {title}
        </h1>
        <p className="mt-2 text-sm font-semibold text-(--color-text-dim)">
          {count}
        </p>
      </div>
      {practiced.length > 0 && (
        <ol className="flex flex-col gap-3 text-left">
          {practiced.map((item) => (
            <li key={item.key} className="border-b border-(--color-border-hairline) pb-3 last:border-b-0 last:pb-0">
              <p lang={language} className="target-text text-lg leading-snug">
                {item.before}
                <strong className={`font-extrabold ${item.correct || item.softMiss ? "text-(--color-text)" : "text-(--color-grade-again)"}`}>
                  {item.answer}
                </strong>
                {item.after}
              </p>
              {!item.correct && !item.softMiss && (
                <p className="mt-0.5 text-xs font-bold text-(--color-text-faint)">Comes back soon</p>
              )}
            </li>
          ))}
        </ol>
      )}
      <div className={`grid w-full gap-2 ${poolDone ? "grid-cols-1" : "grid-cols-2"}`}>
        {!poolDone && (
          <button
            type="button"
            onClick={onAnotherSet}
            className="min-h-[52px] rounded-2xl px-3 text-sm font-extrabold text-(--color-on-accent)"
            style={{ background: "var(--color-accent-gradient)" }}
          >
            Another set
          </button>
        )}
        <CompletionReturnLink
          href={target.href}
          label={poolDone ? target.label : "Done"}
          className="chunky-card inline-flex min-h-[52px] items-center justify-center rounded-2xl px-3 text-sm font-extrabold text-(--color-text)"
        />
      </div>
    </section>
  );
}
