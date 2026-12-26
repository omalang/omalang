"use client";

import { PathwayGoals } from "../PathwayGoals";
import { PathwayRow } from "../PathwayRow";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { localStore } from "@/lib/safeStorage";
import { TrailList } from "./TrailList";
import { LakeMarker } from "@/components/lakeland/LakeMarker";
import { Scene } from "@/components/scene/Scene";
import { emblemKindForUnlock } from "@/components/lakeland/emblemKinds";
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
import controls from "../LakelandControls.module.css";
import { OpenItNow } from "../OpenItNow";
import {
  isLessonTicked,
  lakeTrail,
  lakeUnlockName,
  laterLakeLine,
  lessonProgressCue,
  lessonsToTheLake,
  reachedLakeLine,
  trailSubtitle,
  type LakeTrail,
} from "@/lib/lakeTrail";
import { trailFirstNumber } from "@/lib/lessonNumber";
import { trailAheadTitles } from "@/lib/upcomingLessons";
import { LakeTrailScene, type TrailSceneView } from "./LakeTrailScene";
import { courseLessons, useCompletionOrder, useKeptLesson, type LakeTrailData } from "./lakeTrailData";
import { launchFor, trailLessonHref } from "./lessonLaunch";
import { trailStepCopy } from "./trailStepCopy";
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
  /** What this language has to open: the trail names only that. */
  readonly content: LakeContent;
  /** A lesson whose place a play-order checkpoint keeps (useKeptLesson): the current step. */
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
  // An open pathway offers its whole walk, a closed one that keeps a place offers nothing ahead; Foundations only after "Open everything".
  const pathwayId = trail.current && trail.current === recommendation?.lessonId ? recommendation.pathwayId
    : trail.current ? data.evaluation.pathwayOf(trail.current) : undefined;
  const outside = pathwayId !== undefined && pathwayId !== FOUNDATIONS_PATHWAY;
  const aheadOpen = outside ? data.evaluation.visiblePathways.has(pathwayId) : pathwayId !== undefined && data.evaluation.foundationsOpen === true;
  // Without a name of its own the pathway's label is its id: that isn't shown (as on Home).
  const label = outside ? labels.get(pathwayId)?.trim() : undefined;
  const position = trail.current ? walk.indexOf(trail.current) : -1;
  const aheadIds = aheadTitles.map((title, i) => {
    const id = walk[position + 1 + i];
    return aheadOpen && title !== null && data.evaluation.canStart(id) ? id : null;
  });
  // No summary row: no word cue. m.length can include reported words.
  const currentState = currentLesson ? summary.byLesson.get(currentLesson.id) : undefined;
  return {
    firstNumber: trailFirstNumber(trail, keptPlace),
    last: trail.last
      ? { index: trail.last.index, line: reachedLakeLine(trail.last.at, openedAt(data, trail.last), name), revisit: revisitHref(data, trail.last) }
      : null,
    done: stepsSince(trail, lessons),
    current: currentLesson
      ? { id: currentLesson.id, title: currentLesson.title, meta: currentState ? lessonProgressCue(currentState, currentLesson.m.length) : null }
      : null,
    ahead: trail.ahead,
    aheadTitles,
    aheadOpen,
    aheadIds,
    pathway: label && label !== pathwayId ? label : null,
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

/** Foundations and every open pathway, in the order the lakes opened them. */
export function PathwaysSection({ lang, data, summary, labels, linksOpen = true }: {
  lang: LanguageCode;
  data: LakeTrailData;
  summary: CourseStateSummary | null;
  labels: ReadonlyMap<string, string>;
  /** False while the kept-place read is pending: the rows are drawn but open nothing. */
  linksOpen?: boolean;
}) {
  const complete = summary ? (id: string) => isLessonTicked(id, summary.byLesson.get(id), data.completedLessonIds) : null;
  const visible = data.evaluation.visiblePathways;
  const ladder = data.lakes.schedule.ladder.flatMap((unlock) => (unlock.startsWith("pathway:") ? [unlock.slice("pathway:".length)] : []));
  const rank = (id: string) => (id === FOUNDATIONS_PATHWAY ? -1 : ladder.includes(id) ? ladder.indexOf(id) : ladder.length);
  const open = data.gating.pathways.filter((pathway) => visible.has(pathway.id)).sort((a, b) => rank(a.id) - rank(b.id));
  const closedPathways = data.gating.pathways.filter((pathway) => pathway.id !== FOUNDATIONS_PATHWAY && !visible.has(pathway.id));
  const closed = closedPathways.length;
  // Self-directed sees every closed pathway, with the checkpoint that opens it and Open it now.
  const selfDirected = getStoredLearningMode(lang)?.mode === "self_directed";
  const renderOpen = (pathway: typeof open[number]) => {
          const done = complete ? pathway.walk.filter(complete).length : null;
          const label = labels.get(pathway.id) ?? pathway.id;
          const row = (
            <PathwayRow id={pathway.id} label={label} open meta={
              <>
                {done === null ? `${pathway.walk.length} lessons` : `${done} of ${pathway.walk.length} lessons`}
                {done !== null && <span className="sr-only"> done</span>}
              </>
            } />
          );
          return (
            <li key={pathway.id}>
              {linksOpen ? (
                <Link href={`/pathways/${pathway.id}`} className={styles.rowLink} data-pathway-row={pathway.id}>{row}</Link>
              ) : (
                <span className={styles.rowLink} data-pathway-row={pathway.id} aria-disabled="true">{row}</span>
              )}
            </li>
          );

  };
  const signed=data.lakes.schedule.schema_version===3;
  return (
    <section className={styles.section} aria-labelledby="trail-pathways">
      <h2 id="trail-pathways" className={styles.sectionTitle}>{COURSE_MAP_SECTION}</h2>
      {/* An empty list has no frame (data-look-list, app/appearance/look-*.css). */}
      <ul className={styles.rows} data-look-list={signed || open.length > 0 || (selfDirected && closed > 0) ? "" : undefined}>
        {signed ? <PathwayGoals schedule={data.lakes.schedule} visible={visible} lang={lang} labels={labels}
          ready={linksOpen} row={PathwayRow} renderOpen={id=>renderOpen(open.find(p=>p.id===id)!)} /> : open.map(renderOpen)}
        {!signed && selfDirected && closedPathways.map((pathway) => {
          const lake = lakeOpening(data.lakes.schedule, `pathway:${pathway.id}`);
          return (
            <li key={pathway.id} data-pathway-row={pathway.id} data-mode-closed="">
              <PathwayRow id={pathway.id} label={labels.get(pathway.id) ?? pathway.id} open={false}
                meta={lake && <>Checkpoint {lake.index}</>}>
                <OpenItNow lang={lang} unlock={`pathway:${pathway.id}`} />
              </PathwayRow>
            </li>
          );
        })}
      </ul>
      {!signed && !selfDirected && closed > 0 && (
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
      <ul className={styles.rows} data-look-list="">
        {lakes.map((lake) => {
          const href = revisitHref(data, lake);
          return (
            <li key={lake.index} className={styles.lakeRow} data-earlier-lake={lake.index}>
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
                // Drawn but inert while the kept-place read is pending.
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
  const completed = useCompletionOrder(lang, active, data.index, data.completedLessonIds);
  const lessons = useMemo(() => new Map(courseLessons(data.index).map((lesson) => [lesson.id, lesson])), [data.index]);
  const labels = useMemo(() => gatingPathwayLabels(data.gating), [data.gating]);
  // The next lake names only what has something to open in this language
  // (the trail waits for it, so nothing painted changes).
  const nextUnlocks = data.lakes.next?.lake.unlocks ?? NO_UNLOCKS;
  const content = useLakeContent(lang, nextUnlocks);
  const named = promisedUnlocks(nextUnlocks, content) !== null;
  // The kept place, read as Home reads it. The trail does not wait for it: until the read
  // answers, the trail is drawn with no kept place, and the kept lesson then becomes its current step.
  const kept = useKeptLesson(lang, active, data.completedLessonIds);
  const view = active && completed && named
    ? trailView({ data, summary: active, completed, lessons, labels, content, keptPlace: kept ?? null })
    : null;
  // While that read is pending the screen is drawn at once but offers no link: no step
  // (lessonHref below), no revisit of the last checkpoint (its picture and its Revisit control), no pathway row and no
  // earlier checkpoint. With no progress for this version there is no read, and the links stay as they were.
  const linksOpen = !active || kept !== undefined;
  const drawn = view && !linksOpen && view.last?.revisit ? { ...view, last: { ...view.last, revisit: null } } : view;
  const lessonHref = useCallback((lessonId: string, kind: "done" | "current") => {
    // While the kept-place read is pending no step opens anything, so a tap waits for its
    // answer: a finished lesson that keeps a place resumes it, and one that keeps none opens its word list.
    if (kept === undefined) return null;
    if (!lessons.has(lessonId)) return null;
    const pathwayId = data.evaluation.pathwayOf(lessonId) ?? FOUNDATIONS_PATHWAY;
    return trailLessonHref({ launch: launchFor(pathwayId, "/pathways"), lessonId, kind });
  }, [data.evaluation, lessons, kept]);
  const pathwayLine = view && trailStepCopy(view).pathway;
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
            {pathwayLine && <p className={styles.subtitle} data-trail-pathway="">{pathwayLine}</p>}
            <TrailViews list={<TrailList view={drawn ?? view} labelledBy={TITLE_ID} lessonHref={lessonHref} />}>
              <LakeTrailScene view={drawn ?? view} labelledBy={TITLE_ID} lessonHref={lessonHref} />
            </TrailViews>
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

const VIEW_KEY = "polku-trail-view-v1";
const viewListeners = new Set<() => void>();

export function trailViewMode(raw: string | null): "map" | "list" {
  return raw === "list" ? "list" : "map";
}

function subscribeView(listener: () => void) {
  viewListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    viewListeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function readView() {
  try { return trailViewMode(localStore().getItem(VIEW_KEY)); }
  catch { return "map" as const; }
}

function setView(mode: "map" | "list") {
  try { localStore().setItem(VIEW_KEY, mode); } catch { /* Storage is optional. */ }
  viewListeners.forEach(listener => listener());
}

function useTrailViewMode() {
  return [useSyncExternalStore(subscribeView, readView, () => "map" as const), setView] as const;
}

export function TrailViews({ list, children }: { list: ReactNode; children: ReactNode }) {
  const [mode, setMode] = useTrailViewMode();
  useEffect(() => {
    if (mode === "list") {
      document.querySelector('[data-trail-list] [aria-current="step"]')?.scrollIntoView({ block: "center" });
    }
  }, [mode]);
  return (
    <>
      <div className={`${controls.segmented} ${styles.viewSwitch}`} role="group" aria-label="Trail view" data-trail-view-switch="">
        <button type="button" className={controls.segment} aria-pressed={mode === "map"} onClick={() => setMode("map")}><span data-label="Map">Map</span></button>
        <button type="button" className={controls.segment} aria-pressed={mode === "list"} onClick={() => setMode("list")}><span data-label="List">List</span></button>
      </div>
      {mode === "list" ? list : children}
    </>
  );
}
