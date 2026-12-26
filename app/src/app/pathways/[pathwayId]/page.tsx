"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import { SettingsButton } from "@/components/HeaderButtons";
import { PathwayLoading, PathwayNotice } from "@/components/lakeTrail/TrailLoading";
import { useLakeTrailData } from "@/components/lakeTrail/lakeTrailData";
import { SkeletonList } from "@/components/Skeleton";
import { ThemeIcon } from "@/components/ThemeIcon";
import { LessonRow } from "@/components/PathwayLessonRow";
import { ProgressDetails } from "@/components/ProgressExplain";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import { useNextBuild } from "@/hooks/useNextBuild";
import {
  getStoredLanguage,
  loadIndex,
  type ContentIndex,
  type LanguageCode,
} from "@/lib/content";
import { deriveCoursePath } from "@/lib/pathOrder";
import {
  aggregatePathwayProgress,
  groupLessonsByPathway,
  isReviewedPathwayPreview,
  loadPathwayPreview,
  deriveReviewedPathwayLessons,
  type PathwayPreview,
} from "@/lib/pathwayPreview";
import { useRouteId } from "@/lib/offline/routeId";
import { createPathwaySessionTrail } from "@/lib/pathwaySessionTrail";
import { PRODUCT } from "@/lib/product";
import { buildPathwaysReturnTo } from "@/lib/sessionNavigation";
import { pathwayLake, useCourseGating, useGatingOwnerMode } from "@/lib/courseGatingState";
import { OpenItNow } from "@/components/OpenItNow";
import { LoadFailedCard, NoticeCard } from "@/components/NoticeCard";
import { OPEN_COURSE_MAP } from "@/lib/courseMapNames";

// Loaded only under the next-build flag, so today's page carries none of it.
const PathwayScreen = dynamic(
  () => import("@/components/lakeTrail/PathwayScreen").then((module) => module.PathwayScreen),
  { loading: () => <PathwayLoading /> }
);

export default function PathwayDetailPage() {
  const nextBuild = useNextBuild();
  // Try again starts the whole page anew, so the lakes are asked for again too.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  if (!PRODUCT.flags.pathways) return <ClassicPathOnly />;
  return nextBuild ? <LakePathwayDetail key={attempt} onRetry={retry} /> : <PathwayDetail key={attempt} onRetry={retry} />;
}

/**
 * Lakes + new look: the pathway screen (frame 3l) when lakes run this tree;
 * otherwise today's pathway page.
 */
function LakePathwayDetail({ onRetry }: { onRetry: () => void }) {
  const pathwayId = useRouteId("/pathways/[pathwayId]");
  const [lang, setLang] = useState<LanguageCode | null>(null);
  useEffect(() => setLang(getStoredLanguage()), []);
  const { data, settled } = useLakeTrailData(lang);
  if (!lang) return null;
  if (data) return <PathwayScreen lang={lang} pathwayId={pathwayId} data={data} />;
  return settled ? <PathwayDetail onRetry={onRetry} /> : <PathwayLoading />;
}

