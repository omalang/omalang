"use client";

import { PathwayGoals } from "@/components/PathwayGoals";
import { PathwayRow } from "@/components/PathwayRow";
import { useEffect, useMemo, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  loadIndex,
  getStoredLanguage,
  LANGUAGE_NAMES,
  lessonLinkLanguage,
  selectTheme3Library,
  type ContentIndex,
  type LanguageCode,
  type LessonMeta,
} from "@/lib/content";
import { SettingsButton } from "@/components/HeaderButtons";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import type { CourseStateSummary } from "@/lib/courseState";
import { useCourseGating, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import { SkeletonList } from "@/components/Skeleton";
import { LoadFailedCard } from "@/components/NoticeCard";
import { LibraryEmptyState } from "@/components/EmptyState";
import { LessonPurpose } from "@/components/LessonPurpose";
import { UkrainianTextRuns } from "@/components/UkrainianTextRuns";
import {
  closedPathwayCount,
  groupLibraryIndex,
  groupLibraryLessons,
  type LibraryCategoryGroup,
  type LibrarySection,
  type LibraryThemeGroup,
  type LibraryTheme3Grouping,
  type LibraryTheme3Section,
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
import { lessonLabelLine, wordCount } from "@/lib/lakeTrail";
import { lessonPurposeLine } from "@/lib/lessonPurpose";
import { readDailyLessonSelection, currentLibraryLesson, type CurrentLibraryLesson } from "@/lib/dailyLessonSelection";
import { localStore } from "@/lib/safeStorage";
import { CURRENT_LESSON, VIEW_LESSON, introducedCopy } from "@/lib/learnerTerms";
import { gatingLessonListed } from "@/lib/lessonUnlocked";
import { theme3BuildEnabled } from "@/lib/theme3Flag";
import { openSearchFromLibrary } from "@/lib/searchOrigin";
import type { SavedLessonCoverage } from "@/lib/offline/webSavedParts";
import { useLibrarySavedLessons } from "./useLibrarySavedLessons";
import { SavedLessonMark, GroupSummary, LadderRung, LibraryProgressDetails, type LessonStats } from "./LibraryRows";

type LibraryGroups =
  | { mode: "pathways"; sections: LibrarySection<LessonMeta>[]; closedPathways: number }
  | { mode: "flat"; themes: LibraryThemeGroup<LessonMeta>[] }
  | LibraryTheme3Grouping;

type LibraryContent = { index: ContentIndex } & (
  | { mode: "legacy"; preview: PathwayPreviewV1 | null }
  | { mode: "v2" }
);

function libraryLessonHref(lessonId: string, pathwayId?: string): string {
  const query = pathwayId ? `?p=${encodeURIComponent(pathwayId)}` : "";
  return `/library/${encodeURIComponent(lessonId)}${query}`;
}

function summaryMatchesIndex(summary: CourseStateSummary | null, index: ContentIndex): summary is CourseStateSummary {
  return summary?.language === index.language && summary.contentVersion === index.version;
}

function libraryLessonStats(index: ContentIndex, summary: CourseStateSummary): Record<string, LessonStats> {
  const entries = [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])].flatMap((lesson) => {
    const stat = summary.byLesson.get(lesson.id);
    if (!stat) return [];
    const activeNids = summary.activeNidsByLesson.get(lesson.id);
    const knownNids = new Set(lesson.m.map(([nid]) => nid).filter((nid) =>
      activeNids?.has(nid) && summary.schedulerByNid.get(nid)?.label === "known"
    ));
    const alreadyKnewNids = new Set(lesson.m.map(([nid]) => nid).filter((nid) =>
      activeNids?.has(nid) && summary.schedulerByNid.get(nid)?.label === "alreadyKnew"
    ));
    return [[lesson.id, {
      knownCount: stat.knownCount,
      dueCount: stat.dueCount,
      activeWordCount: stat.activeWordCount,
      labelCounts: stat.labelCounts,
      knownNids,
      alreadyKnewNids,
    }] as const];
  });
  return Object.fromEntries(entries);
}

