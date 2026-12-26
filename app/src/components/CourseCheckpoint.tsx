"use client";

/**
 * The optional page after Foundations lessons 50 and 100 (/lake?lesson=50):
 * how much the learner has learned in them, what they can do now, and links to
 * practice that all lead back here. Nothing waits for it, and all it writes is
 * the note on this device that it has been opened. It is not a lake's screen.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ToastDock } from "@/components/ToastDock";
import styles from "@/components/lakeMoment/LakeMoment.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import { getStoredLanguage, missedSessionId, shownQuestion, type LanguageCode, type LessonMeta } from "@/lib/content";
import { courseCheckpointHref, reachedCourseCheckpoint, writeSeenCheckpoint } from "@/lib/courseCheckpoint";
import { canDoLines, type CourseCheckpointAt } from "@/lib/courseCheckpointLines";
import { FOUNDATIONS_PATHWAY } from "@/lib/courseGating";
import { useCourseGating, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import { loadEventLog } from "@/lib/events";
import { keepsGrammarSeparate } from "@/lib/grammarSeparate";
import { FI964 } from "@/lib/guidedCheckedCard";
import { plainYou } from "@/lib/displayGloss";
import { guidedBuildEnabled } from "@/lib/guidedFlag";
import { GUIDED_LANGUAGES, guidedCourseLessonId, guidedPackForCourse, loadGuidedCoursePack } from "@/lib/guidedLessons";
import { PRACTICE_NOTE, wordsCopy } from "@/lib/learnerTerms";
import { getStoredLearningMode } from "@/lib/learningChoices";
import { nextBuildEnabled } from "@/lib/nextBuild";
import { patternPlayHref } from "@/lib/nonGuidedGrammar";
import { sample, shuffle } from "@/lib/random";
import { filterReportedLite, getDerivationRevision, knownSet } from "@/lib/scheduler";
import { getStoredExerciseTypes } from "@/lib/exerciseTypes";
import { missedPracticeLink } from "@/lib/sessionNavigation";
import { getStoredReviewMode } from "@/lib/settings";
import { SV_OWNER, SV_TARGET } from "@/lib/sv955Gate";
import { teachingKey } from "@/lib/teaching";

/** The first `at` lessons of the Foundations walk. */
function checkpointRows(state: CourseGatingState, at: CourseCheckpointAt): LessonMeta[] {
  const rows = new Map(state.index.lessons.map((row) => [row.id, row]));
  const walk = state.gating?.pathways.find((pathway) => pathway.id === FOUNDATIONS_PATHWAY)?.walk.slice(0, at) ?? [];
  return walk.map((id) => {
    const row = rows.get(id);
    if (!row) throw Error("Missing Foundations lesson");
    return row;
  });
}

/** The learned keys of these lessons' words, each once. Words the learner reported and removed are left out. */
export async function checkpointWords(state: CourseGatingState, lang: LanguageCode, at: CourseCheckpointAt): Promise<string[]> {
  const triples = await filterReportedLite(checkpointRows(state, at).flatMap((row) => row.m), lang, state.index);
  return [...(await knownSet([...new Set(triples.map((triple) => teachingKey(state.index, triple)))], lang))];
}

export interface CheckpointPatterns {
  /** Pattern -> the lesson that teaches it. */
  readonly confirmed: ReadonlyMap<string, string>;
  /** Every Pattern these lessons require is confirmed. */
  readonly all: boolean;
}

/** The Patterns of these lessons whose completion is verified, as a lesson's own is. Throws when it can't be. */
export async function checkpointPatterns(state: CourseGatingState, _lang: LanguageCode, at: CourseCheckpointAt): Promise<CheckpointPatterns> {
  const rows = checkpointRows(state, at);
  // Before the log: a change while it loads makes the check refuse it.
  const revision = getDerivationRevision();
  const snapshot = await loadEventLog();
  const { patternCompletionEvidence } = await import("@/lib/guidedRuntime");
  const { completed } = await patternCompletionEvidence(state.index, snapshot, revision);
  const confirmed = new Map<string, string>();
  let all = true;
  for (const row of rows) for (const point of row.required_patterns ?? []) {
    if (!completed.get(row.id)?.has(point)) all = false;
    else if (!confirmed.has(point)) confirmed.set(point, row.id);
  }
  return { confirmed, all };
}

