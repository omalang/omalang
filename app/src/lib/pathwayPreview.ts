import type { LanguageCode, LessonMeta } from "./content";
import { deriveCoursePath } from "./pathOrder";

export interface PathwayDefinition {
  readonly id: string;
  readonly label: string;
  readonly official: string | false;
  readonly themes: readonly string[];
  readonly lesson_order?: readonly string[];
  readonly structure_slots?: readonly PathwayStructureSlot[];
}

export interface PathwayStructureSlot {
  readonly id: string;
  readonly label: string;
  readonly lesson_order: readonly string[];
}

interface PathwayPreviewBase {
  readonly schema_version: 1;
  readonly language: string;
  readonly content_version: string;
  readonly provisional: true;
  readonly pathways: readonly PathwayDefinition[];
  readonly theme_to_pathway: Readonly<Record<string, string>>;
  readonly multi_domain_themes: Readonly<Record<string, readonly string[]>>;
  readonly unmapped_themes: readonly string[];
}

export interface PathwayPreviewV0 extends PathwayPreviewBase {
  readonly source: "slice1-theme-mapping";
}

export type UtilityFamily =
  | "quantity_time_measurement"
  | "high_utility_lexis"
  | "grammar_pattern"
  | "social_convention"
  | "clarification_repair"
  | "discourse_relation"
  | "stance_emotion"
  | "communication_language"
  | "pronunciation_spelling_learning_tool";

export interface ThemeReviewProvenance {
  readonly membership_decision_ref: string;
  readonly verification_decision_ref: string | null;
  readonly status: "accepted" | "disputed";
}

export interface ContextOrderingModifier {
  readonly pathway_id: string;
  readonly ordering_modifier: number;
}

export interface ContextOrderingModifiers {
  readonly primary: ContextOrderingModifier;
  readonly secondary: readonly ContextOrderingModifier[];
}

export interface PathwayPreviewV1 extends PathwayPreviewBase {
  readonly source: "pedagogical-review-v1";
  readonly reviewed: true;
  readonly pathways: readonly (PathwayDefinition & {
    readonly lesson_order: readonly string[];
  })[];
  readonly theme_provenance: Readonly<Record<string, ThemeReviewProvenance>>;
  readonly shared_core_themes: Readonly<Record<string, UtilityFamily>>;
  readonly disputed_themes: readonly string[];
  readonly context_ordering_modifiers?: Readonly<
    Record<string, ContextOrderingModifiers>
  >;
  readonly stale_analysis_accepted?: boolean;
}

export type PathwayPreview = PathwayPreviewV0 | PathwayPreviewV1;

export interface PathwayLessonGroups<T> {
  readonly byPathway: Record<string, T[]>;
  readonly essentials: T[];
  readonly unsorted: T[];
}

export interface PathwayProgress {
  readonly ready: number;
  readonly remaining: number;
  readonly total: number;
  /** Words with the Known label; `ready` keeps the old Already knew + Mature count. */
  readonly known: number;
}

interface LessonProgressLike {
  readonly activeWordCount: number;
  readonly counts: {
    readonly alreadyKnew: number;
    readonly mature: number;
  };
  readonly labelCounts: { readonly known: number };
}

type PreviewFetcher = (
  input: string,
  init?: RequestInit
) => Promise<Pick<Response, "ok" | "json">>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

const UTILITY_FAMILIES = new Set<UtilityFamily>([
  "quantity_time_measurement",
  "high_utility_lexis",
  "grammar_pattern",
  "social_convention",
  "clarification_repair",
  "discourse_relation",
  "stance_emotion",
  "communication_language",
  "pronunciation_spelling_learning_tool",
]);

function isPathwayDefinition(
  value: unknown,
  requireLessonOrder: boolean
): value is PathwayDefinition {
  const base =
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.label === "string" &&
    value.label.length > 0 &&
    ((typeof value.official === "string" && value.official.length > 0) ||
      (requireLessonOrder &&
        value.id === "foundations" &&
        value.official === false)) &&
    isStringArray(value.themes);
  if (!base) return false;
  if (!requireLessonOrder) return value.lesson_order === undefined;
  return (
    isStringArray(value.lesson_order) &&
    value.lesson_order.length === new Set(value.lesson_order).size &&
    (value.structure_slots === undefined ||
      (Array.isArray(value.structure_slots) &&
        value.structure_slots.every(
          (slot) =>
            isRecord(slot) &&
            typeof slot.id === "string" &&
            slot.id.length > 0 &&
            typeof slot.label === "string" &&
            slot.label.length > 0 &&
            isStringArray(slot.lesson_order) &&
            slot.lesson_order.length === new Set(slot.lesson_order).size
        )))
  );
}

function isContextOrderingModifier(
  value: unknown,
  allowedPathways: ReadonlySet<string>
): boolean {
  return (
    isRecord(value) &&
    typeof value.pathway_id === "string" &&
    allowedPathways.has(value.pathway_id) &&
    Number.isInteger(value.ordering_modifier) &&
    (value.ordering_modifier as number) >= 0
  );
}

