import { FOUNDATIONS_PATHWAY } from "./courseGating";
import type { PathwayPreviewV1, UtilityFamily } from "./pathwayPreview";

export interface LibraryLessonLike {
  readonly id: string;
  readonly theme: string;
  /** The lesson's title, which carries its theme's label (themeLabelFromTitles). */
  readonly title?: string;
}

export interface LibraryThemeGroup<T extends LibraryLessonLike> {
  readonly theme: string;
  readonly themeTitle: string;
  readonly lessons: T[];
}

export interface LibraryCategoryGroup<T extends LibraryLessonLike> {
  readonly id: UtilityFamily;
  readonly label: string;
  readonly themes: LibraryThemeGroup<T>[];
  readonly lessons: T[];
}

export interface LibrarySection<T extends LibraryLessonLike> {
  readonly id: string;
  readonly label: string;
  readonly kind: "pathway" | "shared" | "more";
  readonly themes: LibraryThemeGroup<T>[];
  readonly categories: LibraryCategoryGroup<T>[];
  readonly lessons: T[];
}

export interface LibraryFlatGrouping<T extends LibraryLessonLike> {
  readonly mode: "flat";
  readonly themes: LibraryThemeGroup<T>[];
}

export interface LibraryPathwayGrouping<T extends LibraryLessonLike> {
  readonly mode: "pathways";
  readonly sections: LibrarySection<T>[];
}

export type LibraryGrouping<T extends LibraryLessonLike> =
  | LibraryFlatGrouping<T>
  | LibraryPathwayGrouping<T>;

const SHARED_CATEGORY_LABELS: readonly [UtilityFamily, string][] = [
  ["high_utility_lexis", "High-utility words"],
  ["social_convention", "Social conventions"],
  ["quantity_time_measurement", "Numbers time & measure"],
  ["stance_emotion", "Feelings & opinions"],
  ["communication_language", "Communication & language"],
  ["discourse_relation", "Connecting words"],
];

/**
 * The tree build's overflow themes (`overflow__<pathway>`, `__2`.) hold a
 * pathway's extra lessons ("Foundations: more words 3"). Learners see them as
 * one "More words" group after the named themes, never the internal key
 */
const OVERFLOW_THEME = /^overflow__/;
export const MORE_WORDS_THEME = "more_words";
const themeGroupKey = (theme: string) => OVERFLOW_THEME.test(theme) ? MORE_WORDS_THEME : theme;

/** Words a title keeps in lower case unless one begins it. */
const SMALL_WORDS = new Set([
  "a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "nor",
  "of", "on", "or", "per", "the", "to", "via", "vs", "with", "&",
]);

/**
 * A theme key as a title, for a theme whose lessons carry no label:
 * "availability_and_opportunity" -> "Availability and Opportunity".
 */
export function prettifyLibraryTheme(theme: string): string {
  return theme
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word, index) =>
      index > 0 && SMALL_WORDS.has(word.toLowerCase())
        ? word.toLowerCase()
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(" ");
}

/**
 * A theme's label, as its lessons carry it. The course build titles a lesson
 * with its theme's label ("Greetings & Politeness", "Greetings & Politeness 2");
 * an Essentials lesson carries it after its set ("Essentials 1 · Ability and
 * Skill") or not at all ("Essentials 2"). The label most titles carry, the
 * first on a tie; null when none carries one.
 */
