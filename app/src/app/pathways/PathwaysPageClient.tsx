"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { getActiveAccountId } from "@/lib/localNamespace";
import { ForestPathwayExperience } from "@/components/ForestPathwayExperience";
import { LakeTrailLoading } from "@/components/lakeTrail/TrailLoading";
import { useLakeTrailData } from "@/components/lakeTrail/lakeTrailData";
import { useNextBuild } from "@/hooks/useNextBuild";
import { getStoredExerciseTypes } from "@/lib/exerciseTypes";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createPathwaySweepState,
  reducePathwaySweep,
  type PathwaySweepDirection,
  type PathwaySweepEvent,
  type PathwayLessonStats,
} from "@/lib/pathwaySweep";
import { SkeletonList } from "@/components/Skeleton";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import {
  getStoredLanguage,
  getStoredLearnCount,
  getStoredReviewCount,
  LANGUAGE_NAMES,
  loadIndex,
  type ContentIndex,
  type LanguageCode,
  type LearnCount,
  type LessonMeta,
  type MemberTriple,
} from "@/lib/content";
import {
  pathwayNavigationStorage, readPathwayNavigation,
  resolvePathwayEntry, writePathwayNavigation,
} from "@/lib/pathwayNavigation";
import { projectPathwayProgress } from "@/lib/pathwayProgress";
import { deriveCoursePath } from "@/lib/pathOrder";
import {
  getPathwayCarouselWindow,
  resolvePathwaySelection,
} from "@/lib/pathwayCarousel";
import {
  findRecommendedLesson,
} from "@/lib/pathRecommendation";
import {
  groupLessonsByPathway,
  isReviewedPathwayPreview,
  loadPathwayPreview,
  deriveReviewedPathwayLessons,
  trailheadModeForPreview,
  type PathwayDefinition,
  type PathwayPreview,
} from "@/lib/pathwayPreview";
import { PRODUCT } from "@/lib/product";
import { useCourseGating, useGatingOwnerMode } from "@/lib/courseGatingState";
import { sessionAllowedByGating } from "@/lib/courseGatingSession";
import {
  buildPathwaysReturnTo,
  buildSessionUrl,
} from "@/lib/sessionNavigation";
import { getStoredReviewMode } from "@/lib/settings";
import { reviewModeForTypingPreference } from "@/lib/studyPreferences";
// A launch must respect a live suspension, so the session mode is derived from
// what typing can DO right now, not from the standing preference.
import { typingAvailableNow } from "@/lib/suspendableModalities";
import {
  BEGINNER_PATHWAY,
  createBeginnerGate,
  createBeginnerTrailLessons,
  isBeginnerPathComplete,
  loadBeginnerLessonStats,
  loadBeginnerPath,
  readBeginnerPathState,
  reduceBeginnerGate,
  writeBeginnerPathState,
  type BeginnerGate,
  type BeginnerPathData,
} from "@/lib/beginnerPath";
import { filterReportedLite } from "@/lib/scheduler";
import {
  loadUnitLearnSnapshot,
  unitLearnNewNids,
} from "@/lib/unitLearn";
import {
  trailheadSessionSelection,
} from "@/lib/trailheadSessions";
import {
  createFoundationsLessons,
  loadFoundationsPolish,
  loadCoreInjections,
  mergePathwayLessonInjections,
  withFoundationsPathway,
  type CoreInjectionsData,
  type FoundationsPolishData,
} from "@/lib/coreInjections";
import { localStore } from "@/lib/safeStorage";
import { getStoredLearningMode } from "@/lib/learningChoices";
import { OpenItNow } from "@/components/OpenItNow";
import { LoadFailedCard } from "@/components/NoticeCard";
import { COURSE_MAP_NAME } from "@/lib/courseMapNames";

// Loaded only under the next-build flag, so today's trail carries none of its art.
const LakeTrailScreen = dynamic(
  () => import("@/components/lakeTrail/LakeTrailScreen").then((module) => module.LakeTrailScreen),
  { loading: () => <LakeTrailLoading /> }
);

export default function PathwaysPage() {
  const nextBuild = useNextBuild();
  // Try again starts the whole page anew, so the lakes are asked for again too.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  if (!PRODUCT.flags.pathways) return <ClassicPathOnly />;
  return nextBuild ? <LakePathways key={attempt} onRetry={retry} /> : <PathwaysAction key={attempt} onRetry={retry} />;
}

