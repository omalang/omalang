export interface UpcomingLessonRef {
  readonly id: string;
  readonly title: string;
}

export interface HomeUpcoming {
  readonly next: string;
  readonly then: readonly string[];
}

export function homeUpcoming(input: {
  readonly lessons: readonly UpcomingLessonRef[];
  readonly selection: { readonly lessonId: string; readonly lessonTitle: string } | null;
  readonly isCompleted: (lessonId: string) => boolean;
}): HomeUpcoming | null {
  const selection = input.selection;
  const next = selection?.lessonTitle.trim() ?? "";
  if (!selection || !next || next === selection.lessonId.trim()) return null;
  const position = input.lessons.findIndex((lesson) => lesson.id === selection.lessonId);
  const then = position < 0 ? [] : input.lessons.slice(position + 1)
    .filter((lesson) => !input.isCompleted(lesson.id) && lesson.title.trim() !== "")
    .slice(0, 2)
    .map((lesson) => lesson.title.trim());
  return { next, then };
}

export function trailAheadTitles(input: {
  readonly walk: readonly string[];
  readonly currentId: string | null;
  readonly ahead: number;
  readonly titleOf: (lessonId: string) => string | null | undefined;
}): (string | null)[] {
  const count = Math.max(0, Math.min(3, input.ahead));
  const position = input.currentId === null ? -1 : input.walk.indexOf(input.currentId);
  return Array.from({ length: count }, (_, i) => {
    const id = position < 0 ? undefined : input.walk[position + 1 + i];
    return id === undefined ? null : input.titleOf(id)?.trim() || null;
  });
}

export function upNextLabel(title: string | null | undefined): string | null {
  const name = title?.trim();
  return name ? `Up next: ${name}` : null;
}