export default function LibraryPage() {
  const router = useRouter();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [content, setContent] = useState<LibraryContent | null>(null);
  const [legacyStats, setLegacyStats] = useState<Record<string, LessonStats>>({});
  const [error, setError] = useState<string | null>(null);
  const [partial, setPartial] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [accessAttempt, setAccessAttempt] = useState(0);
  const theme3Enabled = theme3BuildEnabled();
  const gatingOwnerMode = useGatingOwnerMode();
  const { state: gatingState, error: gatingError } = useCourseGating(lang, gatingOwnerMode, {
    session: accessAttempt === 0 ? undefined : String(accessAttempt),
  });
  const savedCoverage = useLibrarySavedLessons(lang, content?.index.language === lang ? content.index.version : null);
  const theme3Index = content?.mode === "v2" ? content.index : null;
  const theme3Gating = theme3Index && gatingState &&
    theme3Index.language === lang && gatingState.index.language === lang &&
    gatingState.index.version === theme3Index.version &&
    (gatingState.mode !== "gated" || gatingState.gating?.content_version === theme3Index.version) &&
    (gatingState.mode === "ungated" || gatingState.evaluation)
    ? gatingState
    : null;
  const {
    summary, loading: summaryLoading, error: courseStateError, retry: retrySummary, refresh: refreshSummary,
  } = useCourseStateSummary(lang);
  const theme3Stats = useMemo(() => theme3Index && !summaryLoading && !courseStateError && summaryMatchesIndex(summary, theme3Index)
    ? libraryLessonStats(theme3Index, summary)
    : null, [theme3Index, summary, summaryLoading, courseStateError]);
  const theme3GatingError = !theme3Gating && (gatingError || gatingState !== null);
  const theme3ProgressError = !theme3Stats && (courseStateError || (!summaryLoading && summary !== null));
  const theme3Access = theme3Index && (!theme3Gating || !theme3Stats)
    ? theme3GatingError || theme3ProgressError ? "error" : "pending"
    : null;
  // The next build's look (LakelandBrowse): an overview on the canvas.
  const nextBuild = useNextBuild();

  useEffect(() => {
    setLang(getStoredLanguage());
  }, []);

  useEffect(() => {
    if (!lang) return;
    setContent(null);
    setError(null);
    setExpanded({});
  }, [lang]);

  useEffect(() => {
    if (!lang) return;
    if (summary || courseStateError) setError(courseStateError);
    setPartial(null);
    if (!summary && !theme3Enabled) return;
    let cancelled = false;

    loadIndex(lang)
      .then(async (index) => {
        const selection = selectTheme3Library(index, theme3Enabled);
        // An accepted v2 index can identify an access error before progress is ready.
        if (!summary && selection.mode === "legacy") return;
        const preview = selection.mode === "legacy" ? await loadPathwayPreview(lang, index.version) : null;
        if (cancelled) return;
        setContent(selection.mode === "v2"
          ? { mode: "v2", index }
          : { mode: "legacy", index, preview: preview && isReviewedPathwayPreview(preview) ? preview : null }
        );

        if (!summary || (selection.mode === "v2" && !summaryMatchesIndex(summary, index))) return;
        if (summary.lessonErrors.size > 0) {
          setPartial(
            `${summary.lessonErrors.size} lesson${summary.lessonErrors.size === 1 ? "" : "s"} could not be summarized.`
          );
        }
        if (selection.mode === "legacy") setLegacyStats(libraryLessonStats(index, summary));
      })
      .catch((err: unknown) => {
        if (cancelled || !summary) return;
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [lang, summary, courseStateError, theme3Enabled, accessAttempt]);

  const current = useMemo(() => {
    if (!content || !lang || (content.mode === "v2" && !theme3Stats)) return null;
    const access = content.mode === "v2" ? theme3Gating : gatingState;
    if (!access && (content.mode === "v2" || !gatingError)) return null;
    const { index } = content;
    return currentLibraryLesson({
      selection: readDailyLessonSelection(localStore(), lang), language: lang, contentVersion: index.version,
      lessons: [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])],
      stats: theme3Stats ?? legacyStats, isListed: gatingLessonListed(access, gatingOwnerMode),
    });
  }, [content, lang, theme3Gating, gatingState, gatingError, theme3Stats, legacyStats, gatingOwnerMode]);

  const groups = useMemo(() => {
    if (!content) return null;
    const access = content.mode === "v2" ? theme3Gating : gatingState;
    if (!access && (content.mode === "v2" || !gatingError)) return null;
    const gating = access?.evaluation ?? null;
    const isListed = gatingLessonListed(access, gatingOwnerMode);
    const { index } = content;
    if (content.mode === "v2") {
      if (!theme3Stats) return null;
      const grouping = groupLibraryIndex(index, null, {
        theme3Enabled,
        isListed,
        isPathwayClosed: gating ? (id) => !gating.visiblePathways.has(id) : undefined,
      });
      return grouping.mode === "v2" ? grouping : null;
    }

    const listed = (lesson: LessonMeta) => isListed(lesson.id);
    const bonusListed = (index.bonus ?? []).filter(listed);
    const supplementalListed = (index.supplemental ?? []).filter(listed);
    const grouping = groupLibraryLessons(index.lessons.filter(listed), content.preview);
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
      // List pathways with lessons and show how many more will open later.
      return {
        mode: "pathways" as const,
        sections: sections.filter(({ lessons }) => lessons.length > 0),
        closedPathways: gating ? closedPathwayCount(sections) : 0,
      };
    }

    const themed = [...grouping.themes];
    // Bonus lessons are their OWN group, in curriculum order
    // (never re-sorted by personal preference — they sit outside the path).
    themed.push(...specialThemes);
    return { mode: "flat" as const, themes: themed };
  }, [content, gatingState, gatingError, theme3Enabled, theme3Gating, theme3Stats, gatingOwnerMode]);

  const toggleExpanded = useCallback((key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const openLesson = useCallback(
    (lesson: LessonMeta, pathwayId?: string) => {
      // Opening a lesson now shows its NOTE LIST (every card + per-note state),
      // not a due-only review session — the Library's purpose is to browse and
      // study a lesson's whole contents on demand, whether or not anything is
      // due. Study is launched from that detail view.
      router.push(libraryLessonHref(lesson.id, pathwayId));
    },
    [router]
  );

  return (
    <BrowseLookBoundary nextBuild={nextBuild}>
      <LibraryPageView
        lang={lang}
        nextBuild={nextBuild}
        error={error}
        partial={partial}
        current={current}
        groups={groups}
        savedCoverage={savedCoverage}
        stats={theme3Stats ?? legacyStats}
        expanded={expanded}
        gatingState={gatingState}
        theme3Enabled={theme3Enabled}
        theme3Access={theme3Access}
        onRetryAccess={() => {
          if (courseStateError) {
            setError(null);
            retrySummary();
          } else if (summary) {
            refreshSummary();
          }
          setAccessAttempt((attempt) => attempt + 1);
        }}
        onToggle={toggleExpanded}
        onOpenLesson={openLesson}
      />
    </BrowseLookBoundary>
  );
}

export function LibraryPageView({
  lang,
  nextBuild,
  error,
  partial = null,
  current,
  groups,
  savedCoverage = null,
  stats,
  expanded,
  gatingState,
  theme3Enabled,
  theme3Access,
  onRetryAccess,
  onToggle,
  onOpenLesson,
}: {
  lang: LanguageCode | null;
  nextBuild: boolean;
  error: string | null;
  /** The library is here, but some of its lessons could not be counted. */
  partial?: string | null;
  current: CurrentLibraryLesson | null;
  groups: LibraryGroups | null;
  savedCoverage?: SavedLessonCoverage;
  stats: Record<string, LessonStats>;
  expanded: Record<string, boolean>;
  gatingState: CourseGatingState | null;
  theme3Enabled: boolean;
  theme3Access: "pending" | "error" | null;
  onRetryAccess: () => void;
  onToggle: (key: string) => void;
  onOpenLesson: (lesson: LessonMeta, pathwayId?: string) => void;
}) {
  const s = useBrowseLook().styles;
  // Classes only one look defines keep that look's name, read only in its own branch: lk.* exists only in
  // the new look's sheet, styles.* only in today's (LakelandBrowse.test.tsx checks both).
  const lk = s;
  const styles = s;
  if (!lang) return null;
  const schedule=gatingState?.lakes?.schedule;
  const signed=schedule?.schema_version===3 && gatingState?.evaluation;
  const ordered=(render:(id:string)=>React.ReactNode)=>signed && <PathwayGoals schedule={schedule!}
    visible={signed.visiblePathways} lang={lang} renderOpen={render} className={s.sectionCard} row={PathwayRow}
    labels={new Map(gatingState?.index.library_tree?.pathways.map(p=>[p.id,p.label]))} />;

  return (
    <main className={nextBuild ? `${lk.page} ${lk.threshold}` : s.page} data-theme3-enabled={theme3Enabled ? "1" : undefined}>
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
      <Link href="/search" className={s.searchField} onNavigate={openSearchFromLibrary}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none">
          <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="2.2" />
          <path d="m16 16 4.5 4.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
        <span>{"Search " + LANGUAGE_NAMES[lang] + " or English"}</span>
      </Link>

      {(error || theme3Access === "error") && (
        <LoadFailedCard what="the Library" reason={error} onRetry={onRetryAccess} />
      )}
      {!error && partial && <p className={s.notice} role="alert">{partial}</p>}
      {current && (
        <section aria-labelledby="library-current-title" data-library-current="">
          <h2 id="library-current-title" className={s.eyebrow}>{CURRENT_LESSON}</h2>
          <ul className={s.groupList} data-look-list=""><li>
            <Link href={libraryLessonHref(current.lessonId, current.pathwayId ?? undefined)} prefetch={false} className={s.lessonRow}>
              <span className={s.lessonTitle}><UkrainianTextRuns text={current.title} language={lessonLinkLanguage(current.lessonId)} /></span>
              <span className={s.lessonStats}>{introducedCopy(current.introduced, current.total)}{current.fresh > 0 ? ` · ${current.fresh} new` : ""}<SavedLessonMark coverage={savedCoverage} lessonId={current.lessonId} /></span>
              <span className={s.lessonAction}>{VIEW_LESSON}</span>
            </Link>
          </li></ul>
        </section>
      )}


      {theme3Access === "pending" && (
        <div role="status" aria-label="Loading library access">
          {nextBuild ? <BrowseLoading rows={6} /> : <SkeletonList rows={6} />}
        </div>
      )}
      {!theme3Access && !error && !groups && (nextBuild ? <BrowseLoading rows={6} /> : <SkeletonList rows={6} />)}

      {groups &&
        (groups.mode === "flat"
          ? groups.themes.length === 0
          : groups.mode === "v2"
            ? groups.sections.length === 0 && groups.shelves.length === 0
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
        <ul className={s.groupList} data-look-list="">
          {groups.themes.map((group) => {
            const key = `theme:${group.theme}`;
            return (
            <ThemeGroupRow
              key={group.theme}
              group={group}
              savedCoverage={savedCoverage}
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
        <ul className={s.groupList} data-look-list={signed || groups.sections.length > 0 ? "" : undefined}>
          {signed && ordered(id=>{
            const section=groups.sections.find(candidate=>candidate.id==="pathway:"+id);
            if(!section) return null;
            const key="section:"+section.id;
            return <LibrarySectionRow key={id} section={section} savedCoverage={savedCoverage} stats={stats}
              expanded={!!expanded[key]} onToggle={()=>onToggle(key)} expandedRows={expanded}
              onToggleRow={onToggle} onOpenLesson={onOpenLesson} nextBuild={nextBuild} gatingState={gatingState}/>;
          })}
          {groups.sections.filter(section=>!signed || section.kind!=="pathway").map((section) => {
            const key = `section:${section.id}`;
            return (
              <LibrarySectionRow
                key={section.id}
                section={section}
                savedCoverage={savedCoverage}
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
      {groups?.mode === "v2" && groups.sections.length > 0 && (
        <ul className={s.groupList} data-look-list="">
          {signed ? ordered(id=>{
            const section=groups.sections.find(candidate=>candidate.pathwayId===id);
            return section && <Theme3PathwayRow savedCoverage={savedCoverage} key={section.id} section={section} stats={stats} expanded={expanded} onToggle={onToggle} />;
          }) : groups.sections.map((section) => (
            <Theme3PathwayRow savedCoverage={savedCoverage} key={section.id} section={section} stats={stats} expanded={expanded} onToggle={onToggle} />
          ))}
        </ul>
      )}
      {groups?.mode === "v2" && groups.shelves.length > 0 && (
        <ul className={s.groupList} data-look-list="">
          {groups.shelves.map((shelf) => {
            const key = `shelf:${shelf.kind}`;
            return (
              <ThemeGroupRow
                key={key}
                group={shelf}
                savedCoverage={savedCoverage}
                stats={stats}
                expanded={!!expanded[key]}
                onToggle={() => onToggle(key)}
                lessonHref={(lesson) => libraryLessonHref(lesson.id)}
              />
            );
          })}
        </ul>
      )}
      {!signed && groups && groups.mode !== "flat" && groups.closedPathways > 0 && (
        <p className={s.libraryFootnote}>
          {groups.closedPathways} more {groups.closedPathways === 1 ? "pathway opens" : "pathways open"}{" "}
          {gatingState?.lakes ? "at the checkpoints" : "as you learn"}.
        </p>
      )}
    </main>
  );
}

function Theme3PathwayRow({
  section,
  savedCoverage = null,
  stats,
  expanded,
  onToggle,
}: {
  section: LibraryTheme3Section;
  savedCoverage?: SavedLessonCoverage;
  stats: Record<string, LessonStats>;
  expanded: Record<string, boolean>;
  onToggle: (key: string) => void;
}) {
  const { styles: s } = useBrowseLook();
  const pathwayOpen = !!expanded[section.id];
  const lessonHref = (lesson: LessonMeta) => libraryLessonHref(lesson.id, section.pathwayId);
  return (
    <li className={s.sectionCard} data-pathway-row={section.pathwayId}>
      <div className={s.sectionHeader}>
        <button type="button" onClick={() => onToggle(section.id)} aria-expanded={pathwayOpen} className={s.groupButton}>
          <GroupSummary label={section.label} lessons={section.lessons} stats={stats} expanded={pathwayOpen} pathwayId={section.pathwayId} />
        </button>
      </div>
      {pathwayOpen && (
        <ul className={s.nestedList}>
          {section.prefix.map(({ lesson }) => (
            <LibraryLessonLink key={lesson.id} savedCoverage={savedCoverage} lesson={lesson} stat={stats[lesson.id]} href={lessonHref(lesson)} />
          ))}
          {section.themes.map((theme) => (
            <ThemeGroupRow
              key={theme.id}
              group={theme}
              savedCoverage={savedCoverage}
              stats={stats}
              expanded={!!expanded[theme.id]}
              onToggle={() => onToggle(theme.id)}
              lessonHref={lessonHref}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function LibrarySectionRow({
  section,
  savedCoverage = null,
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
  savedCoverage?: SavedLessonCoverage;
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
                    savedCoverage={savedCoverage}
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
                    savedCoverage={savedCoverage}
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
  savedCoverage = null,
  stats,
  expanded,
  onToggle,
  expandedRows,
  onToggleRow,
  onOpenLesson,
}: {
  sectionId: string;
  category: LibraryCategoryGroup<LessonMeta>;
  savedCoverage?: SavedLessonCoverage;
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
                savedCoverage={savedCoverage}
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
  savedCoverage = null,
  stats,
  expanded,
  onToggle,
  onOpenLesson,
  lessonHref,
}: {
  group: LibraryThemeGroup<LessonMeta>;
  savedCoverage?: SavedLessonCoverage;
  stats: Record<string, LessonStats>;
  expanded: boolean;
  onToggle: () => void;
} & (
  | { onOpenLesson: (lesson: LessonMeta) => void; lessonHref?: never }
  | { onOpenLesson?: never; lessonHref: (lesson: LessonMeta) => string }
)) {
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
          {group.lessons.map((lesson) => lessonHref
            ? <LibraryLessonLink key={lesson.id} savedCoverage={savedCoverage} lesson={lesson} stat={stats[lesson.id]} href={lessonHref(lesson)} />
            : <LadderRung key={lesson.id} savedCoverage={savedCoverage} lesson={lesson} stat={stats[lesson.id]} onOpen={() => onOpenLesson(lesson)} />
          )}
        </ol>
      )}
    </li>
  );
}

function LibraryLessonLink({ lesson, stat, href, savedCoverage = null }: {
  savedCoverage?: SavedLessonCoverage;
  lesson: LessonMeta;
  stat: LessonStats | undefined;
  href: string;
}) {
  const { styles: s } = useBrowseLook();
  const memberCount = lesson.m.length;
  const count = stat ? lessonLabelLine(stat, memberCount) : wordCount(memberCount);
  return (
    <li>
      <Link href={href} prefetch={false} className={s.lessonRow}>
        <span className={s.lessonTitle}><UkrainianTextRuns text={lesson.title} language={lessonLinkLanguage(lesson.id)} /></span>
        <LessonPurpose text={lessonPurposeLine(lesson)} className={s.lessonPurpose} />
        <span className={s.lessonStats}>
          {count}
          {stat && stat.dueCount > 0 ? ` \u00b7 ${stat.dueCount} due` : ""}
          <SavedLessonMark coverage={savedCoverage} lessonId={lesson.id} />
        </span>
        <span className={s.lessonAction}>
          {stat && stat.dueCount > 0 ? `${stat.dueCount} due` : "View"}
        </span>
      </Link>
    </li>
  );
}
