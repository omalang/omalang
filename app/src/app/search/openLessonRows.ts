import type { ContentIndex, LessonMeta, SearchRow } from "@/lib/content";
import { FOUNDATIONS_PATHWAY } from "@/lib/courseGating";

/** Card -> the ordinary lessons that hold it, in the course's order; built once per index. */
const lessonsByCard = new WeakMap<ContentIndex, Map<string, LessonMeta[]>>();

function cardLessons(index: ContentIndex): Map<string, LessonMeta[]> {
  const cached = lessonsByCard.get(index);
  if (cached) return cached;
  const table = new Map<string, LessonMeta[]>();
  for (const lesson of index.lessons) {
    for (const [card] of lesson.m) {
      const lessons = table.get(card);
      if (lessons) lessons.push(lesson);
      else table.set(card, [lesson]);
    }
  }
  lessonsByCard.set(index, table);
  return table;
}

/**
 * The rows Search may show, each with the lesson it is shown from. A row whose
 * own lesson is closed is shown from an open lesson holding the same card,
 * Foundations first; a card with no open lesson stays hidden. The loaded rows
 * are used again when a pathway opens, so a changed row is a copy.
 */
export function openLessonRows(
  index: ContentIndex,
  rows: readonly SearchRow[],
  evaluation: { isVisible(lessonId: string): boolean; pathwayOf(lessonId: string): string | undefined },
): SearchRow[] {
  const own = rows.map((row) => evaluation.isVisible(row[4]));
  // A card already listed gets no second row.
  const listed = new Set(rows.filter((_, i) => own[i]).map((row) => row[0]));
  const table = cardLessons(index);
  const open: SearchRow[] = [];
  rows.forEach((row, i) => {
    if (own[i]) {
      open.push(row);
      return;
    }
    if (listed.has(row[0])) return;
    const visible = table.get(row[0])?.filter((lesson) => evaluation.isVisible(lesson.id)) ?? [];
    const lesson = visible.find(({ id }) => evaluation.pathwayOf(id) === FOUNDATIONS_PATHWAY) ?? visible[0];
    if (!lesson) return;
    const copy: SearchRow = [...row];
    copy[4] = lesson.id;
    listed.add(row[0]);
    open.push(copy);
  });
  return open;
}

/**
 * Whether one of a result's lessons lets its word be added: a startable lesson
 * that teaches it. A course without teaching notes teaches every word it holds,
 * as on the Library's lesson page.
 */
export function startableHere(
  placements: readonly { row: SearchRow; meta?: LessonMeta }[],
  canStart: (lessonId: string) => boolean,
): boolean {
  return placements.some(({ meta, row }) =>
    !!meta && (!meta.teaching || meta.teaching[meta.m.findIndex(([card]) => card === row[0])]?.review_of === null) && canStart(meta.id));
}
