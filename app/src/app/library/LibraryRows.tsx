import { LessonPurpose } from "@/components/LessonPurpose";
import { ProgressDetails } from "@/components/ProgressExplain";
import { useBrowseLook } from "@/components/BrowseLook";
import type { LessonMeta } from "@/lib/content";
import { lessonLabelLine, wordCount } from "@/lib/lakeTrail";
import { lessonPurposeLine } from "@/lib/lessonPurpose";
import type { ProgressLabelCounts } from "@/lib/progressPresentation";

export interface LessonStats {
  /** Gating count (not New), not the Known label. */
  knownCount: number;
  dueCount: number;
  activeWordCount: number;
  /** Four-way label counts over the lesson's active words. */
  labelCounts: ProgressLabelCounts;
  /** The lesson's active words labelled Known, so a group counts each word once (spec §4). */
  knownNids: ReadonlySet<string>;
}

export function GroupSummary({
  label,
  lessons,
  stats,
  expanded,
}: {
  label: string;
  lessons: readonly LessonMeta[];
  stats: Record<string, LessonStats>;
  expanded: boolean;
}) {
  const memberNids = new Set(lessons.flatMap((lesson) => lesson.m.map(([nid]) => nid)));
  const knownNids = new Set(lessons.flatMap((lesson) => [...(stats[lesson.id]?.knownNids ?? [])]).filter((nid) => memberNids.has(nid)));
  const pct = memberNids.size > 0 ? Math.round((knownNids.size / memberNids.size) * 100) : 0;
  const { styles: s } = useBrowseLook();

  return (
    <div className={s.groupSummary}>
      <span className={s.groupLabel}>{label}</span>
      <span className={s.groupMeta}>
        {lessons.length} {lessons.length === 1 ? "lesson" : "lessons"}
        {" · "}
        {pct}% known
      </span>
      <ChevronIcon expanded={expanded} />
      <span
        className={s.groupMeterTrack}
        aria-hidden="true"
      >
        <span
          className={s.groupMeterFill}
          style={{ width: pct + "%" }}
        />
      </span>
    </div>
  );
}

/** What the Library's labels mean. */
export function LibraryProgressDetails() {
  const { styles: s } = useBrowseLook();
  return <ProgressDetails className={s.purpose} />;
}

export function LadderRung({
  lesson,
  stat,
  onOpen,
}: {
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
        <span className={s.lessonTitle}>{lesson.title}</span>
        <LessonPurpose text={lessonPurposeLine(lesson)} className={s.lessonPurpose} />
        <span className={s.lessonStats}>
          {stat ? lessonLabelLine({ activeWordCount: stat.activeWordCount, labelCounts: stat.labelCounts }, memberCount) : wordCount(memberCount)}
          {stat && stat.dueCount > 0 ? ` · ${stat.dueCount} due` : ""}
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
