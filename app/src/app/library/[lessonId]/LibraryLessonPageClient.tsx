"use client";

import { UkrainianTextRuns } from "@/components/UkrainianTextRuns";

import { Suspense, useCallback, useEffect, useState } from "react";
import { lessonSuccessor } from "@/lib/simpleTreeContinuity";
import { useRouter, useSearchParams } from "next/navigation";
import { PRODUCT } from "@/lib/product";
import { useRouteId } from "@/lib/offline/routeId";
import Link from "next/link";
import {
  loadIndex,
  findLessonMeta,
  resolveSessionLesson,
  lessonLinkLanguage,
  getStoredLanguage,
  type Lesson,
  type LessonMeta,
  type LanguageCode,
} from "@/lib/content";
import { filterReported } from "@/lib/scheduler";
import { teachingKey } from "@/lib/teaching";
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
import { LoadFailedCard } from "@/components/NoticeCard";
import { NoteRowItem, type NoteRow } from "@/components/LessonNoteRow";
import { LessonLockNote } from "@/components/LessonLockNote";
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
import { lessonButtonLabel } from "@/lib/learnerTerms";
import { practiseFamiliarLabel, lessonDetailStats, PRACTICE_NOTE, SCHEDULED_REVIEW_LINK } from "../libraryLabels";

