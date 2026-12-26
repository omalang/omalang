import { lessonLinkLanguage, type LessonMeta } from "@/lib/content";
import { ThemeIcon } from "./ThemeIcon";
import { UkrainianTextRuns } from "./UkrainianTextRuns";

const TREE_WIDTH = 300;
const TITLE_COUNTER = /(\s+(?:\d+|[IVXivx]+|\(\d+\)))+$/;

export interface LessonTierTreeStats {
  readonly dueCount: number;
}

export function shortPathLessonTitle(title: string): string {
  // Cap stale cached titles at two " & " segments, matching classic Path.
  const tail = title.match(TITLE_COUNTER)?.[0] ?? "";
  const base = tail ? title.slice(0, title.length - tail.length) : title;
  const segments = base.split(" & ");
  return (
    (segments.length > 2 ? segments.slice(0, 2).join(" & ") : base) + tail
  );
}

/** Node x-centers for the classic 1-3-2-3-1 tree geometry. */
export function tierRowCenters(count: number): number[] {
  if (count <= 1) return [TREE_WIDTH / 2];
  if (count === 2) return [103, 197];
  if (count === 3) return [56, 150, 244];
  const inner = TREE_WIDTH - 60;
  return Array.from(
    { length: count },
    (_, index) => 30 + (inner * index) / (count - 1)
  );
}

export function LessonTierTree({
  lessons,
  stats,
  lessonDone,
  recommendedId,
  onOpen,
}: {
  lessons: LessonMeta[];
  stats: Readonly<Record<string, LessonTierTreeStats | undefined>>;
  lessonDone: (id: string) => boolean | undefined;
  recommendedId: string | undefined;
  onOpen: (lesson: LessonMeta) => void;
}) {
  // Highest tier renders first so tier 1 remains at the bottom on every size.
  const byTier = new Map<number, LessonMeta[]>();
  for (const lesson of lessons) {
    const tier = lesson.tier ?? 0;
    const row = byTier.get(tier);
    if (row) row.push(lesson);
    else byTier.set(tier, [lesson]);
  }
  const rows = [...byTier.keys()]
    .sort((left, right) => right - left)
    .map((tier) => byTier.get(tier)!);

  return (
    <div className="mx-auto mt-3 w-[300px] max-w-full">
      {rows.map((row, rowIndex) => {
        const centers = tierRowCenters(row.length);
        return (
          <div
            key={row[0].id}
            className={rowIndex > 0 ? "mt-2" : undefined}
          >
            <div className="relative h-[126px]">
              {row.map((lesson, lessonIndex) => (
                <LessonTreeNode
                  key={lesson.id}
                  lesson={lesson}
                  centerX={centers[lessonIndex]}
                  done={lessonDone(lesson.id)}
                  isRecommended={lesson.id === recommendedId}
                  due={stats[lesson.id]?.dueCount}
                  onOpen={() => onOpen(lesson)}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function LessonTreeNode({
  lesson,
  centerX,
  done,
  isRecommended,
  due,
  onOpen,
}: {
  lesson: LessonMeta;
  centerX: number;
  done: boolean | undefined;
  isRecommended: boolean;
  due: number | undefined;
  onOpen: () => void;
}) {
  const size = isRecommended ? 54 : 46;
  return (
    <div
      className="absolute flex w-[100px] -translate-x-1/2 flex-col items-center"
      style={{ left: centerX }}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full flex-col items-center gap-1"
        title={shortPathLessonTitle(lesson.title)}
      >
        <span
          className={`relative grid flex-none place-items-center rounded-full ${
            isRecommended
              ? "text-(--color-on-accent)"
              : done === true
                ? "border border-(--color-border-hairline) bg-(--color-surface-raised) text-(--color-text-mid)"
                : "border-2 border-(--color-surface-raised) bg-(--color-surface-sunken) text-(--color-text-mid)"
          }`}
          style={{
            width: size,
            height: size,
            ...(isRecommended
              ? {
                  background:
                    "linear-gradient(135deg, var(--color-accent), var(--color-accent-pop))",
                }
              : {}),
            ...(isRecommended
              ? {
                  boxShadow:
                    "0 0 0 4px var(--color-surface), 0 0 0 6px color-mix(in srgb, var(--color-accent-pop) 60%, transparent)",
                }
              : {}),
          }}
        >
          <ThemeIcon
            theme={lesson.theme}
            title={lesson.title}
            size={isRecommended ? 24 : 20}
          />
          {done === true && (
            <span
              className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full border-2 border-(--color-surface) bg-(--color-grade-good) text-[9px] font-extrabold text-(--color-on-accent)"
              aria-label="done"
            >
              ✓
            </span>
          )}
        </span>
        <span
          className={`line-clamp-2 text-center text-[10px] font-extrabold leading-tight ${
            done === true
              ? "text-(--color-text-mid)"
              : isRecommended
                ? "text-(--color-text)"
                : "text-(--color-text-dim)"
          }`}
        >
          <UkrainianTextRuns text={shortPathLessonTitle(lesson.title)} language={lessonLinkLanguage(lesson.id)} />
          {(isRecommended || (due ?? 0) > 0) && (
            <span
              className={`block text-[9px] font-bold ${
                isRecommended
                  ? "text-(--color-accent-pop)"
                  : "text-(--color-text-faint)"
              }`}
            >
              {due === undefined
                ? "…"
                : isRecommended
                  ? due > 0
                    ? `Recommended · ${due} due`
                    : "Recommended"
                  : `${due} due`}
            </span>
          )}
        </span>
      </button>
    </div>
  );
}