export function themeLabelFromTitles(titles: readonly (string | undefined)[]): string | null {
  const counts = new Map<string, number>();
  for (const title of titles) {
    if (!title) continue;
    const label = (title.split(" · ").at(-1) ?? "")
      .replace(/\s+\(\d+\)$/, "")
      .replace(/\s+\d+$/, "")
      .trim();
    // A bare Essentials lesson, or a theme key the build fell back to.
    if (!label || /^Essentials$/.test(label) || /^[a-z0-9_]+$/.test(label)) continue;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  let best: string | null = null;
  let most = 0;
  for (const [label, count] of counts) {
    if (count > most) {
      best = label;
      most = count;
    }
  }
  return best;
}

/** Preserve first appearance for theme groups and lessons within each group. */
export function groupLibraryLessonsByTheme<T extends LibraryLessonLike>(
  lessons: readonly T[],
  preferredThemeOrder?: readonly string[]
): LibraryThemeGroup<T>[] {
  const byTheme = new Map<string, T[]>();
  const firstAppearance: string[] = [];
  for (const lesson of lessons) {
    const key = themeGroupKey(lesson.theme);
    let bucket = byTheme.get(key);
    if (!bucket) {
      bucket = [];
      byTheme.set(key, bucket);
      firstAppearance.push(key);
    }
    bucket.push(lesson);
  }

  const uniquePreferredThemes = preferredThemeOrder
    ? [...new Set(preferredThemeOrder.map(themeGroupKey))]
    : undefined;
  const orderedThemes = (uniquePreferredThemes
    ? [
        ...uniquePreferredThemes.filter((theme) => byTheme.has(theme)),
        ...firstAppearance.filter((theme) => !uniquePreferredThemes.includes(theme)),
      ]
    : firstAppearance
  ).filter((theme) => theme !== MORE_WORDS_THEME);
  if (byTheme.has(MORE_WORDS_THEME)) orderedThemes.push(MORE_WORDS_THEME);
  return orderedThemes.map((theme) => {
    const grouped = byTheme.get(theme)!;
    return {
      theme,
      themeTitle: theme === MORE_WORDS_THEME
        ? "More words"
        : themeLabelFromTitles(grouped.map(({ title }) => title)) ?? prettifyLibraryTheme(theme),
      lessons: grouped,
    };
  });
}

function orderPathwayLessons<T extends LibraryLessonLike>(
  lessons: readonly T[],
  lessonOrder: readonly string[]
): T[] {
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  const reviewed = lessonOrder.flatMap((id) => {
    const lesson = byId.get(id);
    return lesson ? [lesson] : [];
  });
  const reviewedIds = new Set(reviewed.map(({ id }) => id));
  return [...reviewed, ...lessons.filter(({ id }) => !reviewedIds.has(id))];
}

/**
 * A pathway's theme list says which themes it holds; it is not a course order
 * For these languages a
 * pathway section's theme groups follow its lessons' course order; the others
 * keep the theme-list order until their own change is scoped.
 */
const COURSE_ORDER_GROUP_LANGUAGES: ReadonlySet<string> = new Set(["fi"]);

/**
 * Build the Library hierarchy from reviewed v1 pathway data. A lesson is
 * claimed by the first pathway whose theme list contains it, then by shared
 * essentials, then by More. Without reviewed data, retain the flat grouping.
 */
export function groupLibraryLessons<T extends LibraryLessonLike>(
  lessons: readonly T[],
  preview: PathwayPreviewV1 | null | undefined
): LibraryGrouping<T> {
  if (!preview) {
    return { mode: "flat", themes: groupLibraryLessonsByTheme(lessons) };
  }

  const uniqueLessons: T[] = [];
  const inputIds = new Set<string>();
  for (const lesson of lessons) {
    if (inputIds.has(lesson.id)) continue;
    inputIds.add(lesson.id);
    uniqueLessons.push(lesson);
  }

  const placedIds = new Set<string>();
  const courseOrderGroups = COURSE_ORDER_GROUP_LANGUAGES.has(preview.language);
  const pathwaySections = preview.pathways.map((pathway) => {
    const pathwayThemes = new Set(pathway.themes);
    const matching = uniqueLessons.filter(
      (lesson) => !placedIds.has(lesson.id) && pathwayThemes.has(lesson.theme)
    );
    const ordered = orderPathwayLessons(matching, pathway.lesson_order);
    ordered.forEach(({ id }) => placedIds.add(id));
    return {
      id: `pathway:${pathway.id}`,
      label: pathway.label,
      kind: "pathway" as const,
      themes: groupLibraryLessonsByTheme(ordered, courseOrderGroups ? undefined : pathway.themes),
      categories: [],
      lessons: ordered,
    };
  });

  const sharedLessons = uniqueLessons.filter(
    (lesson) =>
      !placedIds.has(lesson.id) &&
      SHARED_CATEGORY_LABELS.some(
        ([category]) => preview.shared_core_themes[lesson.theme] === category
      )
  );
  sharedLessons.forEach(({ id }) => placedIds.add(id));
  const categories = SHARED_CATEGORY_LABELS.flatMap(([id, label]) => {
    const categoryLessons = sharedLessons.filter(
      (lesson) => preview.shared_core_themes[lesson.theme] === id
    );
    return categoryLessons.length > 0
      ? [{
          id,
          label,
          themes: groupLibraryLessonsByTheme(categoryLessons),
          lessons: categoryLessons,
        }]
      : [];
  });
  const sharedSection: LibrarySection<T> = {
    id: "shared-essentials",
    label: "Shared essentials",
    kind: "shared",
    themes: [],
    categories,
    lessons: sharedLessons,
  };

  const moreLessons = uniqueLessons.filter(({ id }) => !placedIds.has(id));
  const moreSection: LibrarySection<T> = {
    id: "more",
    label: "More",
    kind: "more",
    themes: groupLibraryLessonsByTheme(moreLessons),
    categories: [],
    lessons: moreLessons,
  };

  return {
    mode: "pathways",
    sections: [...pathwaySections, sharedSection, moreSection],
  };
}

/**
 * The pathways a gated course opens later: those with no lesson to list yet.
 * Foundations is never gated, so it isn't one of them even when it's empty.
 */
export function closedPathwayCount<T extends LibraryLessonLike>(
  sections: readonly LibrarySection<T>[]
): number {
  return sections.filter(
    ({ id, kind, lessons }) =>
      kind === "pathway" && id !== `pathway:${FOUNDATIONS_PATHWAY}` && lessons.length === 0
  ).length;
}
