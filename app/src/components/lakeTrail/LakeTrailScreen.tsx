"use client";

import Link from "next/link";
import { useCallback, useMemo } from "react";
import { LakeMarker } from "@/components/lakeland/LakeMarker";
import { UnlockEmblem } from "@/components/lakeland/UnlockEmblem";
import { Scene } from "@/components/scene/Scene";
import { emblemKindForUnlock, isUnlockEmblemKind } from "@/components/lakeland/emblemKinds";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import { useLakeContent } from "@/hooks/useLakeContent";
import type { LanguageCode, LessonMeta } from "@/lib/content";
import { COURSE_MAP_NAME, COURSE_MAP_PURPOSE, COURSE_MAP_SECTION } from "@/lib/courseMapNames";
import { FOUNDATIONS_PATHWAY } from "@/lib/courseGating";
import { gatingPathwayLabels } from "@/lib/courseGatingState";
import type { CourseStateSummary } from "@/lib/courseState";
import { LAKE_MOMENT_PATH } from "@/lib/lakeMoment";
import { promisedUnlocks, type LakeContent } from "@/lib/lakePromises";
import { lakeOpening } from "@/lib/lakeGating";
import type { Lake, LakeUnlock } from "@/lib/lakeSchedule";
import { getStoredLearningMode } from "@/lib/learningChoices";
import { OpenItNow } from "../OpenItNow";
import {
  isLessonDone,
  lakeTrail,
  lakeUnlockName,
  laterLakeLine,
  lessonProgressCue,
  lessonsToTheLake,
  reachedLakeLine,
  trailSubtitle,
  type LakeTrail,
} from "@/lib/lakeTrail";
import { trailAheadTitles } from "@/lib/upcomingLessons";
import { LakeTrailScene, type TrailSceneView } from "./LakeTrailScene";
import { courseLessons, useCompletionOrder, useKeptLesson, type LakeTrailData } from "./lakeTrailData";
import { launchFor, trailLessonHref } from "./lessonLaunch";
import styles from "./lakeTrail.module.css";

const TITLE_ID = "trail-title";

/** A stored lake can be revisited: the moment shows its stored reward (§4). */
export function revisitHref(data: Pick<LakeTrailData, "lakes">, lake: Pick<Lake, "index">): string | null {
  return data.lakes.rewards.has(lake.index) ? `${LAKE_MOMENT_PATH}?index=${lake.index}` : null;
}

/** What a reached lake opened: its stored reward, else the schedule. */
function openedAt(data: LakeTrailData, lake: Lake): readonly LakeUnlock[] {
  return (data.lakes.rewards.get(lake.index)?.event.unlocks as LakeUnlock[] | undefined) ?? lake.unlocks;
}

const NO_UNLOCKS: readonly LakeUnlock[] = [];

/**
 * A step for every lesson done since the last lake: named in the order they
 * were completed, and unnamed (drawn, not labelled) for any the completion
 * order can't name yet. The count always comes from n.
 */
function stepsSince(trail: LakeTrail, lessons: ReadonlyMap<string, LessonMeta>): TrailSceneView["done"] {
  const named = trail.done.flatMap((id) => {
    const lesson = lessons.get(id);
    return lesson ? [{ id, title: lesson.title }] : [];
  });
  const unnamed = Array.from({ length: Math.max(0, trail.since - named.length) }, (_, i) => ({ id: `unnamed:${i}`, title: null }));
  return [...named, ...unnamed];
}

