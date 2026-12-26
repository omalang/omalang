"use client";

import Link from "next/link";
import { useMemo, type ReactNode } from "react";
import { LessonPurpose } from "@/components/LessonPurpose";
import { ProgressDetails } from "@/components/ProgressExplain";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import { selectTheme3Library, type ContentIndex, type LanguageCode, type LessonMeta } from "@/lib/content";
import type { GatingPathway } from "@/lib/courseGating";
import { gatingPathwayLabels } from "@/lib/courseGatingState";
import { laterFoundationsLessons } from "@/lib/lessonUnlocked";
import type { LessonCourseState } from "@/lib/courseState";
import { lakeOpening } from "@/lib/lakeGating";
import { LOCK_COPY } from "@/lib/lockReasons";
import {
  GRAMMAR_LEFT_LINE,
  isLessonCompleted,
  isLessonTicked,
  lessonLabelLine,
  pathwayContinueLabel,
  pathwayProgress,
  pathwaySubtitle,
  pathwayTitle,
  wordCount,
} from "@/lib/lakeTrail";
import { lessonPurposeLine } from "@/lib/lessonPurpose";
import { groupLibraryIndex } from "@/lib/libraryGrouping";
import { courseLessons, useKeptPlaces, type LakeTrailData } from "./lakeTrailData";
import { launchFor, learnHref, reviewHref, type Launch } from "./lessonLaunch";
import { BackToTrail } from "./TrailLoading";
import { OpenItNow } from "../OpenItNow";
import styles from "./lakeTrail.module.css";

function DoneMark() {
  return (
    <svg className={styles.doneDisc} data-mark="right" viewBox="-12 -12 24 24" aria-hidden="true" focusable="false">
      <rect x="-9" y="-9" width="18" height="18" rx="9" />
      <path d="M-4 0.2l2.8 2.8 5.2-5.6" />
    </svg>
  );
}

/** One displayed lesson: done (to review), startable, or still to come. */
function LessonRow({ lesson, position, state, complete, kept, startable, next, launch }: {
  lesson: LessonMeta;
  position: number;
  state: LessonCourseState | undefined;
  complete: boolean;
  /** A tap goes on where the learner left it (useKeptPlaces); false until that is confirmed. */
  kept: boolean;
  startable: boolean;
  next: boolean;
  launch: Launch;
}) {
  // A done lesson's check says how far it got; its line says what it holds.
  const grammarLeft = !complete && isLessonCompleted(state) && Boolean(lesson.required_patterns?.length);
  const words = complete ? wordCount(state?.activeWordCount ?? lesson.m.length)
    : grammarLeft ? GRAMMAR_LEFT_LINE : lessonLabelLine(state, lesson.m.length);
  const due = state?.dueCount ?? 0;
  const begun = (state?.knownCount ?? 0) > 0;
  let meta: ReactNode = words;
  let action: { label: string; href: string; learn?: true } | null = null;
  if (complete) {
    meta = <>{words}{due > 0 ? ` · ${due} due` : ""}<span className="sr-only">, done</span></>;
    if (begun) action = due > 0 ? { label: "Review", href: reviewHref(launch, lesson.id, due) } : { label: "Practise", href: reviewHref(launch, lesson.id, 0) };
  } else if (startable) {
    meta = next ? <>{words} · <b>next</b></> : words;
    action = { label: kept ? "Continue" : "Start", href: learnHref(launch, lesson.id), learn: true };
  } else {
    meta = `${words} · comes later`;
  }
  return (
    <li className={`${styles.lesson} ${next ? styles.lessonNext : ""}`} data-lesson-id={lesson.id} data-complete={complete || undefined} aria-current={next ? "step" : undefined}>
      <span className={styles.lessonMark} aria-hidden="true">{complete ? <DoneMark /> : position}</span>
      {/* The lesson's words, as the Library shows them. */}
      <Link href={`/library/${encodeURIComponent(lesson.id)}?p=${encodeURIComponent(launch.pathwayId)}`} className={styles.lessonText}>
        <span className={styles.lessonTitle}>
          <span className="sr-only">Lesson {position}: </span>
          {lesson.title}
        </span>
        <span className={styles.lessonMeta} {...(!complete && !startable ? { "data-lock-reason": "foundations-later" } : {})}>{meta}</span>
        <LessonPurpose text={lessonPurposeLine(lesson)} className={styles.lessonPurpose} />
      </Link>
      {action ? (
        <Link href={action.href} className={`${styles.textButton} ${styles.lessonAction}`} data-room={action.learn && "Continue"}>
          {action.label}
          <span className="sr-only"> {lesson.title}</span>
        </Link>
      ) : (
        <span />
      )}
    </li>
  );
}