/**
 * Lakes + new look: the trail with its lakes (frame 3m) when lakes run this
 * tree; otherwise today's pathway trail.
 */
function LakePathways({ onRetry }: { onRetry: () => void }) {
  const [lang, setLang] = useState<LanguageCode | null>(null);
  useEffect(() => setLang(getStoredLanguage()), []);
  const { data, settled } = useLakeTrailData(lang);
  if (!lang) return null;
  if (data) return <LakeTrailScreen lang={lang} data={data} />;
  return settled ? <PathwaysAction onRetry={onRetry} /> : <LakeTrailLoading />;
}

function PathwaysAction({ onRetry }: { onRetry: () => void }) {
  const [navigationOwner] = useState(getActiveAccountId);
  const router = useRouter();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [learnCount, setLearnCount] = useState<LearnCount>(5);
  const [index, setIndex] = useState<ContentIndex | null>(null);
  const [preview, setPreview] = useState<PathwayPreview | null | undefined>();
  const [beginnerData, setBeginnerData] = useState<
    BeginnerPathData | null | undefined
  >();
  const [coreInjections, setCoreInjections] = useState<
    CoreInjectionsData | null | undefined
  >();
  const [foundationsPolish, setFoundationsPolish] = useState<
    FoundationsPolishData | null | undefined
  >();
  const [beginnerGate, setBeginnerGate] = useState<BeginnerGate | null>(null);
  const [pathwaySweep, setPathwaySweep] = useState(() =>
    createPathwaySweepState()
  );
  const pathwaySweepRef = useRef(pathwaySweep);
  const [loadFailed, setLoadFailed] = useState(false);
  const [sessionUnit, setSessionUnit] = useState(1);
  const [unitNewCounts, setUnitNewCounts] = useState<
    Record<number, number> | undefined
  >();
  const [toolkitLessonStats, setToolkitLessonStats] = useState<
    Record<string, PathwayLessonStats>
  >({});
  const { summary, error: progressError, retry: retryProgress } = useCourseStateSummary(lang);
  const gatingOwnerMode = useGatingOwnerMode();
  const { state: gatingState, error: gatingError } = useCourseGating(lang, gatingOwnerMode);
  // Unlock cascade §5.1: null on an ungated tree, where everything shows.
  const gating = gatingState?.evaluation ?? null;

  const applyPathwaySweep = useCallback((event: PathwaySweepEvent) => {
    const nextState = reducePathwaySweep(pathwaySweepRef.current, event);
    pathwaySweepRef.current = nextState;
    setPathwaySweep(nextState);
  }, []);

  useEffect(() => {
    setLang(getStoredLanguage());
    setLearnCount(getStoredLearnCount());
  }, []);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    setIndex(null);
    setPreview(undefined);
    setBeginnerData(undefined);
    setCoreInjections(undefined);
    setFoundationsPolish(undefined);
    setBeginnerGate(
      createBeginnerGate(readBeginnerPathState(localStore(), lang))
    );
    setLoadFailed(false);
    void loadIndex(lang)
      .then(async (nextIndex) => {
        const [
          nextPreview,
          nextBeginnerData,
          nextCoreInjections,
          nextFoundationsPolish,
        ] =
          await Promise.all([
            loadPathwayPreview(lang, nextIndex.version),
            loadBeginnerPath(lang, nextIndex.version),
            loadCoreInjections(lang, nextIndex.version),
            loadFoundationsPolish(lang, nextIndex.version),
          ]);
        if (cancelled) return;
        setIndex(nextIndex);
        setPreview(nextPreview);
        setBeginnerData(nextBeginnerData);
        setCoreInjections(nextCoreInjections);
        setFoundationsPolish(nextFoundationsPolish);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        console.warn("load-failed", reason);
        setLoadFailed(true);
        setPreview(null);
        setBeginnerData(null);
        setCoreInjections(null);
        setFoundationsPolish(null);
      });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  const trailheadMode =
    preview === undefined ? null : trailheadModeForPreview(preview);
  const reviewedPreview =
    trailheadMode === "multi" &&
    preview &&
    isReviewedPathwayPreview(preview)
      ? preview
      : null;
  const beginnerLessons = useMemo(
    () =>
      beginnerData && index
        ? createBeginnerTrailLessons(beginnerData, index)
        : [],
    [beginnerData, index]
  );
  const foundationsLessons = useMemo(
    () =>
      reviewedPreview && index
        ? createFoundationsLessons(
            index.lessons,
            reviewedPreview,
            foundationsPolish,
            beginnerLessons
          )
        : [],
    [beginnerLessons, foundationsPolish, index, reviewedPreview]
  );
  const allDisplayPathways = useMemo(
    () =>
      reviewedPreview
        ? withFoundationsPathway(
            foundationsLessons,
            reviewedPreview,
            foundationsPolish,
            beginnerLessons
          )
        : [],
    [beginnerLessons, foundationsLessons, foundationsPolish, reviewedPreview]
  );
  // Locked pathways are not rendered (§5.1); owner mode shows the whole course.
  // Keyed on the visible set, not the evaluation object, so a re-evaluation
  // that changes nothing never resets the pathway selection.
  const visiblePathwayKey = gating && !gatingOwnerMode ? [...gating.visiblePathways].sort().join(",") : null;
  const displayPathways = useMemo(
    () => {
      if (visiblePathwayKey === null) return allDisplayPathways;
      const visible = new Set(visiblePathwayKey.split(","));
      return allDisplayPathways.filter((pathway) => visible.has(pathway.id));
    },
    [allDisplayPathways, visiblePathwayKey]
  );
  // Self-directed sees the closed pathways too, each with Open it now,
  // only under lake gating (gatingState.lakes), whose Access holds an opening;
  // the ordinary course evaluator (lakes inactive) ignores it, so no action there.
  const selfDirected = lang !== null && getStoredLearningMode(lang)?.mode === "self_directed";
  const closedDisplayPathways = selfDirected && gating && !gatingOwnerMode && gatingState?.lakes
    ? allDisplayPathways.filter((pathway) => !gating.visiblePathways.has(pathway.id))
    : [];

  useEffect(() => {
    if (!reviewedPreview || !lang || !index) return;
    const storage = pathwayNavigationStorage();
    const selectionFromLocation = () => resolvePathwayEntry(
      displayPathways,
      window.location.search,
      readPathwayNavigation(storage, lang, index.version)?.activePathwayId ?? null
    );
    const rememberSelection = (selectedId: string | null) => {
      if (!selectedId) return;
      const previous = readPathwayNavigation(storage, lang, index.version);
      writePathwayNavigation(storage, lang, {
        schema: 1, contentVersion: index.version, activePathwayId: selectedId,
        locations: previous?.locations ?? {},
      }, navigationOwner);
    };
    const initialSelection = selectionFromLocation();
    applyPathwaySweep({ type: "reset", selectedId: initialSelection });
    rememberSelection(initialSelection);
    // A `?p=` naming a pathway that is not shown falls back (to Foundations)
    // and the stale value leaves the URL (§5.1).
    const explicit = new URLSearchParams(window.location.search).getAll("p");
    if (explicit.length > 0 && initialSelection && explicit[0] !== initialSelection) {
      window.history.replaceState(window.history.state, "", buildPathwaysReturnTo(initialSelection));
    }
    const syncSelection = () => {
      const selectedId = resolvePathwaySelection(
        displayPathways,
        pathwaySweepRef.current.selectedId
      );
      const nextSelectedId = selectionFromLocation();
      rememberSelection(nextSelectedId);
      if (!nextSelectedId) return;
      const direction = shortestSweepDirection(
        displayPathways,
        selectedId,
        nextSelectedId
      );
      if (!direction) return;
      applyPathwaySweep({
        type: "select",
        selectedId: nextSelectedId,
        direction,
        reducedMotion: prefersReducedMotion(),
      });
    };
    window.addEventListener("popstate", syncSelection);
    return () => window.removeEventListener("popstate", syncSelection);
  }, [applyPathwaySweep, displayPathways, reviewedPreview, lang, index]);

  const orderedLessons = useMemo(
    () => (index ? deriveCoursePath(index.lessons).lessons : []),
    [index]
  );
  const beginnerAvailable = Boolean(
    beginnerData && beginnerLessons.length === beginnerData.lessons.length
  );
  const showBeginner = Boolean(
    !reviewedPreview && beginnerAvailable && beginnerGate && beginnerGate.view !== "normal"
  );

  useEffect(() => {
    if (orderedLessons.length === 0) return;
    let cancelled = false;
    setUnitNewCounts(undefined);
    const unitTriples = new Map<number, MemberTriple[]>();
    const seenByUnit = new Map<number, Set<string>>();
    for (const lesson of orderedLessons) {
      const triples = unitTriples.get(lesson.unit) ?? [];
      const seen = seenByUnit.get(lesson.unit) ?? new Set<string>();
      for (const triple of lesson.m) {
        if (seen.has(triple[0])) continue;
        seen.add(triple[0]);
        triples.push(triple);
      }
      unitTriples.set(lesson.unit, triples);
      seenByUnit.set(lesson.unit, seen);
    }
    void loadUnitLearnSnapshot()
      .then((snapshot) =>
        Promise.all(
          [...unitTriples.entries()].map(async ([unit, triples]) => {
            const active = await filterReportedLite(triples);
            const fresh = unitLearnNewNids(
              active.map((triple) => triple[0]),
              snapshot.reviewedNids
            );
            return [unit, fresh.length] as const;
          })
        )
      )
      .then((entries) => {
        if (!cancelled) setUnitNewCounts(Object.fromEntries(entries));
      })
      .catch(() => {
        if (!cancelled) setUnitNewCounts({});
      });
    return () => {
      cancelled = true;
    };
  }, [orderedLessons]);
  const singlePathway = useMemo<PathwayDefinition | null>(() => {
    if (showBeginner || trailheadMode !== "single" || !index || !lang) {
      return null;
    }
    const courseName = `${LANGUAGE_NAMES[lang]} course`;
    return {
      id: "course",
      label: courseName,
      official: courseName,
      themes: [...new Set(orderedLessons.map(({ theme }) => theme))],
      lesson_order: orderedLessons.map(({ id }) => id),
    };
  }, [index, lang, orderedLessons, showBeginner, trailheadMode]);
  const grouped = useMemo(
    () =>
      reviewedPreview
        ? groupLessonsByPathway(orderedLessons, reviewedPreview)
        : null,
    [orderedLessons, reviewedPreview]
  );
  const activeSummary =
    summary && index && summary.contentVersion === index.version ? summary : null;
  const resolvedSelectedId = reviewedPreview
    ? resolvePathwayEntry(displayPathways, "", pathwaySweep.selectedId)
    : null;
  const carousel = reviewedPreview
    ? getPathwayCarouselWindow(displayPathways, resolvedSelectedId)
    : null;
  const pathwayLessons = useMemo(() => {
    if (!reviewedPreview || !grouped || !index) {
      return {} as Record<string, LessonMeta[]>;
    }
    return Object.fromEntries(
      displayPathways.map((pathway) => [
        pathway.id,
        pathway.id === "foundations"
          ? foundationsLessons
          : mergePathwayLessonInjections(
              index,
              deriveReviewedPathwayLessons(
                grouped.byPathway[pathway.id] ?? [],
                pathway
              ),
              coreInjections,
              pathway.id
            ),
      ])
    );
  }, [
    coreInjections,
    displayPathways,
    foundationsLessons,
    grouped,
    index,
    reviewedPreview,
  ]);
  const courseLessonStats = useMemo(
    () =>
      Object.fromEntries(
        orderedLessons.flatMap((lesson) => {
          const state = activeSummary?.byLesson.get(lesson.id);
          return state
            ? [[
                lesson.id,
                {
                  activeCount: state.activeWordCount,
                  knownCount: state.knownCount,
                  dueCount: state.dueCount,
                  labelCounts: state.labelCounts,
                } satisfies PathwayLessonStats,
              ] as const]
            : [];
        })
      ),
    [activeSummary, orderedLessons]
  );
  useEffect(() => {
    let cancelled = false;
    if (!activeSummary || !lang || beginnerLessons.length === 0) {
      setToolkitLessonStats({});
      return;
    }
    void loadBeginnerLessonStats(beginnerLessons, activeSummary, lang)
      .then((stats) => {
        if (!cancelled) setToolkitLessonStats(stats);
      })
      .catch(() => {
        if (!cancelled) setToolkitLessonStats({});

      });
    return () => {
      cancelled = true;
    };
  }, [activeSummary, beginnerLessons, lang]);
  const pathwayOverlayStats = useMemo(
    () => activeSummary && index
      ? projectPathwayProgress(Object.values(pathwayLessons).flat(), activeSummary,
          [...index.lessons, ...(index.bonus??[]), ...(index.supplemental??[])])
      : {},
    [activeSummary, index, pathwayLessons]
  );
  const lessonStats = useMemo(
    () => ({
      ...courseLessonStats,
      ...pathwayOverlayStats,
      ...toolkitLessonStats,
    }),
    [courseLessonStats, pathwayOverlayStats, toolkitLessonStats]
  );
  const beginnerComplete = isBeginnerPathComplete(
    beginnerLessons,
    toolkitLessonStats
  );

  useEffect(() => {
    if (
      !lang ||
      !beginnerGate ||
      beginnerGate.status !== "active" ||
      !beginnerComplete
    ) {
      return;
    }
    const next = reduceBeginnerGate(beginnerGate, { type: "complete" });
    writeBeginnerPathState(localStore(), lang, next.status);
    setBeginnerGate(next);
  }, [beginnerComplete, beginnerGate, lang]);

  // Existing learners are not beginners: an undecided gate on an account
  // with substantial course progress auto-skips, so the toolkit only greets
  // genuinely new learners.
  // The threshold sits above anything the toolkit itself can produce
  // (~100 words), so a new learner mid-toolkit is never auto-skipped.
  useEffect(() => {
    if (!lang || !beginnerGate || beginnerGate.status !== "active") return;
    if (beginnerComplete) return;
    const knownWords = Object.values(courseLessonStats).reduce(
      (total, stat) => total + (stat?.knownCount ?? 0),
      0
    );
    if (knownWords < 150) return;
    const next = reduceBeginnerGate(beginnerGate, { type: "skip" });
    writeBeginnerPathState(localStore(), lang, next.status);
    setBeginnerGate(next);
  }, [beginnerComplete, beginnerGate, courseLessonStats, lang]);

  const recommendedCourseLesson = findRecommendedLesson(
    orderedLessons,
    courseLessonStats
  );
  const sessionSelection = trailheadSessionSelection(
    orderedLessons,
    courseLessonStats,
    sessionUnit,
    index?.milestoneEvery ?? 5,
    unitNewCounts
  );

  useEffect(() => {
    if (!recommendedCourseLesson?.unit) return;
    setSessionUnit(recommendedCourseLesson.unit);
  }, [lang, recommendedCourseLesson?.id, recommendedCourseLesson?.unit]);
  const activePathway = showBeginner
    ? BEGINNER_PATHWAY
    : singlePathway ?? carousel?.selected ?? null;
  const selectedLessons = showBeginner
    ? beginnerLessons
    : singlePathway
      ? orderedLessons
      : carousel
        ? pathwayLessons[carousel.selected.id] ?? []
        : [];
  const selectPathway = useCallback(
    (pathwayId: string, replace = false) => {
      if (!reviewedPreview || !lang || !index || !displayPathways.some(p=>p.id===pathwayId)) return;
      const selectedId = resolvePathwaySelection(
        displayPathways,
        pathwaySweepRef.current.selectedId
      );
      const direction = shortestSweepDirection(
        displayPathways,
        selectedId,
        pathwayId
      );
      if (!direction) return;
      applyPathwaySweep({
        type: "select",
        selectedId: pathwayId,
        direction,
        reducedMotion: prefersReducedMotion(),
      });
      const storage = pathwayNavigationStorage();
      const previous = readPathwayNavigation(storage, lang, index.version);
      writePathwayNavigation(storage, lang, {
        schema: 1, contentVersion: index.version, activePathwayId: pathwayId,
        locations: previous?.locations ?? {},
      }, navigationOwner);
      window.history[replace ? "replaceState" : "pushState"]({...window.history.state, polkuPathwaySheet: undefined}, "", buildPathwaysReturnTo(pathwayId));
    },
    [applyPathwaySweep, displayPathways, reviewedPreview, lang, index]
  );

  const skipBeginnerPath = useCallback(() => {
    if (!beginnerGate || !lang) return;
    const next = reduceBeginnerGate(beginnerGate, { type: "skip" });
    writeBeginnerPathState(localStore(), lang, next.status);
    setBeginnerGate(next);
  }, [beginnerGate, lang]);

  const leaveBeginnerPath = useCallback(() => {
    if (!beginnerGate) return;
    setBeginnerGate(reduceBeginnerGate(beginnerGate, { type: "leave" }));
  }, [beginnerGate]);

  useEffect(() => {
    const revision = pathwaySweep.sweep?.revision;
    if (revision === undefined) return;
    const timeoutId = window.setTimeout(() => {
      applyPathwaySweep({ type: "settle", revision });
    }, 420);
    return () => window.clearTimeout(timeoutId);
  }, [applyPathwaySweep, pathwaySweep.sweep?.revision]);

  const startTrailheadSession = useCallback(
    (
      lessonId: string,
      mode: "learn" | "review",
      practice = false
    ) => {
      const pathwayId=activePathway?.id;
      const saved=lang&&index?readPathwayNavigation(pathwayNavigationStorage(),lang,index.version):null;
      const returnTo=pathwayId?buildPathwaysReturnTo(pathwayId,saved?.locations[pathwayId]?.lessonId):"/pathways";
      const navigate=window.history.state?.polkuPathwaySheet?router.replace:router.push;
      navigate(
        buildSessionUrl({
          lessonId,
          mode,
          count:
            mode === "learn"
              ? learnCount
              : practice
                ? "all"
                : getStoredReviewCount(),
          ...(mode === "review"
            ? {
                rmode: reviewModeForTypingPreference(
                  getStoredReviewMode(),
                  typingAvailableNow()
                ),
              }
            : {}),
          ...(practice ? { scope: "practice" as const } : {}),
          exerciseTypes:getStoredExerciseTypes(),
          ...(pathwayId?{pathwayId}:{}),
          origin: "pathways",
          returnTo,
        })
      );
    },
    [learnCount, activePathway?.id, router, lang, index]
  );

  if (!lang) return null;
  if (loadFailed) return (
    <main className="mx-auto w-full max-w-md px-6 pb-8">
      <LoadFailedCard what={`the ${COURSE_MAP_NAME}`} heading="h1" onRetry={onRetry} />
    </main>
  );
  if (!activePathway || !index || (!gatingState && !gatingError)) return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8">
      <SkeletonList rows={6} />
    </main>
  );
  const reviewCount = getStoredReviewCount();
  const options = showBeginner
    ? [{pathway:BEGINNER_PATHWAY,lessons:beginnerLessons}]
    : singlePathway ? [{pathway:singlePathway,lessons:orderedLessons}]
    : displayPathways.map(pathway=>({pathway,lessons:pathwayLessons[pathway.id]??[]}));
  // A tree-3 course has no unit or milestone sessions, so it offers none.
  const tree3 = index.library_tree?.schema_version === 3;
  const unitSessions = !tree3 && !showBeginner && sessionSelection !== null;
  const canSkipBeginner = showBeginner && beginnerGate?.status === "active";
  const canLeaveBeginner = showBeginner && beginnerGate?.view === "revisit";
  const hasExtra = closedDisplayPathways.length > 0 || unitSessions || canSkipBeginner || canLeaveBeginner;
  const stored = readPathwayNavigation(pathwayNavigationStorage(),lang,index.version);
  return <ForestPathwayExperience
    key={lang+":"+index.version+":"+activePathway.id}
    language={lang} pathway={activePathway} pathways={options} lessons={selectedLessons}
    stats={showBeginner?toolkitLessonStats:lessonStats}
    initialLocation={stored?.locations[activePathway.id]??null}
    storedLocations={stored?.locations}
    learnCount={learnCount} reviewCount={reviewCount} onLearnCountChange={setLearnCount}
    onPathwayChange={selectPathway}
    progressError={progressError ?? (activeSummary?.lessonErrors.size ? "Some lesson progress could not be loaded." : null)} onRetryProgress={retryProgress}
    onLocationChange={location=>{
      const storage=pathwayNavigationStorage(),previous=readPathwayNavigation(storage,lang,index.version);
      return writePathwayNavigation(storage,lang,{
        schema:1,contentVersion:index.version,
        activePathwayId:previous?.activePathwayId??activePathway.id,
        locations:{...previous?.locations,[activePathway.id]:location},
      }, navigationOwner);
    }}
    onResume={(href,replace)=>{if(replace)router.replace(href);else router.push(href);}}
    onLaunch={(lesson,mode,practice,replace)=>{
      const url=buildSessionUrl({
        lessonId:lesson.id,mode,count:mode==="learn"?learnCount:practice?"all":reviewCount,
        ...(mode==="review"?{rmode:reviewModeForTypingPreference(getStoredReviewMode(),typingAvailableNow())}:{}),
        ...(practice?{scope:"practice" as const}:{}),
        exerciseTypes:getStoredExerciseTypes(),origin:"pathways",
        returnTo:buildPathwaysReturnTo(activePathway.id,lesson.id),pathwayId:activePathway.id,
      });
      if(replace)router.replace(url);else router.push(url);
    }}
    canStart={gating?.canStart}
    extraHasUnits={!tree3}
    extra={hasExtra?<div className="flex flex-col gap-3 py-3">
      {closedDisplayPathways.map(pathway=><div key={pathway.id} data-mode-closed="" className="flex items-center justify-between gap-3">
        <span>{pathway.label}</span>
        <OpenItNow lang={lang} unlock={`pathway:${pathway.id}`} className="min-h-11 rounded-xl border px-3" />
      </div>)}
      {unitSessions&&sessionSelection&&<>
        <label className="flex items-center justify-between gap-3">Unit
          <select className="min-h-11 min-w-11 px-2" aria-label="Course unit" value={sessionUnit} onChange={event=>setSessionUnit(Number(event.target.value))}>
            {sessionSelection.units.map(unit=><option key={unit} value={unit}>{unit}</option>)}
          </select>
        </label>
        <p>{sessionSelection.unitNew??"Unknown"} new / {sessionSelection.unitDue} due</p>
        {sessionAllowedByGating({lessonId:sessionSelection.unitLearnId,params:new URLSearchParams(),evaluation:gating,index})&&<button className="min-h-11 rounded-xl border px-3" onClick={()=>startTrailheadSession(sessionSelection.unitLearnId,"learn")}>Learn unit</button>}
        <button className="min-h-11 rounded-xl border px-3" onClick={()=>startTrailheadSession(sessionSelection.unitReviewId,"review")}>Review unit</button>
        <button className="min-h-11 rounded-xl border px-3" onClick={()=>startTrailheadSession(sessionSelection.milestoneId,"review",sessionSelection.milestoneDue===0)}>
          {sessionSelection.milestoneDue>0?"Review":"Practice"} units {sessionSelection.milestoneFirstUnit}–{sessionSelection.milestoneLastUnit}
        </button>
      </>}
      {canSkipBeginner&&<button className="min-h-11" onClick={skipBeginnerPath}>I know the basics — skip</button>}
      {canLeaveBeginner&&<button className="min-h-11" onClick={leaveBeginnerPath}>Back to pathways</button>}
    </div>:undefined}
  />;
}

function shortestSweepDirection(
  pathways: readonly PathwayDefinition[],
  selectedId: string | null,
  targetId: string | null
): PathwaySweepDirection | null {
  if (!selectedId || !targetId) return null;
  if (selectedId === targetId) return null;
  const targetIndex = pathways.findIndex(({ id }) => id === targetId);
  const selectedIndex = pathways.findIndex(({ id }) => id === selectedId);
  if (targetIndex < 0 || selectedIndex < 0) return null;
  const clockwise = (targetIndex - selectedIndex + pathways.length) %
    pathways.length;
  const counterclockwise = (selectedIndex - targetIndex + pathways.length) %
    pathways.length;
  return clockwise <= counterclockwise ? "right" : "left";
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function ClassicPathOnly() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-8">
      <h1 className="font-(family-name:--font-display) text-2xl font-extrabold tracking-tight">
        Path
      </h1>
      <p className="text-sm text-(--color-text-dim)">
        Pathways are not enabled for this product.
      </p>
      <Link href="/pathways" className="font-bold text-(--color-accent)">
        Open Path
      </Link>
    </main>
  );
}
