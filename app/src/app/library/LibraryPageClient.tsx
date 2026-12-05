"use client";

import { useEffect, useMemo, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  loadIndex,
  getStoredLanguage,
  LANGUAGE_NAMES,
  type LanguageCode,
  type LessonMeta,
} from "@/lib/content";
import { SettingsButton } from "@/components/HeaderButtons";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import { FOUNDATIONS_PATHWAY } from "@/lib/courseGating";
import { useCourseGating, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import { SkeletonList } from "@/components/Skeleton";
import { LibraryEmptyState } from "@/components/EmptyState";
import {
  closedPathwayCount,
  groupLibraryLessons,
  type LibraryCategoryGroup,
  type LibrarySection,
  type LibraryThemeGroup,
} from "@/lib/libraryGrouping";
import {
  isReviewedPathwayPreview,
  loadPathwayPreview,
  type PathwayPreviewV1,
} from "@/lib/pathwayPreview";
import { useNextBuild } from "@/hooks/useNextBuild";
import { BrowseLookBoundary } from "@/components/BrowseLookBoundary";
import { useBrowseLook } from "@/components/BrowseLook";
import { BrowseLoading } from "@/components/BrowseParts";
import { LIBRARY_NAME, LIBRARY_PURPOSE, OPEN_COURSE_MAP } from "@/lib/courseMapNames";
import { lakelandRouteActive, pathwayMapHref } from "@/lib/courseMapLinks";
import { libraryLessonListed } from "@/lib/lessonUnlocked";
import { GroupSummary, LadderRung, LibraryProgressDetails, type LessonStats } from "./LibraryRows";

type LibraryGroups =
  | { mode: "pathways"; sections: LibrarySection<LessonMeta>[]; closedPathways: number }
  | { mode: "flat"; themes: LibraryThemeGroup<LessonMeta>[] };

export default function LibraryPage() {
  const router = useRouter();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [lessons, setLessons] = useState<LessonMeta[] | null>(null);
  /** Decision 36b bonus lessons — shown as their own Library group, kept out
   *  of the normal theme grouping (they aren't in index.lessons). */
  const [bonusLessons, setBonusLessons] = useState<LessonMeta[]>([]);
  /**
   * groups below the path minimum stay available here while
   *  awaiting enough related terms to form a normal lesson.
   */
  const [supplementalLessons, setSupplementalLessons] = useState<LessonMeta[]>([]);
  const [pathwayPreview, setPathwayPreview] = useState<
    PathwayPreviewV1 | null | undefined
  >();
  const [stats, setStats] = useState<Record<string, LessonStats>>({});
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const gatingOwnerMode = useGatingOwnerMode();
  const { state: gatingState, error: gatingError } = useCourseGating(lang, gatingOwnerMode);
  // Unlock cascade §5.1: lessons of hidden pathways (and lessons in no
  // pathway) are omitted; so are the lessons that cannot start yet and the
  // Foundations lessons after its front (lib/lessonUnlocked.ts; Luke,
  // 2026-11-30). null: an ungated tree.
  const gating = gatingState?.evaluation ?? null;
  const { summary, error: courseStateError } = useCourseStateSummary(lang);
  // The next build's look (LakelandBrowse): an overview on the canvas.
  const nextBuild = useNextBuild();

  useEffect(() => {
    setLang(getStoredLanguage());
  }, []);

  useEffect(() => {
    if (!lang) return;
    setLessons(null);
    setBonusLessons([]);
    setSupplementalLessons([]);
    setPathwayPreview(undefined);
    setError(null);
    setExpanded({});
  }, [lang]);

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
        const preview = await loadPathwayPreview(lang, index.version);
        if (cancelled) return;
        setLessons(index.lessons);
        setBonusLessons(index.bonus ?? []);
        setSupplementalLessons(index.supplemental ?? []);
        setPathwayPreview(
          preview && isReviewedPathwayPreview(preview) ? preview : null
        );

        const statEntries = (
          [
            ...index.lessons,
            ...(index.bonus ?? []),
            ...(index.supplemental ?? []),
          ].flatMap((lesson) => {
            // lite/hash reported filter — the index only carries m-triples
            const stat = summary.byLesson.get(lesson.id);
            return stat
              ? [[
                  lesson.id,
                  {
                    knownCount: stat.knownCount, dueCount: stat.dueCount, activeWordCount: stat.activeWordCount,
                    labelCounts: stat.labelCounts,
                    knownNids: new Set(lesson.m.map(([nid]) => nid).filter((nid) => summary.activeNidsByLesson.get(lesson.id)?.has(nid) && summary.schedulerByNid.get(nid)?.label === "known")),
                  },
                ] as const]
              : [];
          })
        );
        if (cancelled) return;
        if (summary.lessonErrors.size > 0) {
          setError(
            `${summary.lessonErrors.size} lesson${summary.lessonErrors.size === 1 ? "" : "s"} could not be summarized`
          );
        }
        setStats(Object.fromEntries(statEntries));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [lang, summary, courseStateError]);

  const groups = useMemo(() => {
    if (!lessons || pathwayPreview === undefined) return null;
    if (!gatingState && !gatingError) return null;
    const foundationsWalk = gatingState?.gating?.pathways.find((pathway) => pathway.id === FOUNDATIONS_PATHWAY)?.walk ?? [];
    const isListed = libraryLessonListed({ evaluation: gating, foundationsWalk, owner: gatingOwnerMode });
    const listed = (lesson: LessonMeta) => isListed(lesson.id);
    const bonusListed = bonusLessons.filter(listed);
    const supplementalListed = supplementalLessons.filter(listed);
    const grouping = groupLibraryLessons(lessons.filter(listed), pathwayPreview);
    const specialThemes: LibraryThemeGroup<LessonMeta>[] = [
      ...(bonusListed.length > 0
        ? [{
            theme: "bonus_culture",
            themeTitle: "Culture & Untranslatables",
            lessons: bonusListed,
          }]
        : []),
      ...(supplementalListed.length > 0
        ? [{
            theme: "supplemental_vocabulary",
            themeTitle: "Additional Vocabulary",
            lessons: supplementalListed,
          }]
        : []),
    ];

    if (grouping.mode === "pathways") {
      const extras = specialThemes.flatMap(({ lessons }) => lessons);
      const sections = extras.length === 0
        ? grouping.sections
        : grouping.sections.map((section) =>
            section.kind === "more"
              ? {
                  ...section,
                  themes: [...section.themes, ...specialThemes],
                  lessons: [...section.lessons, ...extras],
                }
              : section
          );
      // A pathway the learner cannot open yet is not an empty destination
      // list what has lessons, and say how
      // many pathways open later.
      return {
        mode: "pathways" as const,
        sections: sections.filter(({ lessons }) => lessons.length > 0),
        closedPathways: gating ? closedPathwayCount(sections) : 0,
      };
    }

    const themed = [...grouping.themes];
    // Decision 36b: bonus lessons are their OWN group, in curriculum order
    // (never re-sorted by personal preference — they sit outside the path).
    themed.push(...specialThemes);
    return { mode: "flat" as const, themes: themed };
  }, [lessons, pathwayPreview, bonusLessons, supplementalLessons, gating, gatingState, gatingError, gatingOwnerMode]);

  const toggleExpanded = useCallback((key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const openLesson = useCallback(
    (lesson: LessonMeta, pathwayId?: string) => {
      // Opening a lesson now shows its NOTE LIST (every card + per-note state),
      // not a due-only review session — the Library's purpose is to browse and
      // study a lesson's whole contents on demand, whether or not anything is
      // due. Study is launched from that detail view.
      const query = pathwayId
        ? `?p=${encodeURIComponent(pathwayId)}`
        : "";
      router.push(`/library/${encodeURIComponent(lesson.id)}${query}`);
    },
    [router]
  );

  return (
    <BrowseLookBoundary nextBuild={nextBuild}>
      <LibraryPageView
        lang={lang}
        nextBuild={nextBuild}
        error={error}
        groups={groups}
        stats={stats}
        expanded={expanded}
        gatingState={gatingState}
        onToggle={toggleExpanded}
        onOpenLesson={openLesson}
      />
    </BrowseLookBoundary>
  );
}

function LibraryPageView({
  lang,
  nextBuild,
  error,
  groups,
  stats,
  expanded,
  gatingState,
  onToggle,
  onOpenLesson,
}: {
  lang: LanguageCode | null;
  nextBuild: boolean;
  error: string | null;
  groups: LibraryGroups | null;
  stats: Record<string, LessonStats>;
  expanded: Record<string, boolean>;
  gatingState: CourseGatingState | null;
  onToggle: (key: string) => void;
  onOpenLesson: (lesson: LessonMeta, pathwayId?: string) => void;
}) {
  const s = useBrowseLook().styles;
  // Classes only one look defines keep that look's name, read only in its own branch: lk.* exists only in
  // the new look's sheet, styles.* only in today's (LakelandBrowse.test.tsx checks both).
  const lk = s;
  const styles = s;
  if (!lang) return null;

  return (
    <main className={nextBuild ? `${lk.page} ${lk.threshold}` : s.page}>
      <header className={s.pageHeader}>
        <div className={s.headerCopy}>
          <h1 className={s.pageTitle}>{LIBRARY_NAME}</h1>
          <p className={s.purpose} data-library-purpose>{LIBRARY_PURPOSE}</p>
          <LibraryProgressDetails />
        </div>
        {/* The new look keeps Settings in the tab bar, as Home and a
            pathway's screen do. */}
        {!nextBuild && (
          <div className={styles.pageActions}>
            <SettingsButton />
          </div>
        )}
      </header>
      <Link href="/search" className={s.searchField}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none">
          <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="2.2" />
          <path d="m16 16 4.5 4.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
        <span>{"Search " + LANGUAGE_NAMES[lang] + " or English"}</span>
      </Link>

      {error && (
        <p className={s.notice} role="alert">
          Failed to load library: {error}
        </p>
      )}

      {!error && !groups && (nextBuild ? <BrowseLoading rows={6} /> : <SkeletonList rows={6} />)}

      {groups &&
        (groups.mode === "flat"
          ? groups.themes.length === 0
          : groups.sections.every(({ lessons }) => lessons.length === 0)) && (
          nextBuild ? (
            <div className={lk.empty}>
              <LibraryEmptyState />
            </div>
          ) : (
            <LibraryEmptyState />
          )
        )}

      {groups && groups.mode === "flat" && groups.themes.length > 0 && (
        <ul className={s.groupList}>
          {groups.themes.map((group) => {
            const key = `theme:${group.theme}`;
            return (
            <ThemeGroupRow
              key={group.theme}
              group={group}
              stats={stats}
              expanded={!!expanded[key]}
              onToggle={() => onToggle(key)}
              onOpenLesson={onOpenLesson}
            />
            );
          })}
        </ul>
      )}

      {groups && groups.mode === "pathways" && (
        <ul className={s.groupList}>
          {groups.sections.map((section) => {
            const key = `section:${section.id}`;
            return (
              <LibrarySectionRow
                key={section.id}
                section={section}
                stats={stats}
                expanded={!!expanded[key]}
                onToggle={() => onToggle(key)}
                expandedRows={expanded}
                onToggleRow={onToggle}
                onOpenLesson={onOpenLesson}
                nextBuild={nextBuild}
                gatingState={gatingState}
              />
            );
          })}
        </ul>
      )}
      {groups && groups.mode === "pathways" && groups.closedPathways > 0 && (
        <p className={s.libraryFootnote}>
          {groups.closedPathways} more {groups.closedPathways === 1 ? "pathway opens" : "pathways open"}{" "}
          {gatingState?.lakes ? "at the checkpoints" : "as you learn"}.
        </p>
      )}
    </main>
  );
}

function LibrarySectionRow({
  section,
  stats,
  expanded,
  onToggle,
  expandedRows,
  onToggleRow,
  onOpenLesson,
  nextBuild,
  gatingState,
}: {
  section: LibrarySection<LessonMeta>;
  stats: Record<string, LessonStats>;
  expanded: boolean;
  onToggle: () => void;
  expandedRows: Record<string, boolean>;
  onToggleRow: (key: string) => void;
  onOpenLesson: (lesson: LessonMeta, pathwayId?: string) => void;
  nextBuild: boolean;
  gatingState: CourseGatingState | null;
}) {
  const pathwayId =
    section.kind === "shared"
      ? "foundations"
      : section.kind === "pathway"
        ? section.id.replace(/^pathway:/, "")
        : undefined;
  const { styles: s } = useBrowseLook();
  return (
    <li className={s.sectionCard}>
      <div className={s.sectionHeader}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className={s.groupButton}
        >
          <GroupSummary label={section.label} lessons={section.lessons} stats={stats} expanded={expanded} />
        </button>
        {section.kind === "shared" && (
          <Link
            href={pathwayMapHref({ pathwayId: "foundations", visible: true, lakeland: lakelandRouteActive(nextBuild, gatingState) })}
            className={s.openTrail}
          >
            {OPEN_COURSE_MAP}
          </Link>
        )}
      </div>

      {expanded && (
        <ul className={s.nestedList}>
          {section.kind === "shared"
            ? section.categories.map((category) => {
                const key = `category:${section.id}:${category.id}`;
                return (
                  <CategoryGroupRow
                    key={category.id}
                    sectionId={section.id}
                    category={category}
                    stats={stats}
                    expanded={!!expandedRows[key]}
                    onToggle={() => onToggleRow(key)}
                    expandedRows={expandedRows}
                    onToggleRow={onToggleRow}
                    onOpenLesson={(lesson) => onOpenLesson(lesson, pathwayId)}
                  />
                );
              })
            : section.themes.map((theme) => {
                const key = `theme:${section.id}:${theme.theme}`;
                return (
                  <ThemeGroupRow
                    key={theme.theme}
                    group={theme}
                    stats={stats}
                    expanded={!!expandedRows[key]}
                    onToggle={() => onToggleRow(key)}
                    onOpenLesson={(lesson) => onOpenLesson(lesson, pathwayId)}
                  />
                );
              })}
        </ul>
      )}
    </li>
  );
}

function CategoryGroupRow({
  sectionId,
  category,
  stats,
  expanded,
  onToggle,
  expandedRows,
  onToggleRow,
  onOpenLesson,
}: {
  sectionId: string;
  category: LibraryCategoryGroup<LessonMeta>;
  stats: Record<string, LessonStats>;
  expanded: boolean;
  onToggle: () => void;
  expandedRows: Record<string, boolean>;
  onToggleRow: (key: string) => void;
  onOpenLesson: (lesson: LessonMeta) => void;
}) {
  const { styles: s } = useBrowseLook();
  return (
    <li className={s.categoryCard}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className={s.groupButton}
      >
        <GroupSummary label={category.label} lessons={category.lessons} stats={stats} expanded={expanded} />
      </button>

      {expanded && (
        <ul className={s.nestedList}>
          {category.themes.map((theme) => {
            const key = `theme:${sectionId}:${category.id}:${theme.theme}`;
            return (
              <ThemeGroupRow
                key={theme.theme}
                group={theme}
                stats={stats}
                expanded={!!expandedRows[key]}
                onToggle={() => onToggleRow(key)}
                onOpenLesson={onOpenLesson}
              />
            );
          })}
        </ul>
      )}
    </li>
  );
}

function ThemeGroupRow({
  group,
  stats,
  expanded,
  onToggle,
  onOpenLesson,
}: {
  group: LibraryThemeGroup<LessonMeta>;
  stats: Record<string, LessonStats>;
  expanded: boolean;
  onToggle: () => void;
  onOpenLesson: (lesson: LessonMeta) => void;
}) {
  const { styles: s } = useBrowseLook();
  return (
    <li className={s.themeCard}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className={s.groupButton}
      >
        <GroupSummary label={group.themeTitle} lessons={group.lessons} stats={stats} expanded={expanded} />
      </button>

      {expanded && (
        <ol className={s.nestedList}>
          {group.lessons.map((lesson) => (
            <LadderRung
              key={lesson.id}
              lesson={lesson}
              stat={stats[lesson.id]}
              onOpen={() => onOpenLesson(lesson)}
            />
          ))}
        </ol>
      )}
    </li>
  );
}