interface PatternReview {
  readonly pointId: string;
  readonly title: string;
  readonly href: string;
}

/** Up to three of the confirmed Patterns. The three with a check of their own are left out. */
export async function checkpointPatternReviews(
  state: CourseGatingState, lang: LanguageCode, at: CourseCheckpointAt, confirmed: CheckpointPatterns["confirmed"],
): Promise<PatternReview[]> {
  if (!guidedBuildEnabled() || !GUIDED_LANGUAGES.includes(lang)) return [];
  const pack = guidedPackForCourse(await loadGuidedCoursePack(lang), lang, state.index.version);
  const reviews = (pack?.lessons ?? []).flatMap((lesson) => {
    const lessonId = guidedCourseLessonId(lang, lesson.foundationsLessonId);
    return (lesson.items ?? []).flatMap(({ kind, itemId: pointId, back: title }) =>
      kind !== "pattern" || confirmed.get(pointId) !== lessonId || [SV_OWNER, SV_TARGET, FI964].includes(pointId) ? []
        : [{ pointId, title, href: patternPlayHref(lessonId, pointId, "review", courseCheckpointHref(at)) }]);
  });
  return sample(reviews, 3);
}

/** Undefined while it loads, null when it failed. A failed read is tried again when the course state changes. */
function useCheckpointData<T>(
  state: CourseGatingState | null,
  lang: LanguageCode | null,
  at: CourseCheckpointAt,
  load: (state: CourseGatingState, lang: LanguageCode, at: CourseCheckpointAt) => Promise<T>,
): T | null | undefined {
  const [value, setValue] = useState<T | null>();
  const done = value !== undefined && value !== null;
  useEffect(() => {
    if (!state || !lang || done) return;
    let active = true;
    load(state, lang, at).then(
      (next) => { if (active) setValue(next); },
      () => { if (active) setValue(null); },
    );
    return () => { active = false; };
  }, [state, lang, at, load, done]);
  return value;
}

