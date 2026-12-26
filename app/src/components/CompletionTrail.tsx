"use client";

import { useEffect, useState } from "react";
import { loadIndex, type LanguageCode } from "@/lib/content";
import { loadCourseStateSummary } from "@/lib/courseState";
import styles from "./CompletionTrail.module.css";
import { ProgressDetails } from "./ProgressExplain";
import { UkrainianTextRuns } from "./UkrainianTextRuns";

export interface TrailMoment {
  title: string;
  /** Known label count, not the gating count. */
  known: number;
  /** Learning label count. */
  learning: number;
  total: number;
  /** Earliest future review, ms from now; null when nothing is scheduled. */
  nextReviewIn: number | null;
}

/** "about 12 min", "about 3 h", "tomorrow", "in 4 days". */
export function reviewWhen(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return "in about " + minutes + " min";
  const hours = Math.round(minutes / 60);
  if (hours < 20) return "in about " + hours + " h";
  const days = Math.round(hours / 24);
  return days <= 1 ? "tomorrow" : "in " + days + " days";
}

/**
 * The completion's last beat before the next step (elevate): a few steps of
 * trail, the lantern walking from the last clearing to this lesson, whose ring
 * fills to the words known, and when the next review is due. Reads the course
 * state the session already built (cached); nothing is fetched for it.
 * Transform/opacity motion only; still under reduced motion.
 */
export function CompletionTrail({ language, lessonId }: { language: LanguageCode; lessonId: string }) {
  const [moment, setMoment] = useState<TrailMoment | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadIndex(language), loadCourseStateSummary(language)])
      .then(([index, summary]) => {
        if (cancelled) return;
        const meta = [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])].find((lesson) => lesson.id === lessonId);
        const state = summary.byLesson.get(lessonId);
        if (!meta || !state) return;
        const now = Date.now();
        let next: number | null = null;
        for (const card of summary.schedulerByNid.values()) {
          if (card.dueAt !== null && card.dueAt > now && (next === null || card.dueAt < next)) next = card.dueAt;
        }
        setMoment({ title: meta.title, known: state.labelCounts.known, learning: state.labelCounts.learning, total: state.activeWordCount, nextReviewIn: next === null ? null : next - now });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [language, lessonId]);

  if (!moment) return <div className={styles.placeholder} aria-hidden="true" />;
  return <CompletionTrailView moment={moment} language={language} />;
}

export function CompletionTrailView({ moment, language }: { moment: TrailMoment; language?: LanguageCode }) {
  const progress = moment.total ? Math.min(1, moment.known / moment.total) : 0;
  const ring = 2 * Math.PI * 21;
  return (
    <figure className={styles.trail} aria-label={moment.title + ": " + moment.known + " of " + moment.total + " known"}>
      <svg viewBox="0 0 280 132" className={styles.scene} aria-hidden="true">
        <path d="M22 122 C 70 120, 70 92, 100 88 S 160 70, 178 54 S 236 22, 262 16" className={styles.path} />
        <path d="M22 122 C 70 120, 70 92, 100 88 S 160 70, 178 54 S 236 22, 262 16" className={styles.dashes} />
        <circle cx="100" cy="88" r="11" className={styles.nodeDone} />
        <path d="m95 88 4 4 7-8" className={styles.tick} />
        <circle cx="262" cy="16" r="8" className={styles.nodeNext} />
        <circle cx="178" cy="54" r="16" className={styles.nodeHere} />
        <circle cx="178" cy="54" r="21" className={styles.ringTrack} />
        <circle
          cx="178" cy="54" r="21" className={styles.ring}
          style={{ strokeDasharray: ring, ["--ring" as string]: ring, ["--ring-end" as string]: ring * (1 - progress) }}
          transform="rotate(-90 178 54)"
        />
        <g className={styles.lantern}>
          <circle cx="100" cy="88" r="22" className={styles.lanternGlow} />
          <circle cx="100" cy="88" r="5" className={styles.lanternCore} />
        </g>
      </svg>
      <figcaption className={styles.caption}>
        <b><UkrainianTextRuns text={moment.title} language={language} /></b>
        <span>{moment.known} of {moment.total} known</span>
        <span>{moment.learning} learning</span>
        {moment.nextReviewIn !== null && <span className={styles.next}>Next review {reviewWhen(moment.nextReviewIn)}</span>}
        <ProgressDetails className={styles.next} />
      </figcaption>
    </figure>
  );
}