/**
 * Lists EVERY note in the lesson regardless of due status: target term + its
 * English sense block + a
 * per-note state badge using the same five buckets as Home.
 *
 * Two on-demand study entries, matching the two card lifecycles:
 *  - LEARN launches the normal learning gauntlet over the lesson's NEW
 *    notes (records graduation learning evidence, exactly as the Path does).
 *  - PRACTICE launches a review over the non-New notes regardless of
 *    due date, as a non-recording rehearsal (see the practice decision in
 *    src/app/session/[lessonId]/SessionPageClient.tsx — ahead-of-schedule grades are
 *    logged but excluded from FSRS replay, so they never distort scheduling).
 *
 * List only the taught term and its English senses. Synonyms help with typing and appear on review flips.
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
  notice?: string | null;
  onRetryLoad: () => void;
  lock: LockState;
  labels: ReadonlyMap<string, string>;
  lakeland: boolean;
  learnAllowed: boolean;
  showJourneyLink: boolean;
  route: CourseRoute;
  /** @deprecated The launch handler reads the batch size at click time. */
  learnCount?: number;
  dueTotal: number;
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
  const linkedLesson = PRODUCT.id === "omalang" ? lessonId : null;
  const pathwayId = parseSessionPathwayId(searchParams);

  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [lessonMeta, setLessonMeta] = useState<LessonMeta | null>(null);
  const [rows, setRows] = useState<(NoteRow & { owned: boolean })[] | null>(null);
  // `error`: the lesson couldn't load, and may on another try. `notice`: a line that trying again won't change.
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { summary, error: courseStateError, retry: retrySummary } = useCourseStateSummary(lang);
  const gatingOwnerMode = useGatingOwnerMode();
  const { state: gatingState, error: gatingError } = useCourseGating(lang, gatingOwnerMode);
  const gating = gatingState?.evaluation ?? null;
  // §5.1: while gating is unknown, offer no Learn; on an ungated tree, always.
  const learnAllowed = gatingState ? !gating || gating.canStart(lessonId) : false;
  const lock = lessonLockReason({ state: gatingState, failed: gatingError, lessonId });
  const nextBuild = useNextBuild();

  useEffect(() => {
    setLang((linkedLesson === null ? null : lessonLinkLanguage(linkedLesson)) ?? getStoredLanguage());
  }, [linkedLesson]);

  useEffect(() => {
    if (!lang) return;
    setLesson(null);
    setLessonMeta(null);
    setRows(null);
    setError(null);
    setNotice(null);
  }, [lang, lessonId]);

  useEffect(() => {
    if (!lang) return;
    if (!summary) {
      if (courseStateError) setError(courseStateError);
      return;
    }
    let cancelled = false;
    setError(courseStateError);
    setNotice(null);

    loadIndex(lang)
      .then(async (index) => {
        if (cancelled) return;
        const successor = lessonSuccessor(index,lessonId);
        if (successor) {
          router.replace("/library/"+encodeURIComponent(successor)+window.location.search);
          return;
        }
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
          setNotice(`Lesson not found: ${lessonId}`);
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
        const candidates = effectiveMembers.map((member) => {
          const slot = meta.teaching || index.library_tree?.schema_version === 3 ? meta.m.findIndex(([nid]) => nid === member.nid) : -1;
          if (index.library_tree?.schema_version === 3 && slot < 0) throw Error("Unverified word");
          const key = slot < 0 ? member.nid : teachingKey(index, meta.m[slot]);
          const owned = !meta.teaching || meta.teaching[slot]?.review_of === null;
          // Filter by the player's key, retaining the wire member for display.
          return { ...member, nid: key, member, owned };
        });
        const active = await filterReported(candidates, lang);
        if (cancelled) return;
        const lessonError = summary.lessonErrors.get(lessonId);
        if (lessonError) setNotice(lessonError);
        setRows(
          active.map(({ member, nid: key, owned }) => ({
            member,
            owned,
            state: summary.schedulerByNid.get(key)?.label ?? "new",
            due: summary.dueNids.has(key),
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
  }, [lang, lessonId, pathwayId, summary, courseStateError, attempt]);

  const retryLoad = useCallback(() => {
    setError(null);
    if (courseStateError) retrySummary();
    else setAttempt((n) => n + 1);
  }, [courseStateError, retrySummary]);

  // The learner's stored Learn count, like every other learn entry, never the lesson's new-word count.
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

  const newCount = rows?.filter((r) => r.owned && r.state === "new").length ?? 0;
  const practiceCount = rows?.filter((r) => r.state !== "new").length ?? 0;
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
        notice={notice}
        onRetryLoad={retryLoad}
        lock={lock}
        labels={labels}
        lakeland={lakeland}
        learnAllowed={learnAllowed}
        showJourneyLink={showJourneyLink}
        route={route}
        dueTotal={summary?.totals.dueCount ?? 0}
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
  notice = null,
  onRetryLoad,
  lock,
  labels,
  lakeland,
  learnAllowed,
  showJourneyLink,
  route,
  dueTotal,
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
  // Nothing of the lesson is here: the card is the page, without a title of its own.
  const failed = error !== null && !lesson;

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
        {!failed && (
          <>
            <h1 className={`${s.pageTitle} ${s.detailTitle}`}>
              <UkrainianTextRuns text={lesson?.title ?? "\u2026"} language={lang} />
            </h1>
          </>
        )}
        {rows && (
          <p className={s.detailStats}>
            {lessonDetailStats(rows.length, newCount, practiceCount)}
          </p>
        )}
        {!failed && showJourneyLink && (
          <Link href={route.href} className={s.openTrail} data-course-map-link={route.pathwayId ?? "overview"}>{route.label}</Link>
        )}
      </header>

      {error && (
        <LoadFailedCard what="this lesson" heading={failed ? "h1" : "h2"} reason={error} onRetry={onRetryLoad} />
      )}
      {!error && notice && <p className={s.notice} role="alert">{notice}</p>}

      {!error && !notice && !rows && (nextBuild ? <BrowseLoading rows={8} /> : <SkeletonList rows={8} />)}

      {rows && rows.length > 0 && (
        <>
          {/* Study actions stay available on demand. Learn covers New notes;
              Practice rehearses non-New notes even when nothing is due. */}
          <div data-lib-actions="" className={s.detailActions}>
            {newCount > 0 && lock && (
              <LessonLockNote reason={lock} labels={labels} lakeland={lakeland} look={look} />
            )}
            {newCount > 0 && learnAllowed && (nextBuild ? (
              <button
                type="button"
                onClick={() => onLearn(newCount)}
                className={lk.learnAction}
              >
                {lessonButtonLabel(practiceCount > 0)}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onLearn(newCount)}
                className={styles.learnAction}
                style={{ background: "var(--color-accent-gradient)" }}
              >
                {lessonButtonLabel(practiceCount > 0)}
              </button>
            ))}
            {practiceCount > 0 && (
              <div data-lib-practice="">
                <button
                  type="button"
                  onClick={onPractice}
                  className={s.practiceAction}
                  data-review-lesson=""
                >
                  {practiseFamiliarLabel(practiceCount)}
                </button>
                <p className={s.detailStats}>{PRACTICE_NOTE}</p>
              </div>
            )}
          </div>
          {dueTotal > 0 && <Link href="/" className={s.openTrail} data-lib-scheduled="">{SCHEDULED_REVIEW_LINK}</Link>}

          <ul className={s.noteList} data-look-list="">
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
    </main>
  );
}


