"use client";

/**
 * In non-guided mode the Grammar page lists each Pattern of the
 * Guided pack with where it stands, its reference page always, and "Practise"
 * once its cards are learned and the course admits its host lesson
 * (`gatePatternPlays`; a Pattern the course does not admit shows why, with no
 * play link). It reads (`loadNonGuidedPatterns`) and writes nothing; the play
 * is a session launch (`patternPlayHref`).
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { getStoredLanguage, shownQuestion } from "@/lib/content";
import { useCourseGating, useLearningMode } from "@/lib/courseGatingState";
import { plainYou } from "@/lib/displayGloss";
import { courseSessionGating } from "@/lib/learningMode";
import { loadNonGuidedPatterns } from "@/lib/nonGuidedGrammarLoad";
import { gatePatternPlays, type GatedPattern } from "@/lib/nonGuidedPatternGate";
import type { NonGuidedPattern, NonGuidedPatternState } from "@/lib/nonGuidedGrammar";
import styles from "./ForestGrammar.module.css";

const STATE_LABELS: Record<NonGuidedPatternState, string> = {
  learned: "Learned",
  met: "Started",
  available: "Ready",
  waiting: "Waiting for words",
};

function wordsToLearn(count: number): string {
  return `${count} ${count === 1 ? "word" : "words"} to learn first`;
}

/** Where a Pattern stands; a started one that still waits for words says so, since it has no play link. */
function statusText(entry: GatedPattern): string {
  if (entry.closedLine) return entry.closedLine;
  if (entry.state === "waiting") return wordsToLearn(entry.cardsLeft);
  if (entry.state === "met" && entry.cardsLeft > 0) return `${STATE_LABELS.met} (${wordsToLearn(entry.cardsLeft)})`;
  return STATE_LABELS[entry.state];
}

export function NonGuidedPatternsView({ entries, language }: { entries: readonly GatedPattern[]; language?: string }) {
  if (entries.length === 0) return null;
  const lang = language ?? getStoredLanguage();
  const title = (entry: GatedPattern) => shownQuestion(plainYou(entry.title), { language: lang, id: entry.pointId, line: 1 });
  return (
    <section data-non-guided-patterns="" className={styles.section} aria-labelledby="grammar-patterns-title">
      <p className={styles.sectionTitle}>Patterns</p>
      <h2 id="grammar-patterns-title" className={styles.conceptTitle}>
        Patterns ({entries.length})
      </h2>
      <ul className={styles.conceptList}>
        {entries.map((entry) => (
          <li key={entry.pointId} data-pattern={entry.pointId} data-state={entry.state} {...(entry.closedLine ? { "data-pattern-closed": "" } : {})} className={styles.concept}>
            <div className={styles.conceptHeader}>
              <span>{title(entry)}</span>
              <span className={styles.status}>{statusText(entry)}</span>
            </div>
            <div className={styles.conceptActions}>
              {entry.referenceHref && (
                <Link className={styles.textAction} href={entry.referenceHref} data-pattern-reference="">
                  Reference
                </Link>
              )}
              {entry.playHref && (
                <Link className={styles.textAction} href={entry.playHref} data-pattern-play="">
                  {entry.state === "learned" ? "Review" : entry.state === "met" ? "Continue" : "Practise"}
                </Link>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The section: nothing until the list is read, and nothing where it does not apply. */
export function NonGuidedPatterns() {
  const [language] = useState(() => getStoredLanguage());
  const [entries, setEntries] = useState<NonGuidedPattern[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadNonGuidedPatterns(language).then((loaded) => {
      if (!cancelled) setEntries(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [language]);
  // The course is read the way the session gate reads it, and only where there is a list to gate.
  const gating = courseSessionGating(language, useLearningMode(language));
  const { state, error } = useCourseGating(entries && entries.length > 0 ? gating.lang : null, gating.owner);
  const shown = useMemo(() => (entries ? gatePatternPlays(entries, { state, failed: error }) : null), [entries, state, error]);
  return shown ? <NonGuidedPatternsView entries={shown} language={language} /> : null;
}