function isContextOrderingModifiersMap(
  value: unknown,
  allowedPathways: ReadonlySet<string>
): boolean {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (modifiers) =>
        isRecord(modifiers) &&
        isContextOrderingModifier(modifiers.primary, allowedPathways) &&
        Array.isArray(modifiers.secondary) &&
        modifiers.secondary.every((modifier) =>
          isContextOrderingModifier(modifier, allowedPathways)
        )
    )
  );
}

function isStringMap(value: unknown, allowedPathways: ReadonlySet<string>): boolean {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (pathwayId) =>
        typeof pathwayId === "string" && allowedPathways.has(pathwayId)
    )
  );
}

function isMultiDomainMap(
  value: unknown,
  allowedPathways: ReadonlySet<string>
): boolean {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (pathwayIds) =>
        isStringArray(pathwayIds) &&
        pathwayIds.length > 1 &&
        new Set(pathwayIds).size === pathwayIds.length &&
        pathwayIds.every((pathwayId) => allowedPathways.has(pathwayId))
    )
  );
}

function isThemeProvenanceMap(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (provenance) =>
        isRecord(provenance) &&
        typeof provenance.membership_decision_ref === "string" &&
        provenance.membership_decision_ref.length > 0 &&
        (provenance.verification_decision_ref === null ||
          (typeof provenance.verification_decision_ref === "string" &&
            provenance.verification_decision_ref.length > 0)) &&
        (provenance.status === "accepted" || provenance.status === "disputed")
    )
  );
}

function isSharedCoreMap(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (family) =>
        typeof family === "string" &&
        UTILITY_FAMILIES.has(family as UtilityFamily)
    )
  );
}

function parsePreview(
  value: unknown,
  language: LanguageCode,
  contentVersion: string
): PathwayPreview | null {
  if (
    !isRecord(value) ||
    value.schema_version !== 1 ||
    value.language !== language ||
    value.content_version !== contentVersion ||
    value.provisional !== true ||
    !Array.isArray(value.pathways) ||
    !isStringArray(value.unmapped_themes)
  ) {
    return null;
  }

  const isV1 = value.source === "pedagogical-review-v1";
  if (
    value.source !== "slice1-theme-mapping" &&
    value.source !== "pedagogical-review-v1"
  ) {
    return null;
  }
  if (
    !value.pathways.every((pathway) =>
      isPathwayDefinition(pathway, isV1)
    )
  ) {
    return null;
  }
  const pathwayIds = value.pathways.map((pathway) => pathway.id);
  const allowedPathways = new Set(pathwayIds);
  if (
    allowedPathways.size !== pathwayIds.length ||
    !isStringMap(value.theme_to_pathway, allowedPathways) ||
    !isMultiDomainMap(value.multi_domain_themes, allowedPathways)
  ) {
    return null;
  }

  if (isV1) {
    if (
      value.reviewed !== true ||
      !isThemeProvenanceMap(value.theme_provenance) ||
      !isSharedCoreMap(value.shared_core_themes) ||
      !isStringArray(value.disputed_themes) ||
      value.disputed_themes.length !== new Set(value.disputed_themes).size ||
      (value.context_ordering_modifiers !== undefined &&
        !isContextOrderingModifiersMap(
          value.context_ordering_modifiers,
          allowedPathways
        )) ||
      (value.stale_analysis_accepted !== undefined &&
        typeof value.stale_analysis_accepted !== "boolean")
    ) {
      return null;
    }
  } else if (
    value.reviewed !== undefined ||
    value.theme_provenance !== undefined ||
    value.shared_core_themes !== undefined ||
    value.disputed_themes !== undefined
  ) {
    return null;
  }

  return value as unknown as PathwayPreview;
}

export function isReviewedPathwayPreview(
  preview: PathwayPreview
): preview is PathwayPreviewV1 {
  return preview.source === "pedagogical-review-v1";
}

export function trailheadModeForPreview(
  preview: PathwayPreview | null
): "single" | "multi" {
  return preview && isReviewedPathwayPreview(preview) ? "multi" : "single";
}

const previewMemo = new Map<string, Promise<PathwayPreview | null>>();

/** Drop memoised overlays (tests; a language switch keeps them keyed apart). */
export function clearPathwayPreviewMemo(): void {
  previewMemo.clear();
}

/**
 * Prefer reviewed v1; missing, malformed, or stale data falls back to v0.
 *
 * The default fetcher is memoised per language and content version for the
 * page's lifetime: Home, Pathways and Library each asked for
 * the ~75 KB overlay, and one page life fetched it twice. A null result is
 * not memoised, so a transient failure is retried on the next call.
 */