function themedWalkDisplay(index: ContentIndex, pathwayId: string, walk: readonly string[]) {
  if (selectTheme3Library(index).mode !== "v2") return null;

  const walked = new Set(walk);
  const grouping = groupLibraryIndex(index, null, { theme3Enabled: true, isListed: (id) => walked.has(id) });
  if (grouping.mode !== "v2") return null;

  const pathway = grouping.sections.find((section) => section.pathwayId === pathwayId);
  const extrasById = new Map(
    grouping.shelves.flatMap(({ lessons }) => lessons.map((lesson) => [lesson.id, lesson] as const)),
  );
  const groups = [
    { id: "prefix", title: null, lessons: pathway?.prefix.map(({ lesson }) => lesson) ?? [] },
    ...(pathway?.themes.map(({ id, themeTitle, lessons }) => ({ id, title: themeTitle, lessons })) ?? []),
    { id: "extras", title: "Extra lessons", lessons: walk.flatMap((id) => extrasById.get(id) ?? []) },
  ];

  let position = 1;
  const positions = new Map<string, number>();
  const numberedGroups = groups.filter(({ lessons }) => lessons.length > 0).map(({ id, title, lessons }) => ({
    id,
    title,
    rows: lessons.map((lesson) => {
      const row = { lesson, position };
      positions.set(lesson.id, position);
      position++;
      return row;
    }),
  }));
  return { groups: numberedGroups, positions };
}