/** The trail's view, worded from the learner's data (frame 3m). */
export function trailView(input: {
  readonly data: LakeTrailData;
  readonly summary: Pick<CourseStateSummary, "byLesson">;
  readonly completed: readonly string[];
  readonly lessons: ReadonlyMap<string, LessonMeta>;
  readonly labels: ReadonlyMap<string, string>;
  /** Content this language can open. The trail names only available unlocks. */
  readonly content: LakeContent;
  /** A lesson whose place a play-order checkpoint keeps: the current step. */
  readonly keptPlace?: string | null;
}): TrailSceneView {
  const { data, summary, lessons, labels, content } = input;
  const name = (unlock: LakeUnlock) => lakeUnlockName(unlock, labels);
  const recommendation = data.evaluation.recommendation ?? null;
  const current = recommendation && lessons.has(recommendation.lessonId)
    ? recommendation.lessonId
    : null;
  const keptPlace = input.keptPlace && lessons.has(input.keptPlace) ? input.keptPlace : null;
  const trail = lakeTrail({ schedule: data.lakes.schedule, n: data.lakes.n, completed: input.completed, current, keptPlace });
  const currentLesson = trail.current ? lessons.get(trail.current)! : null;
  const walk = recommendation
    ? data.gating.pathways.find((pathway) => pathway.id === recommendation.pathwayId)?.walk ?? []
    : [];
  const aheadTitles = trailAheadTitles({
    walk,
    currentId: trail.current,
    ahead: trail.ahead,
    titleOf: (id) => lessons.get(id)?.title,
  });
  // No summary row: no word cue. m.length can include reported words.
  const currentState = currentLesson ? summary.byLesson.get(currentLesson.id) : undefined;
  return {
    last: trail.last
      ? { index: trail.last.index, line: reachedLakeLine(trail.last.at, openedAt(data, trail.last), name), revisit: revisitHref(data, trail.last) }
      : null,
    done: stepsSince(trail, lessons),
    current: currentLesson
      ? { id: currentLesson.id, title: currentLesson.title, meta: currentState ? lessonProgressCue(currentState, currentLesson.m.length) : null }
      : null,
    ahead: trail.ahead,
    aheadTitles,
    next: trail.next
      ? {
          index: trail.next.lake.index,
          remaining: lessonsToTheLake(trail.next.lessonsRemaining),
          // What this lake will open that isn't open already, and has something
          // to open in this language.
          unlocks: (promisedUnlocks(trail.next.lake.unlocks, content) ?? [])
            .filter((unlock) => !data.lakes.access.has(unlock))
            .map((unlock) => ({ kind: emblemKindForUnlock(unlock), text: `${name(unlock)} opens` })),
        }
      : null,
    later: trail.later ? laterLakeLine(trail.later) : null,
  };
}

function Chevron() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.chevron}>
      <path d="M9.5 6l6 6-6 6" />
    </svg>
  );
}

/** The Pathways tab's own mark, for Foundations, which no lake opens. */
function TrailGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.glyph}>
      <path d="M5.5 20c4.2 0 5.2-2.3 5.8-4.7.6-2.5 2.1-3.9 5.2-4.3" />
      <circle cx="18.3" cy="7.4" r="2.6" />
      <circle cx="5.5" cy="20" r=".9" />
    </svg>
  );
}