export function CourseCheckpoint({ at }: { at: CourseCheckpointAt }) {
  const router = useRouter();
  const nextBuild = useNextBuild();
  const owner = useGatingOwnerMode();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  useEffect(() => setLang(getStoredLanguage()), []);
  const gating = useCourseGating(nextBuild ? lang : null, owner);
  // Decided once: a later evaluation never takes the page away.
  const [shown, setShown] = useState<CourseGatingState | null>(null);
  useEffect(() => {
    if (shown) return;
    if (!nextBuildEnabled() || gating.error) {
      router.replace("/");
      return;
    }
    if (!lang || !gating.state) return;
    if ((reachedCourseCheckpoint(gating.state, lang) ?? 0) < at) {
      router.replace("/");
      return;
    }
    setShown(gating.state);
    writeSeenCheckpoint(lang, at, gating.state.lakes!.epoch);
  }, [shown, nextBuild, lang, at, gating.state, gating.error, router]);

  const latest = shown && (gating.state ?? shown);
  const words = useCheckpointData(latest, lang, at, checkpointWords);
  const patterns = useCheckpointData(latest, lang, at, checkpointPatterns);

  const practice = useMemo(() => lang && words
    ? missedPracticeLink(missedSessionId(lang, shuffle(words)), lang, courseCheckpointHref(at), getStoredReviewMode(), getStoredExerciseTypes())
    : null, [lang, at, words]);
  const [reviews, setReviews] = useState<readonly PatternReview[]>([]);
  useEffect(() => {
    if (!shown || !lang || !patterns) return;
    let active = true;
    checkpointPatternReviews(shown, lang, at, patterns.confirmed).then((next) => { if (active) setReviews(next); }, () => undefined);
    return () => { active = false; };
  }, [shown, lang, at, patterns]);

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (shown) heading.current?.focus({ preventScroll: true });
  }, [shown]);
  const dock = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLElement | null>(null);
  const setPrimary = useCallback((element: HTMLElement | null) => { primary.current = element; }, []);

  if (!nextBuild) return null;
  if (!shown || !lang) return <main className={styles.stage} aria-busy="true" aria-label="Loading" />;

  const grammarLines = !keepsGrammarSeparate(lang) || patterns?.all === true;
  const lines = canDoLines(lang, at).filter((line) => !line.grammar || grammarLines);
  const sentences = shown.lakes?.access.has("feature:sentences") === true && getStoredLearningMode(lang)?.sentencePractice !== false;
  const patternCount = patterns?.confirmed.size ?? 0;
  return (
    <main className={styles.stage} data-course-checkpoint-page={at}>
      <div className={styles.column}>
        <div className={`${styles.content} ${styles.contentCompact}`}>
          <h1 ref={heading} tabIndex={-1} className={styles.headingCompact}>Lessons 1-{at} done</h1>
          {words && (
            <p className={styles.summary} data-checkpoint-count="">
              You’ve learned {wordsCopy(words.length)}
              {patternCount > 0 && ` and ${patternCount} grammar ${patternCount === 1 ? "pattern" : "patterns"}`} in these lessons.
            </p>
          )}
          {lines.length > 0 && (
            <>
              <h2 id="can-do-title" className={styles.sectionTitle}>You can now</h2>
              <ul className={styles.wordList} aria-labelledby="can-do-title">
                {lines.map((line) => (
                  <li key={line.text} className={styles.wordRow} data-can-do="">
                    <span className={styles.word}>{line.text}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {(practice || reviews.length > 0 || sentences) && (
            <section aria-labelledby="mixed-review-title">
              <h2 id="mixed-review-title" className={styles.sectionTitle}>Mixed review</h2>
              <p className={styles.summary}>Optional. Nothing here changes your lessons.</p>
              {practice && (
                <div data-review-part="words">
                  <Link href={practice.href} className={styles.cardAction}>{wordsCopy(practice.count)}</Link>
                  <p className={styles.cardText}>{PRACTICE_NOTE}</p>
                </div>
              )}
              {reviews.length > 0 && (
                <div data-review-part="grammar">
                  <ul className={styles.wordList}>
                    {reviews.map(({ pointId, title, href }) => (
                      <li key={pointId} className={styles.wordRow}>
                        <span className={`${styles.meaning} ${styles.reviewTitle}`}>{shownQuestion(plainYou(title), { language: lang, id: pointId, line: 1 })}</span>
                        <span aria-hidden="true" className={styles.leader} />
                        <Link href={href} className={`${styles.cardAction} ${styles.reviewAction}`} aria-label={`Review ${shownQuestion(plainYou(title), { language: lang, id: pointId, line: 1 })}`}>Review</Link>
                      </li>
                    ))}
                  </ul>
                  <p className={styles.cardText}>{PRACTICE_NOTE}</p>
                </div>
              )}
              {sentences && (
                <div data-review-part="sentences">
                  <Link href={`/cloze?${new URLSearchParams({ origin: "checkpoint", returnTo: courseCheckpointHref(at) })}`} className={styles.cardAction}>
                    Sentences
                  </Link>
                  <p className={styles.cardText}>Your normal sentence practice.</p>
                </div>
              )}
            </section>
          )}
        </div>
        <div ref={dock} className={styles.dock}>
          <Link ref={setPrimary} href="/" data-look-action="main" className={styles.primary}>Continue</Link>
        </div>
      </div>
      <ToastDock dock={dock} actions={primary} />
    </main>
  );
}