export function loadPathwayPreview(
  language: LanguageCode,
  contentVersion: string,
  fetcher?: PreviewFetcher
): Promise<PathwayPreview | null> {
  if (fetcher) return fetchPathwayPreview(language, contentVersion, fetcher);
  const key = language + ":" + contentVersion;
  const memo = previewMemo.get(key);
  if (memo) return memo;
  const promise = fetchPathwayPreview(language, contentVersion, fetch).then((preview) => {
    if (!preview && previewMemo.get(key) === promise) previewMemo.delete(key);
    return preview;
  });
  previewMemo.set(key, promise);
  return promise;
}

async function fetchPathwayPreview(
  language: LanguageCode,
  contentVersion: string,
  fetcher: PreviewFetcher
): Promise<PathwayPreview | null> {
  for (const version of ["v1", "v0"] as const) {
    try {
      const response = await fetcher(
        "/content/" + language + "/pathways." + version + ".json",
        // Revalidate every time (ETag → 304), never serve a stale overlay.
        { cache: "no-cache" }
      );
      if (!response.ok) continue;
      const preview = parsePreview(
        await response.json(),
        language,
        contentVersion
      );
      if (preview) return preview;
    } catch {
      // Try the next lower-authority artifact.
    }
  }
  return null;
}

export function groupLessonsByPathway<T extends Pick<LessonMeta, "theme">>(
  lessons: readonly T[],
  preview: PathwayPreview
): PathwayLessonGroups<T> {
  const byPathway = Object.fromEntries(
    preview.pathways.map((pathway) => [pathway.id, [] as T[]])
  );
  const essentials: T[] = [];
  const unsorted: T[] = [];

  for (const lesson of lessons) {
    if (
      isReviewedPathwayPreview(preview) &&
      Object.hasOwn(preview.shared_core_themes, lesson.theme)
    ) {
      essentials.push(lesson);
      continue;
    }
    const pathwayId =
      preview.theme_to_pathway[lesson.theme] ??
      preview.multi_domain_themes[lesson.theme]?.[0];
    if (pathwayId && Object.hasOwn(byPathway, pathwayId)) {
      byPathway[pathwayId].push(lesson);
    } else {
      unsorted.push(lesson);
    }
  }

  return { byPathway, essentials, unsorted };
}

/**
 * Use reviewed v1 order as the pathway baseline. Missing/stale ids are
 * filtered out; newly classified lessons append in their existing
 * course order.
 */
export function orderReviewedPathwayLessons<T extends { readonly id: string }>(
  lessonsInCourseOrder: readonly T[],
  pathway: PathwayDefinition
): T[] {
  if (!pathway.lesson_order) return [...lessonsInCourseOrder];
  const byId = new Map(
    lessonsInCourseOrder.map((lesson) => [lesson.id, lesson])
  );
  const reviewed = pathway.lesson_order.flatMap((lessonId) => {
    const lesson = byId.get(lessonId);
    return lesson ? [lesson] : [];
  });
  const reviewedIds = new Set(reviewed.map((lesson) => lesson.id));
  return [
    ...reviewed,
    ...lessonsInCourseOrder.filter(
      (lesson) => !reviewedIds.has(lesson.id)
    ),
  ];
}

/** Apply reviewed pathway order, then derive deterministic runtime units. */
export function deriveReviewedPathwayLessons(
  lessonsInCourseOrder: readonly LessonMeta[],
  pathway: PathwayDefinition
): LessonMeta[] {
  const reviewedBaseline = orderReviewedPathwayLessons(
    lessonsInCourseOrder,
    pathway
  );
  return deriveCoursePath(reviewedBaseline).lessons;
}

export function nextLessonOnPathway<T extends { readonly id: string; readonly title: string }>(
  trail: readonly T[],
  lessonId: string
): T | null {
  const index = trail.findIndex((lesson) => lesson.id === lessonId);
  if (index < 0) return null;
  return trail[index + 1] ?? null;
}

export function secondaryPathwaysForTheme(
  preview: PathwayPreview,
  theme: string
): Array<Pick<PathwayDefinition, "id" | "label">> {
  const secondaryIds = preview.multi_domain_themes[theme]?.slice(1) ?? [];
  const byId = new Map(preview.pathways.map((pathway) => [pathway.id, pathway]));
  return secondaryIds.flatMap((id) => {
    const pathway = byId.get(id);
    return pathway ? [{ id: pathway.id, label: pathway.label }] : [];
  });
}

export function aggregatePathwayProgress(
  lessons: readonly Pick<LessonMeta, "id">[],
  byLesson: ReadonlyMap<string, LessonProgressLike>
): PathwayProgress {
  let ready = 0;
  let total = 0;
  let known = 0;
  for (const lesson of lessons) {
    const state = byLesson.get(lesson.id);
    if (!state) continue;
    const lessonTotal = Math.max(0, state.activeWordCount);
    const lessonReady = Math.min(
      lessonTotal,
      Math.max(0, state.counts.alreadyKnew) + Math.max(0, state.counts.mature)
    );
    const lessonKnown = Math.min(
      lessonTotal,
      Math.max(0, state.labelCounts.known)
    );
    ready += lessonReady;
    total += lessonTotal;
    known += lessonKnown;
  }
  return { ready, remaining: total - ready, total, known };
}