/** Foundations and every open pathway, in the order the lakes opened them. */
function PathwaysSection({ lang, data, summary, labels, linksOpen = true }: {
  lang: LanguageCode;
  data: LakeTrailData;
  summary: CourseStateSummary | null;
  labels: ReadonlyMap<string, string>;
  /** False while the kept-place read is pending: the rows are drawn but open nothing. */
  linksOpen?: boolean;
}) {
  const complete = summary ? (id: string) => isLessonDone(summary.byLesson.get(id)) : null;
  const visible = data.evaluation.visiblePathways;
  const ladder = data.lakes.schedule.ladder.flatMap((unlock) => (unlock.startsWith("pathway:") ? [unlock.slice("pathway:".length)] : []));
  const rank = (id: string) => (id === FOUNDATIONS_PATHWAY ? -1 : ladder.includes(id) ? ladder.indexOf(id) : ladder.length);
  const open = data.gating.pathways.filter((pathway) => visible.has(pathway.id)).sort((a, b) => rank(a.id) - rank(b.id));
  const closedPathways = data.gating.pathways.filter((pathway) => pathway.id !== FOUNDATIONS_PATHWAY && !visible.has(pathway.id));
  const closed = closedPathways.length;
  // Self-directed sees every closed pathway, with the checkpoint that opens it and Open it now.
  const selfDirected = getStoredLearningMode(lang)?.mode === "self_directed";
  return (
    <section className={styles.section} aria-labelledby="trail-pathways">
      <h2 id="trail-pathways" className={styles.sectionTitle}>{COURSE_MAP_SECTION}</h2>
      <ul className={styles.rows}>
        {open.map((pathway) => {
          const done = complete ? pathway.walk.filter(complete).length : null;
          const label = labels.get(pathway.id) ?? pathway.id;
          const row = (
            <>
              {isUnlockEmblemKind(pathway.id) ? <UnlockEmblem kind={pathway.id} silhouette={false} size={26} /> : <TrailGlyph />}
              <span className={styles.rowName}>{label}</span>
              <span className={styles.rowMeta}>
                {done === null ? `${pathway.walk.length} lessons` : `${done} of ${pathway.walk.length} lessons`}
                {done !== null && <span className="sr-only"> done</span>}
              </span>
              <Chevron />
            </>
          );
          return (
            <li key={pathway.id} className={styles.row}>
              {linksOpen ? (
                <Link href={`/pathways/${pathway.id}`} className={styles.rowLink} data-pathway-row={pathway.id}>{row}</Link>
              ) : (
                <span className={styles.rowLink} data-pathway-row={pathway.id} aria-disabled="true">{row}</span>
              )}
            </li>
          );
        })}
        {selfDirected && closedPathways.map((pathway) => {
          const lake = lakeOpening(data.lakes.schedule, `pathway:${pathway.id}`);
          // TODO(copy): "Checkpoint <n>" on a closed pathway row.
          return (
            <li key={pathway.id} className={styles.row} data-pathway-row={pathway.id} data-mode-closed="">
              <span className={styles.rowName}>{labels.get(pathway.id) ?? pathway.id}</span>
              {lake && <span className={styles.rowMeta}>Checkpoint {lake.index}</span>}
              <OpenItNow lang={lang} unlock={`pathway:${pathway.id}`} className={styles.textButton} />
            </li>
          );
        })}
      </ul>
      {!selfDirected && closed > 0 && (
        <p className={styles.footnote}>
          {closed} more {closed === 1 ? "pathway opens" : "pathways open"} at the checkpoints
        </p>
      )}
    </section>
  );
}

