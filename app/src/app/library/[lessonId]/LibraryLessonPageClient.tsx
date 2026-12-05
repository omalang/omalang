"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useRouteId } from "@/lib/offline/routeId";
import Link from "next/link";
import {
  loadIndex,
  findLessonMeta,
  resolveSessionLesson,
  getStoredLanguage,
  type Lesson,
  type LessonMeta,
  type LanguageCode,
} from "@/lib/content";
import { filterReported } from "@/lib/scheduler";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import { gatingPathwayLabels, useCourseGating, useGatingOwnerMode } from "@/lib/courseGatingState";
import { lessonLockReason, lockAction } from "@/lib/lockReasons";
import { getStoredReviewMode } from "@/lib/settings";
import {
  buildLibraryReturnTo,
  buildSessionUrl,
  parseSessionPathwayId,
} from "@/lib/sessionNavigation";
import { lakelandRouteActive, pathwayMapHref } from "@/lib/courseMapLinks";
import { OPEN_COURSE_MAP } from "@/lib/courseMapNames";
import { SkeletonList } from "@/components/Skeleton";
import { NoteRowItem, type NoteRow } from "@/components/LessonNoteRow";
import { LessonAdvancedDetails } from "@/components/LessonAdvancedDetails";
import { LessonLockNote } from "@/components/LessonLockNote";
import { readSystemPlacement } from "@/lib/placement";
import {
  createBeginnerTrailLessons,
  isBeginnerLessonId,
  loadBeginnerPath,
  resolveBeginnerSessionLesson,
} from "@/lib/beginnerPath";
import {
  filterFoundationsMembers,
  lessonInjections,
  loadCoreInjections,
  loadFoundationsPolish,
} from "@/lib/coreInjections";
import { hydrateNids } from "@/lib/customLesson";
import { ThemeIcon } from "@/components/ThemeIcon";
import { useNextBuild } from "@/hooks/useNextBuild";
import { BrowseLookBoundary } from "@/components/BrowseLookBoundary";
import { useBrowseLook } from "@/components/BrowseLook";
import { BackChevron, BrowseLoading } from "@/components/BrowseParts";
import { libraryLearnHref } from "@/components/lakeTrail/lessonLaunch";
import { practiceAvailableText, REVIEW_LESSON_LABEL } from "../libraryLabels";

/**
 * Show every card in the lesson, including cards that are not due. Learners can start study
 * from this view.
 */

type LockState = ReturnType<typeof lessonLockReason>;

type CourseRoute = {
  pathwayId: string | null;
  href: ReturnType<typeof pathwayMapHref>;
  label: string;
};

export interface LessonDetailViewProps {
  lang: LanguageCode | null;
  nextBuild: boolean;
  lesson: Lesson | null;
  lessonMeta: LessonMeta | null;
  rows: NoteRow[] | null;
  error: string | null;
  lock: LockState;
  labels: ReadonlyMap<string, string>;
  lakeland: boolean;
  learnAllowed: boolean;
  showJourneyLink: boolean;
  route: CourseRoute;
  newCount: number;
  practiceCount: number;
  ownRows: NoteRow[];
  injectedRows: NoteRow[];
  onLearn: (newCount: number) => void;
  onPractice: () => void;
}

export default function LibraryLessonPage() {
  return (
    <Suspense fallback={null}>
      <LibraryLessonInner />
    </Suspense>
  );
}