function PathwayDetail({ onRetry }: { onRetry: () => void }) {
  const nextBuild = useNextBuild();
  const pathwayId = useRouteId("/pathways/[pathwayId]");
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [index, setIndex] = useState<ContentIndex | null>(null);
  const [preview, setPreview] = useState<PathwayPreview | null | undefined>();
  const [loadFailed, setLoadFailed] = useState(false);
  const { summary } = useCourseStateSummary(lang);
  const gatingOwnerMode = useGatingOwnerMode();
  const { state: gatingState } = useCourseGating(lang, gatingOwnerMode);
  const gating = gatingState?.evaluation ?? null;

  useEffect(() => setLang(getStoredLanguage()), []);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    setIndex(null);
    setPreview(undefined);
    setLoadFailed(false);
    void loadIndex(lang)
      .then(async (nextIndex) => {
        const nextPreview = await loadPathwayPreview(lang, nextIndex.version);
        if (cancelled) return;
        setIndex(nextIndex);
        setPreview(nextPreview);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        console.warn("load-failed", reason);
        setLoadFailed(true);
        setPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  const orderedLessons = useMemo(() => {
    return index
      ? deriveCoursePath(index.lessons).lessons
      : [];
  }, [index]);
  const grouped = useMemo(
    () => (preview ? groupLessonsByPathway(orderedLessons, preview) : null),
    [orderedLessons, preview]
  );
  const pathway = preview?.pathways.find((candidate) => candidate.id === pathwayId &&
    (!gating || gatingOwnerMode || gating.visiblePathways.has(candidate.id)));
  // Lake checkpoints: a pathway not open yet names the lake that opens it.
  const closedAtLake = !pathway && preview?.pathways.some((candidate) => candidate.id === pathwayId)
    ? pathwayLake(gatingState, pathwayId)
    : null;
  const lessons = useMemo(() => {
    if (!pathway || !grouped || !preview) return [];
    if (pathway.id === "foundations" && isReviewedPathwayPreview(preview)) {
      return createPathwaySessionTrail(orderedLessons, preview, pathway.id);
    }
    return deriveReviewedPathwayLessons(
      grouped.byPathway[pathway.id] ?? [],
      pathway
    );
  }, [grouped, orderedLessons, pathway, preview]);
  const activeSummary =
    summary && index && summary.contentVersion === index.version ? summary : null;
  const progress = activeSummary
    ? aggregatePathwayProgress(lessons, activeSummary.byLesson)
    : null;

  if (!lang) return null;

  // What stands in place of the pathway: it couldn't load, isn't there, or isn't open yet.
  const instead = loadFailed ? <LoadFailedCard what="this pathway" heading="h1" onRetry={onRetry} />
    : preview === null ? <PathwayUnavailable message="This content version does not have a current provisional grouping." />
    : preview && !pathway ? (
      <PathwayUnavailable
        message={closedAtLake
          ? `This pathway opens at checkpoint ${closedAtLake.index}.`
          : "That pathway is not part of the current pathway map."}
      />
    ) : null;
  const openNow = preview && !pathway && closedAtLake ? (
    <OpenItNow lang={lang} unlock={`pathway:${pathwayId}`} look="main" className="inline-flex items-center justify-center self-center px-5" />
  ) : null;
  if (nextBuild && instead) return <PathwayNotice>{instead}{openNow}</PathwayNotice>;
  if (nextBuild && preview === undefined) return <PathwayLoading />;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-5 px-4 py-8">
      <header className="flex flex-col gap-3">
        <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
          <Link
            href={buildPathwaysReturnTo(pathwayId)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-2 text-sm font-bold text-(--color-text-dim) transition-colors hover:text-(--color-text)"
          >
            <span aria-hidden>‹</span> Pathways
          </Link>
          <div className="flex items-center gap-2">
            <SettingsButton />
          </div>
        </div>

        {pathway && (
          <div className="rounded-[28px] border border-(--color-border-hairline) bg-(--color-surface) p-5">
            <div className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-(--color-surface-raised) text-(--color-accent)">
              <ThemeIcon theme={pathway.id} title={pathway.label} size={24} />
            </div>
            {pathway.official && (
              <p className="text-xs font-extrabold uppercase tracking-[0.16em] text-(--color-text-faint)">
                {pathway.official}
              </p>
            )}
            <h1 className="mt-1 break-normal font-(family-name:--font-display) text-base font-extrabold leading-tight tracking-tight sm:text-3xl">
              {pathway.label}
            </h1>
            <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm font-bold text-(--color-text-dim)">
              <span>{lessons.length} {lessons.length === 1 ? "lesson" : "lessons"}</span>
              {progress && (
                <>
                  <span>{progress.known} known · {progress.remaining} remaining</span>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      {preview === undefined && !loadFailed && <SkeletonList rows={7} />}

      {instead}
      {openNow}

      {preview && pathway && grouped && (
        <>
          <section className="flex flex-col gap-2" aria-labelledby="pathway-lessons-heading">
            <div className="flex items-end justify-between gap-3 px-1">
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-[0.16em] text-(--color-accent-pop)">
                  {pathway.id === "foundations" && isReviewedPathwayPreview(preview)
                    ? "Foundations order"
                    : "Personalized order"}
                </p>
                <h2 id="pathway-lessons-heading" className="font-(family-name:--font-display) text-xl font-extrabold">
                  Lessons
                </h2>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-(--color-text-faint)">
                  {pathway.id === "foundations" && isReviewedPathwayPreview(preview)
                    ? "Lessons follow the Foundations sequence."
                    : "Your lesson priorities shape this pathway’s order."}
                </p>
              </div>
            </div>
            {lessons.length > 0 ? (
              <>
                <ul className="flex flex-col gap-2">
                  {lessons.map((lesson) => (
                    <LessonRow
                      key={lesson.id}
                      lesson={lesson}
                      preview={preview}
                      state={activeSummary?.byLesson.get(lesson.id)}
                      returnTo={buildPathwaysReturnTo(pathway.id)}
                      canStart={gatingState ? !gating || gating.canStart(lesson.id) : false}
                    />
                  ))}
                </ul>
                <ProgressDetails className="mt-3 text-sm" />
              </>
            ) : (
              <p className="rounded-2xl bg-(--color-surface) px-4 py-6 text-center text-sm text-(--color-text-dim)">
                No lessons are grouped here yet.
              </p>
            )}
          </section>

          {!gating && <section className="border-t border-(--color-border-hairline) pt-5" aria-labelledby="unsorted-heading">
            <details className="group rounded-[24px] bg-(--color-surface) p-4">
              <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 font-bold">
                <span>
                  <span id="unsorted-heading" className="block font-(family-name:--font-display) text-lg font-extrabold">
                    Unsorted
                  </span>
                  <span className="block text-xs font-semibold text-(--color-text-faint)">
                    Draft themes without a pathway
                  </span>
                </span>
                <span className="rounded-full bg-(--color-surface-raised) px-2.5 py-1 text-xs font-extrabold tabular-nums text-(--color-text-dim)">
                  {grouped.unsorted.length}
                </span>
              </summary>
              <ul className="mt-3 flex flex-col gap-2">
                {grouped.unsorted.map((lesson) => (
                  <LessonRow
                    key={lesson.id}
                    lesson={lesson}
                    preview={preview}
                    state={activeSummary?.byLesson.get(lesson.id)}
                    returnTo={buildPathwaysReturnTo(pathway.id)}
                    canStart
                  />
                ))}
              </ul>
            </details>
          </section>}
        </>
      )}
    </main>
  );
}


/** A pathway that isn't there, or isn't open yet: nothing to try again. */
function PathwayUnavailable({ message }: { message: string }) {
  return (
    <NoticeCard heading="h1" title="Pathway unavailable" line={message} primary={{ label: OPEN_COURSE_MAP, href: "/pathways" }} />
  );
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