/** An open pathway (frame 3l): its counts, next lesson link and lesson rows. */
function OpenPathway({ lang, pathway, label, data }: { lang: LanguageCode; pathway: GatingPathway; label: string; data: LakeTrailData }) {
  const { summary, loading, error, retry } = useCourseStateSummary(lang);
  const lessons = useMemo(() => new Map(courseLessons(data.index).map((lesson) => [lesson.id, lesson])), [data.index]);
  const walk = useMemo(() => pathway.walk.filter((id) => lessons.has(id)), [pathway.walk, lessons]);
  const display = useMemo(() => themedWalkDisplay(data.index, pathway.id, walk), [data.index, pathway.id, walk]);
  const schedule = data.lakes.schedule;
  const accessMatches = !display || (
    !loading && !error && summary?.language === lang && data.index.language === lang &&
    data.gating.content_version === data.index.version &&
    schedule.language === lang && schedule.content_version === data.index.version
  );
  const active = accessMatches && summary?.contentVersion === data.index.version ? summary : null;
  const retryNeeded = !active && (error || (display && summary && !loading));
  const complete = useMemo(() => (active ? (id: string) => isLessonTicked(id, active.byLesson.get(id), data.completedLessonIds) : null), [active, data.completedLessonIds]);
  const kept = useKeptPlaces(lang, active);
  const front = data.evaluation.fronts.get(pathway.id) ?? null;
  const later = useMemo(() => (pathway.id === "foundations" ? laterFoundationsLessons(data.evaluation, walk) : new Set<string>()), [pathway.id, data.evaluation, walk]);
  const progress = complete ? pathwayProgress(walk, complete, front) : null;
  const nextId = progress?.next?.lessonId;
  const nextPosition = display && nextId !== undefined ? display.positions.get(nextId) ?? null : undefined;
  const continueLabel = progress ? pathwayContinueLabel(progress, false, nextPosition, nextId !== undefined && kept?.has(nextId) === true) : null;
  const subtitle = pathwaySubtitle(walk.length, display ? "themes" : "walk", progress !== null);
  const launch = launchFor(pathway.id);
  // The header waits for progress too: its counts can take the title to a
  // second line, which would push everything under it down.
  const waiting = !progress && !(error && !active) && !(summary !== null && !loading && !active);

  function renderLesson(lesson: LessonMeta, position: number) {
    const { id } = lesson;
    const state = active?.byLesson.get(id);
    return (
      <LessonRow
        key={id}
        lesson={lesson}
        position={position}
        state={state}
        complete={isLessonTicked(id, state, data.completedLessonIds)}
        kept={kept?.has(id) === true}
        startable={data.evaluation.canStart(id) && !later.has(id)}
        next={id === front}
        launch={launch}
      />
    );
  }

  return (
    <main className={`${styles.screen} ${styles.page}`} data-pathway-screen={pathway.id} aria-busy={waiting || undefined}>
      <div className={styles.column}>
        <BackToTrail />
        {!waiting && (
          <header className={styles.header}>
            <h1 className={styles.title}>{progress ? pathwayTitle(label, progress) : label}</h1>
            {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
            {progress?.next && continueLabel && (
              <Link href={learnHref(launch, progress.next.lessonId)} className={styles.primary} data-pathway-continue>
                {continueLabel}
              </Link>
            )}
            {progress && !progress.next && progress.completed === progress.total && (
              <p className={styles.closedLine}>All {progress.total} lessons are done.</p>
            )}
          </header>
        )}
        {retryNeeded && (
          <p className={styles.notice} role="status">
            <span>Progress could not load.</span>
            <button type="button" className={styles.textButton} onClick={retry}>Try again</button>
          </p>
        )}
        {/* Rows wait for progress: a done lesson never shows as one to start. */}
        {complete && (
          <section className={styles.section} aria-labelledby="pathway-lessons">
            <h2 id="pathway-lessons" className={styles.sectionTitle}>Lessons</h2>
            {display ? (
              <div className="space-y-4">
                {display.groups.map(({ id, title, rows }) => (
                  <div key={id}>
                    {title && <h3 className={styles.sectionTitle}>{title}</h3>}
                    <ol className={styles.lessons} data-look-list="" start={rows[0].position}>
                      {rows.map(({ lesson, position }) => renderLesson(lesson, position))}
                    </ol>
                  </div>
                ))}
              </div>
            ) : (
              <ol className={styles.lessons} data-look-list={walk.length > 0 ? "" : undefined}>
                {walk.map((id, i) => renderLesson(lessons.get(id)!, i + 1))}
              </ol>
            )}
            <ProgressDetails className="mt-3 text-sm" />
          </section>
        )}
      </div>
    </main>
  );
}

/** A pathway before its lake: which lake opens it, and how far that is. */
function ClosedPathway({ lang, pathway, label, data }: { lang: LanguageCode; pathway: GatingPathway; label: string; data: LakeTrailData }) {
  const lake = lakeOpening(data.lakes.schedule, `pathway:${pathway.id}`);
  const remaining = lake ? Math.max(0, lake.at - data.lakes.n) : 0;
  return (
    <main className={`${styles.screen} ${styles.page}`} data-pathway-screen={pathway.id}>
      <div className={styles.column}>
        <BackToTrail />
        <header className={styles.header}>
          <h1 className={styles.title}>{label}</h1>
          <p className={styles.closedLine} data-lake-closed={`pathway:${pathway.id}`}>
            {lake ? `This pathway opens at checkpoint ${lake.index}.` : LOCK_COPY.notScheduled}
          </p>
          {remaining > 0 && (
            <p className={styles.closedRemaining}>
              {remaining} more {remaining === 1 ? "lesson" : "lessons"} to go.
            </p>
          )}
          <OpenItNow lang={lang} unlock={`pathway:${pathway.id}`} className={styles.primary} />
          <a href="/" className={styles.primary} data-lock-action>{LOCK_COPY.backToHome}</a>
        </header>
      </div>
    </main>
  );
}

/** A pathway id this course doesn't have. */
function UnknownPathway() {
  return (
    <main className={`${styles.screen} ${styles.page}`}>
      <div className={styles.column}>
        <BackToTrail />
        <header className={styles.header}>
          <h1 className={styles.title}>Pathway unavailable</h1>
          <p className={styles.closedLine}>That pathway is not part of the current pathway map.</p>
        </header>
      </div>
    </main>
  );
}

/**
 * A pathway's screen under the next build (frame 3l). An opened pathway
 * offers every lesson in order. The next one leads, done ones can be reviewed, and
 * any later one can be started. Foundations is the exception: a lesson beyond
 * its frontier comes later. A pathway before its lake names the lake.
 */
export function PathwayScreen({ lang, pathwayId, data }: { lang: LanguageCode; pathwayId: string; data: LakeTrailData }) {
  const labels = useMemo(() => gatingPathwayLabels(data.gating), [data.gating]);
  const pathway = data.gating.pathways.find((candidate) => candidate.id === pathwayId);
  if (!pathway) return <UnknownPathway />;
  const label = labels.get(pathway.id) ?? pathway.id;
  const open = data.owner || data.evaluation.visiblePathways.has(pathway.id);
  return open
    ? <OpenPathway lang={lang} pathway={pathway} label={label} data={data} />
    : <ClosedPathway lang={lang} pathway={pathway} label={label} data={data} />;
}