function LibraryLessonInner() {
  const routeId = useRouteId("/library/[lessonId]");
  const router = useRouter();
  const searchParams = useSearchParams();
  const lessonId = decodeURIComponent(routeId);
  const pathwayId = parseSessionPathwayId(searchParams);

  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [lessonMeta, setLessonMeta] = useState<LessonMeta | null>(null);
  const [rows, setRows] = useState<NoteRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { summary, error: courseStateError } = useCourseStateSummary(lang);
  const gatingOwnerMode = useGatingOwnerMode();
  const { state: gatingState, error: gatingError } = useCourseGating(lang, gatingOwnerMode);
  const gating = gatingState?.evaluation ?? null;
  // §5.1: while gating is unknown, offer no Learn; on an ungated tree, always.
  const learnAllowed = gatingState ? !gating || gating.canStart(lessonId) : false;
  const lock = lessonLockReason({ state: gatingState, failed: gatingError, lessonId });
  const nextBuild = useNextBuild();

  useEffect(() => {
    setLang(getStoredLanguage());
  }, []);

  useEffect(() => {
    if (!lang) return;
    setLesson(null);
    setLessonMeta(null);
    setRows(null);
    setError(null);
  }, [lang, lessonId]);

  useEffect(() => {
    if (!lang) return;
    if (!summary) {
      if (courseStateError) setError(courseStateError);
      return;
    }
    let cancelled = false;
    setError(courseStateError);

    loadIndex(lang)
      .then(async (index) => {
        if (cancelled) return;
        const [beginner, coreInjections, foundationsPolish] = await Promise.all([
          isBeginnerLessonId(lessonId)
            ? loadBeginnerPath(lang, index.version)
            : Promise.resolve(null),
          pathwayId
            ? loadCoreInjections(lang, index.version)
            : Promise.resolve(null),
          pathwayId === "foundations"
            ? loadFoundationsPolish(lang, index.version)
            : Promise.resolve(null),
        ]);
        const meta = beginner
          ? createBeginnerTrailLessons(beginner, index).find(
              (candidate) => candidate.id === lessonId
            )
          : findLessonMeta(index, lessonId);
        const found = beginner
          ? await resolveBeginnerSessionLesson(index, lessonId, beginner)
          : await resolveSessionLesson(index, lessonId);
        if (!found || !meta) {
          setError(`Lesson not found: ${lessonId}`);
          return;
        }
        if (cancelled) return;
        const assignments = lessonInjections(
          coreInjections,
          pathwayId,
          lessonId
        );
        const ownNids = new Set(found.members.map(({ nid }) => nid));
        const injectedMembers = await hydrateNids(
          index,
          assignments.map(({ nid }) => nid)
        );
        const effectiveMembers = filterFoundationsMembers(
          [
            ...found.members,
            ...injectedMembers.filter(({ nid }) => !ownNids.has(nid)),
          ],
          foundationsPolish,
          pathwayId,
          lessonId
        );
        const effectiveLesson = { ...found, members: effectiveMembers };
        const injectedNids = new Set(injectedMembers.map(({ nid }) => nid));
        setLesson(effectiveLesson);
        setLessonMeta(meta);

        // Error-reported cards are out of the system until fixed — same filter
        // sessions use, so the list matches what a study session would show.
        const active = await filterReported(effectiveMembers, lang);
        if (cancelled) return;
        const lessonError = summary.lessonErrors.get(lessonId);
        if (lessonError) setError(lessonError);
        setRows(
          active.map((member) => ({
            member,
            state: summary.schedulerByNid.get(member.nid)?.label ?? "new",
            due: summary.dueNids.has(member.nid),
            injected: injectedNids.has(member.nid) && !ownNids.has(member.nid),
          }))
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [lang, lessonId, pathwayId, summary, courseStateError]);

  // I1: the learner's stored Learn count, like every other learn entry, never the lesson's new-word count.
  const startLearn = useCallback(() => {
    router.push(libraryLearnHref(lessonId, pathwayId));
  }, [router, lessonId, pathwayId]);

  const startPractice = useCallback(() => {
    router.push(
      buildSessionUrl({
        lessonId,
        mode: "review",
        scope: "practice",
        count: "all",
        rmode: getStoredReviewMode(),
        origin: "library",
        returnTo: buildLibraryReturnTo(lessonId),
        ...(pathwayId ? { pathwayId } : {}),
      })
    );
  }, [router, lessonId, pathwayId]);

  const newCount = rows?.filter((r) => r.state === "new").length ?? 0;
  const practiceCount = rows ? rows.length - newCount : 0;
  const ownRows = rows?.filter((row) => !row.injected) ?? [];
  const injectedRows = rows?.filter((row) => row.injected) ?? [];

  const lakeland = lakelandRouteActive(nextBuild, gatingState);
  const labels = gatingPathwayLabels(gatingState?.gating ?? null);
  const showJourneyLink = !(
    newCount > 0 &&
    lock &&
    lockAction(lock, { labels, lakeland })?.kind === "link"
  );
  const candidate = pathwayId ?? gating?.pathwayOf(lessonId) ?? null;
  let visible = false;
  if (gatingState) {
    if (gatingState.evaluation) {
      visible = Boolean(
        candidate &&
          (gatingState.evaluation.visiblePathways.has(candidate) || gatingOwnerMode)
      );
    } else {
      visible = Boolean(candidate);
    }
  }
  const route = {
    pathwayId: visible ? candidate : null,
    href: pathwayMapHref({ pathwayId: candidate, visible, lakeland }),
    label:
      visible && candidate
        ? "Open " + (labels.get(candidate) ?? candidate)
        : OPEN_COURSE_MAP,
  };

  return (
    <BrowseLookBoundary nextBuild={nextBuild}>
      <LessonDetailView
        lang={lang}
        nextBuild={nextBuild}
        lesson={lesson}
        lessonMeta={lessonMeta}
        rows={rows}
        error={error}
        lock={lock}
        labels={labels}
        lakeland={lakeland}
        learnAllowed={learnAllowed}
        showJourneyLink={showJourneyLink}
        route={route}
        newCount={newCount}
        practiceCount={practiceCount}
        ownRows={ownRows}
        injectedRows={injectedRows}
        onLearn={startLearn}
        onPractice={startPractice}
      />
    </BrowseLookBoundary>
  );
}

export function LessonDetailView({
  lang,
  nextBuild,
  lesson,
  lessonMeta,
  rows,
  error,
  lock,
  labels,
  lakeland,
  learnAllowed,
  showJourneyLink,
  route,
  newCount,
  practiceCount,
  ownRows,
  injectedRows,
  onLearn,
  onPractice,
}: LessonDetailViewProps) {
  const look = useBrowseLook();
  const s = look.styles;
  // Classes only one look defines keep that look's name, read only in its own branch: lk for the new look, styles for today's.
  const lk = s;
  const styles = s;
  if (!lang) return null;

  // The lesson's P, C, G, F: under the heading today; last in the new look,
  // after the actions and the words.
  const advanced = lessonMeta && (
    <div className={s.detailAdvanced}>
      <LessonAdvancedDetails
        systemPlacement={readSystemPlacement(lessonMeta)}
        conceptualPriority={
          lessonMeta.conceptual_priority ?? lessonMeta.cc
        }
        pooledFrequency={lessonMeta.pooled_frequency}
        termFrequency={lessonMeta.term_frequency ?? lessonMeta.f}
      />
    </div>
  );

  return (
    <main className={s.page}>
      <header className={s.detailHeader}>
        {nextBuild ? (
          <Link href="/library" className={lk.backLink}>
            <BackChevron />
            Library
          </Link>
        ) : (
          <Link
            href="/library"
            className={styles.backLink}
          >
            <span aria-hidden>‹</span> Library
          </Link>
        )}
        <p className={s.eyebrow}>Lesson detail</p>
        <h1 className={`${s.pageTitle} ${s.detailTitle}`}>
          {lesson?.title ?? "…"}
        </h1>
        {rows && (
          <p className={s.detailStats}>
            {rows.length} {rows.length === 1 ? "note" : "notes"}
            {" · "}
            {newCount} new {" · "} {practiceAvailableText(practiceCount)}
          </p>
        )}
        {showJourneyLink && (
          <Link href={route.href} className={s.openTrail} data-course-map-link={route.pathwayId ?? "overview"}>{route.label}</Link>
        )}
      </header>

      {!nextBuild && advanced}

      {error && (
        <p className={s.notice} role="alert">
          {error}
        </p>
      )}

      {!error && !rows && (nextBuild ? <BrowseLoading rows={8} /> : <SkeletonList rows={8} />)}

      {rows && rows.length > 0 && (
        <>
          {/* Study actions stay available on demand. Learn covers New notes;
              Practice rehearses non-New notes even when nothing is due. */}
          <div className={s.detailActions}>
            {newCount > 0 && lock && (
              <LessonLockNote reason={lock} labels={labels} lakeland={lakeland} look={look} />
            )}
            {newCount > 0 && learnAllowed && (nextBuild ? (
              <button
                type="button"
                onClick={() => onLearn(newCount)}
                className={lk.learnAction}
              >
                Learn {newCount} new
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onLearn(newCount)}
                className={styles.learnAction}
                style={{ background: "var(--color-accent-gradient)" }}
              >
                Learn {newCount} new
              </button>
            ))}
            {practiceCount > 0 && (
              <button
                type="button"
                onClick={onPractice}
                className={s.practiceAction}
                data-review-lesson=""
              >
                {REVIEW_LESSON_LABEL}
              </button>
            )}
          </div>

          <ul className={s.noteList}>
            {ownRows.map((row) => (
              <NoteRowItem key={row.member.nid} row={row} lang={lang} />
            ))}
            {injectedRows.length > 0 && (
              <li className={s.coreDivider}>
                <span className="h-px flex-1 bg-(--color-cloudberry)/30" />
                <ThemeIcon icon="lantern" size={13} />
                <span>Core essentials</span>
                <span className="h-px flex-1 bg-(--color-cloudberry)/30" />
              </li>
            )}
            {injectedRows.map((row) => (
              <NoteRowItem key={row.member.nid} row={row} lang={lang} />
            ))}
          </ul>
        </>
      )}

      {rows && rows.length === 0 && (
        <p className={`${s.emptyState} ${s.state}`}>
          No notes in this lesson.
        </p>
      )}

      {nextBuild && advanced}
    </main>
  );
}


