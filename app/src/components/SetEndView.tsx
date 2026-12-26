"use client";

/**
 * The end of a set in a lesson: a small version of the lesson's end, so the two belong together. A low
 * picture band, the lesson's name, the heading, what was learned, the lesson's meter and the two actions, which stay in
 * sight at the bottom while a long list scrolls under them. Part of the LakelandSteps chunk.
 */
import { useRef, type ReactNode, type Ref } from "react";
import type { LanguageCode } from "@/lib/content";
import { introducedCopy } from "@/lib/learnerTerms";
import { SessionStageBar } from "@/components/SessionStageBar";
import { UnlockEmblem } from "@/components/lakeland/UnlockEmblem";
import { Scene } from "@/components/scene/Scene";
import type { SetEnd } from "@/components/setEnd";
import { ProgressMeter } from "@/components/ui/ProgressMeter";
import { UkrainianTextRuns } from "@/components/UkrainianTextRuns";
import { useStackedRows } from "@/components/useStackedRows";
import lk from "./LakelandLesson.module.css";
import s from "./LakelandSteps.module.css";
import styles from "./SetEndView.module.css";

export interface SetEndViewProps {
  exit?: ReactNode;
  progress: ReactNode;
  set: SetEnd;
  language: LanguageCode;
  titleRef: Ref<HTMLHeadingElement>;
  /** A move that could not be saved. */
  alertLine: string | null;
  /** The two buttons. */
  actions: ReactNode;
}

/** A grammar card's text with Home's grammar sign after its last word; a screen reader hears "grammar". */
function GrammarText({ text }: { text: string }) {
  const lastWord = text.lastIndexOf(" ") + 1;
  return (
    <>
      {text.slice(0, lastWord)}
      <span className={styles.grammar}>
        {text.slice(lastWord)}
        <UnlockEmblem kind="grammar" silhouette={false} className={styles.grammarSign} />
      </span>{" "}
      <span className="sr-only" lang="en">grammar</span>
    </>
  );
}

export function SetEndView({ exit, progress, set, language, titleRef, alertLine, actions }: SetEndViewProps) {
  const card = useRef<HTMLElement>(null);
  useStackedRows(card);
  const left = set.total - set.introduced;
  return (
    <main className={lk.page} data-lk-page="sitting-end" data-settled="session-state">
      <header className={lk.head}>
        <SessionStageBar lakeland exit={exit} progress={progress} />
      </header>
      <div className={styles.column}>
        <Scene place="session-end" form="end" className={styles.band} />
        <p className={styles.lesson}><UkrainianTextRuns text={set.title} language={language} /></p>
        <h1 ref={titleRef} tabIndex={-1} className={styles.title}>
          {set.heading}
        </h1>
        {alertLine && <p role="alert" className={s.alert}>{alertLine}</p>}
        {set.learned.length > 0 && (
          <section ref={card} aria-labelledby="set-end-learned" className={styles.card} data-lk-set-words="">
            <h2 id="set-end-learned" className={styles.legend}>Just learned</h2>
            <ul className={styles.list}>
              {set.learned.map((row) => (
                <li key={row.key} className={styles.row} data-lk-word-row="">
                  <span lang={language} className={styles.word}>
                    {row.grammar ? <GrammarText text={row.target} /> : row.target}
                  </span>
                  <span className={styles.meaning}><span className={styles.gloss}>{row.meaning}</span></span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {set.total > 0 && (
          <div className={styles.lessonProgress} data-lk-set-lesson="">
            <p className={styles.count}>
              <span>{introducedCopy(set.introduced, set.total)}</span>
              {left > 0 && <b>{left} to go</b>}
            </p>
            <ProgressMeter value={set.introduced} total={set.total} className={styles.meter} />
          </div>
        )}
      </div>
      <div className={`${s.dock} ${styles.dock}`}>{actions}</div>
    </main>
  );
}