/** Lakes reached before the one heading the trail, each to revisit. */
function EarlierLakes({ data, lakes, labels, linksOpen = true }: { data: LakeTrailData; lakes: readonly Lake[]; labels: ReadonlyMap<string, string>; linksOpen?: boolean }) {
  if (lakes.length === 0) return null;
  const name = (unlock: LakeUnlock) => lakeUnlockName(unlock, labels);
  return (
    <section className={styles.section} aria-labelledby="trail-earlier">
      <h2 id="trail-earlier" className={styles.sectionTitle}>Earlier checkpoints</h2>
      <ul className={styles.rows}>
        {lakes.map((lake) => {
          const href = revisitHref(data, lake);
          return (
            <li key={lake.index} className={`${styles.row} ${styles.lakeRow}`} data-earlier-lake={lake.index}>
              <LakeMarker state="reached" />
              <div>
                <p className={styles.lakeName}>Checkpoint {lake.index}</p>
                <p className={styles.lakeLine}>{reachedLakeLine(lake.at, openedAt(data, lake), name)}</p>
              </div>
              {href && linksOpen ? (
                <Link href={href} className={styles.textButton}>
                  Revisit<span className="sr-only"> checkpoint {lake.index}</span>
                </Link>
              ) : href ? (
                // Show the revisit control without a link while the kept-place read is pending.
                <span className={styles.textButton} aria-disabled="true">
                  Revisit<span className="sr-only"> checkpoint {lake.index}</span>
                </span>
              ) : (
                <span />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * What the trail screen can draw under its header: the whole of it once the
 * learner's progress is known ("trail"); the pathways and earlier lakes
 * without the trail when progress could not load, or loaded for another
 * course version ("without-trail"); nothing while it loads ("waiting").
 *
 * Nothing is drawn early, so nothing painted moves: the trail's height
 * follows n (a lake just reached makes it 10 px taller than the design's
 * learner), and the rows' counts follow progress.
 */
export function trailBody(input: { readonly view: boolean; readonly error: boolean; readonly settled: boolean }): "trail" | "without-trail" | "waiting" {
  if (input.view) return "trail";
  return input.error || input.settled ? "without-trail" : "waiting";
}

/**
 * The Pathways tab under the next build (frame 3m): Trail, the learner's
 * count and last lake, the trail from that lake to the next, then the open
 * pathways and the earlier lakes.
 */
export function LakeTrailScreen({ lang, data }: { lang: LanguageCode; data: LakeTrailData }) {
  const { summary, loading, error, retry } = useCourseStateSummary(lang);
  const active = summary && summary.contentVersion === data.index.version ? summary : null;
  const completed = useCompletionOrder(lang, active, data.index);
  const lessons = useMemo(() => new Map(courseLessons(data.index).map((lesson) => [lesson.id, lesson])), [data.index]);
  const labels = useMemo(() => gatingPathwayLabels(data.gating), [data.gating]);
  // Name only the next checkpoint's unlocks with available content.
  // Wait for that content check before drawing the trail.
  const nextUnlocks = data.lakes.next?.lake.unlocks ?? NO_UNLOCKS;
  const content = useLakeContent(lang, nextUnlocks);
  const named = promisedUnlocks(nextUnlocks, content) !== null;
  // Draw the trail while the kept-place read is pending. Once it resolves,
  // a kept lesson becomes the current step.
  const kept = useKeptLesson(lang, active);
  const view = active && completed && named
    ? trailView({ data, summary: active, completed, lessons, labels, content, keptPlace: kept ?? null })
    : null;
  // While the kept-place read is pending, draw the screen with links disabled.
  // This includes lesson steps, pathway rows and checkpoint revisit controls.
  // With no matching course progress there is no read and links remain enabled.
  const linksOpen = !active || kept !== undefined;
  const drawn = view && !linksOpen && view.last?.revisit ? { ...view, last: { ...view.last, revisit: null } } : view;
  const lessonHref = useCallback((lessonId: string, kind: "done" | "current") => {
    // Wait for the kept-place read before opening a lesson step.
    // A finished lesson resumes a kept place or opens its word list.
    if (kept === undefined) return null;
    if (!lessons.has(lessonId)) return null;
    const pathwayId = data.evaluation.pathwayOf(lessonId) ?? FOUNDATIONS_PATHWAY;
    return trailLessonHref({ launch: launchFor(pathwayId, "/pathways"), lessonId, kind });
  }, [data.evaluation, lessons, kept]);
  const trail = lakeTrail({ schedule: data.lakes.schedule, n: data.lakes.n, completed: [], current: null });
  const body = trailBody({ view: view !== null, error: Boolean(error) && !active, settled: summary !== null && !loading && !active });

  return (
    <main className={styles.screen} data-lake-trail-screen aria-busy={body === "waiting" || undefined}>
      <div className={styles.column}>
        {/* Scenery for the head of the trail: the course language's place, in its own area. */}
        <Scene place="trail" className={styles.scenery} />
        <header className={styles.header}>
          <h1 id={TITLE_ID} className={styles.title}>{COURSE_MAP_NAME}</h1>
          <p className={styles.purpose} data-course-map-purpose>{COURSE_MAP_PURPOSE}</p>
          <p className={styles.subtitle} data-trail-subtitle>{trailSubtitle(trail)}</p>
        </header>
        {error && !active && (
          <p className={styles.notice} role="status">
            <span>Progress could not load.</span>
            <button type="button" className={styles.textButton} onClick={retry}>Try again</button>
          </p>
        )}
        {body === "waiting" && <div className={`${styles.trailArea} ${styles.placeholder}`} />}
        {view && (
          <div className={styles.trailArea}>
            <LakeTrailScene view={drawn ?? view} labelledBy={TITLE_ID} lessonHref={lessonHref} />
          </div>
        )}
        {body !== "waiting" && (
          <>
            <PathwaysSection lang={lang} data={data} summary={active} labels={labels} linksOpen={linksOpen} />
            <EarlierLakes data={data} lakes={trail.reached.slice(0, -1)} labels={labels} linksOpen={linksOpen} />
          </>
        )}
      </div>
    </main>
  );
}
