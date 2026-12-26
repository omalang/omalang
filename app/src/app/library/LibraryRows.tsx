import { PathwayRow } from "@/components/PathwayRow";
import { LessonPurpose } from "@/components/LessonPurpose";
import { ProgressDetails } from "@/components/ProgressExplain";
import { useBrowseLook } from "@/components/BrowseLook";
import { ProgressMeter } from "@/components/ui/ProgressMeter";
import { lessonLinkLanguage, type LessonMeta } from "@/lib/content";
import { UkrainianTextRuns } from "@/components/UkrainianTextRuns";
import { alreadyKnewPart, lessonLabelLine, wordCount } from "@/lib/lakeTrail";
import { lessonPurposeLine } from "@/lib/lessonPurpose";
import type { ProgressLabelCounts } from "@/lib/progressPresentation";
import type { SavedLessonCoverage } from "@/lib/offline/webSavedParts";

export function isLessonSaved(coverage: SavedLessonCoverage, lessonId: string): boolean {
  return coverage === "whole" || !!coverage?.has(lessonId);
}

export function SavedLessonMark({ coverage, lessonId }: { coverage: SavedLessonCoverage; lessonId: string }) {
  return isLessonSaved(coverage, lessonId) ? <span data-library-saved=""> · Saved offline</span> : null;
}

export interface LessonStats {
  /** Gating count (not New), not the Known label. */
  knownCount: number;
  dueCount: number;
  activeWordCount: number;
  /** Four-way label counts over the lesson's active words. */
  labelCounts: ProgressLabelCounts;
  /** The lesson's active words labelled Known, so a group counts each word once. */
  knownNids: ReadonlySet<string>;
  /** Those labelled Already knew: a group names them beside its known share. */
  alreadyKnewNids: ReadonlySet<string>;
}

export function GroupSummary({
  label,
  lessons,
  stats,
  expanded,
  pathwayId,
}: {
  label: string;
  lessons: readonly LessonMeta[];
  stats: Record<string, LessonStats>;
  expanded: boolean;
  /** A pathway has the Trail's row (PathwayRow); every other group keeps its own. */
  pathwayId?: string;
}) {
  const memberNids = new Set(lessons.flatMap((lesson) => lesson.m.map(([nid]) => nid)));
  const distinct = (key: "knownNids" | "alreadyKnewNids") =>
    new Set(lessons.flatMap((lesson) => [...(stats[lesson.id]?.[key] ?? [])]).filter((nid) => memberNids.has(nid)));
  const knownNids = distinct("knownNids");
  const marked = alreadyKnewPart(distinct("alreadyKnewNids").size);
  const pct = memberNids.size > 0 ? Math.round((knownNids.size / memberNids.size) * 100) : 0;
  const { styles: s } = useBrowseLook();
  const meta = (
    <>
      {lessons.length} {lessons.length === 1 ? "lesson" : "lessons"}
      {" · "}
      {[...(pct > 0 || marked.length === 0 ? [`${pct}% known`] : []), ...marked].join(" · ")}
    </>
  );
  const meter = <ProgressMeter value={pct} total={100} className={s.groupMeter} />;

  if (pathwayId !== undefined) {
    return <PathwayRow id={pathwayId} label={label} meta={meta} open expanded={expanded}>{meter}</PathwayRow>;
  }
  return (
    <div className={s.groupSummary}>
      <span className={s.groupLabel}>{label}</span>
      <span className={s.groupMeta}>{meta}</span>
      <ChevronIcon expanded={expanded} />
      {meter}
    </div>
  );
}

/** Explain the Library labels once per page. */
export function LibraryProgressDetails() {
  const { styles: s } = useBrowseLook();
  return <ProgressDetails className={s.purpose} />;
}

export function LadderRung({
  savedCoverage = null,
  lesson,
  stat,
  onOpen,
}: {
  savedCoverage?: SavedLessonCoverage;
  lesson: LessonMeta;
  stat: LessonStats | undefined;
  onOpen: () => void;
}) {
  const memberCount = lesson.m.length;
  const { styles: s } = useBrowseLook();

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={s.lessonRow}
      >
        <span className={s.lessonTitle}><UkrainianTextRuns text={lesson.title} language={lessonLinkLanguage(lesson.id)} /></span>
        <LessonPurpose text={lessonPurposeLine(lesson)} className={s.lessonPurpose} />
        <span className={s.lessonStats}>
          {stat ? lessonLabelLine({ activeWordCount: stat.activeWordCount, labelCounts: stat.labelCounts }, memberCount) : wordCount(memberCount)}
          {stat && stat.dueCount > 0 ? ` · ${stat.dueCount} due` : ""}
          <SavedLessonMark coverage={savedCoverage} lessonId={lesson.id} />
        </span>
        <span className={s.lessonAction}>
          {stat && stat.dueCount > 0 ? `${stat.dueCount} due` : "View"}
        </span>
      </button>
    </li>
  );
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  const { styles: s } = useBrowseLook();
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      className={`${s.groupChevron} shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`}
    >
      <path
        d="M9 6l6 6-6 6"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
