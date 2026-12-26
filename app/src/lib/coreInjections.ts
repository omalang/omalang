import { overlayKnownMissing, rememberOverlayMissing } from "./overlayMissing";
import type {
  ContentIndex,
  LanguageCode,
  LessonMember,
  LessonMeta,
} from "./content";
import { BEGINNER_LESSON_IDS } from "./beginnerPath";
import { buildNidLocationMap } from "./customLesson";
import type {
  PathwayDefinition,
  PathwayPreviewV1,
  UtilityFamily,
} from "./pathwayPreview";

export type CoreInjectionTier =
  | "universal"
  | "spread"
  // Reserved for the item-level audit overlay.
  | "secondary"
  | "tertiary";

export interface CoreInjection {
  readonly nid: string;
  readonly tier: CoreInjectionTier;
  readonly rank: number;
}

export interface CoreInjectionsData {
  readonly schema_version:
    | "core-injections.v1"
    | "core-injections.v1.draft";
  readonly language: string;
  readonly content_version: string;
  readonly universal_tier: readonly string[];
  readonly tiers: Readonly<{
    universal: readonly string[];
    spread: readonly string[];
    secondary?: readonly string[];
    tertiary?: readonly string[];
  }>;
  readonly injections: Readonly<
    Record<string, Readonly<Record<string, readonly CoreInjection[]>>>
  >;
  readonly unplaced: readonly unknown[];
  readonly report: Readonly<Record<string, unknown>>;
}

export interface FoundationsSuppressedItem {
  readonly lesson: string;
  readonly nid: string;
}

export interface FoundationsPolishData {
  readonly schema_version: 1;
  readonly language: string;
  readonly content_version: string;
  readonly source: "foundations-polish-v1";
  readonly lesson_order: readonly string[];
  readonly suppressed_items: readonly FoundationsSuppressedItem[];
  readonly toolkit_nids: readonly string[];
}

type CoreInjectionsFetcher = (
  input: string,
  init?: RequestInit
) => Promise<Pick<Response, "ok" | "json">>;

type FoundationsPolishFetcher = CoreInjectionsFetcher;

export const FOUNDATIONS_PATHWAY: PathwayDefinition = {
  id: "foundations",
  label: "Foundations",
  official: "Foundations",
  themes: [],
  lesson_order: [],
};

export const FOUNDATIONS_CATEGORY_PRIORITY: readonly UtilityFamily[] = [
  "social_convention",
  "high_utility_lexis",
  "quantity_time_measurement",
  "communication_language",
  "discourse_relation",
  "stance_emotion",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUniqueStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.length > 0) &&
    value.length === new Set(value).size
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[]
): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return sameStrings(actual, sortedExpected);
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length && left.every((value, index) => value === right[index])
  );
}

const ORDERING_COMPLEXITY_MODIFIER: Readonly<Record<CoreInjectionTier, number>> = {
  universal: 0,
  spread: 1,
  // Audit extension points (§2-D).
  secondary: 1,
  tertiary: 2,
};

/** Contextual ordering only; never persist this value as base complexity. */
export function effectiveOrderingComplexity(
  baseComplexity: number,
  tier: CoreInjectionTier
): number {
  return baseComplexity + ORDERING_COMPLEXITY_MODIFIER[tier];
}

function isCoreInjectionTier(value: unknown): value is CoreInjectionTier {
  return (
    typeof value === "string" &&
    Object.hasOwn(ORDERING_COMPLEXITY_MODIFIER, value)
  );
}

function compareInjections(left: CoreInjection, right: CoreInjection): number {
  return (
    Number(left.tier !== "universal") - Number(right.tier !== "universal") ||
    effectiveOrderingComplexity(left.rank, left.tier) -
      effectiveOrderingComplexity(right.rank, right.tier) ||
    ORDERING_COMPLEXITY_MODIFIER[left.tier] -
      ORDERING_COMPLEXITY_MODIFIER[right.tier] ||
    left.rank - right.rank ||
    left.nid.localeCompare(right.nid)
  );
}

function parseCoreInjections(
  value: unknown,
  language: LanguageCode,
  contentVersion: string
): CoreInjectionsData | null {
  if (
    !isRecord(value) ||
    (value.schema_version !== "core-injections.v1" &&
      value.schema_version !== "core-injections.v1.draft") ||
    value.language !== language ||
    value.content_version !== contentVersion ||
    !isUniqueStringArray(value.universal_tier) ||
    !isRecord(value.tiers) ||
    !isUniqueStringArray(value.tiers.universal) ||
    !isUniqueStringArray(value.tiers.spread) ||
    (value.tiers.secondary !== undefined &&
      !isUniqueStringArray(value.tiers.secondary)) ||
    (value.tiers.tertiary !== undefined &&
      !isUniqueStringArray(value.tiers.tertiary)) ||
    !sameStrings(value.universal_tier, value.tiers.universal) ||
    !isRecord(value.injections) ||
    !Array.isArray(value.unplaced) ||
    !isRecord(value.report)
  ) {
    return null;
  }

  const tierByNid = new Map<string, CoreInjectionTier>();
  for (const nid of value.tiers.universal) tierByNid.set(nid, "universal");
  for (const nid of value.tiers.spread) {
    if (tierByNid.has(nid)) return null;
    tierByNid.set(nid, "spread");
  }
  for (const tier of ["secondary", "tertiary"] as const) {
    const nids = value.tiers[tier] as readonly string[] | undefined;
    for (const nid of nids ?? []) {
      if (tierByNid.has(nid)) return null;
      tierByNid.set(nid, tier);
    }
  }

  for (const [pathwayId, lessons] of Object.entries(value.injections)) {
    if (!pathwayId || !isRecord(lessons)) return null;
    for (const [lessonId, assignments] of Object.entries(lessons)) {
      if (!lessonId || !Array.isArray(assignments)) return null;
      const seen = new Set<string>();
      for (const assignment of assignments) {
        if (
          !isRecord(assignment) ||
          typeof assignment.nid !== "string" ||
          assignment.nid.length === 0 ||
          !isCoreInjectionTier(assignment.tier) ||
          tierByNid.get(assignment.nid) !== assignment.tier ||
          !Number.isInteger(assignment.rank) ||
          (assignment.rank as number) < 1 ||
          seen.has(assignment.nid)
        ) {
          return null;
        }
        seen.add(assignment.nid);
      }
    }
  }

  return value as unknown as CoreInjectionsData;
}

/** Missing, malformed, wrong-language, or stale data disables the overlay. */
export async function loadCoreInjections(
  language: LanguageCode,
  contentVersion: string,
  fetcher: CoreInjectionsFetcher = fetch
): Promise<CoreInjectionsData | null> {
  try {
    // Only the real network path is remembered; injected fetchers (tests) are not.
    const remember = fetcher === fetch;
    if (remember && overlayKnownMissing("core-injections.v1.json", language, contentVersion)) return null;
    const response = await fetcher(
      `/content/${language}/core-injections.v1.json`,
      { cache: "no-store" }
    );
    if (!response.ok) {
      if (remember && (response as Response).status === 404) rememberOverlayMissing("core-injections.v1.json", language, contentVersion);
      return null;
    }
    return parseCoreInjections(await response.json(), language, contentVersion);
  } catch {
    return null;
  }
}

function parseFoundationsPolish(
  value: unknown,
  language: LanguageCode,
  contentVersion: string
): FoundationsPolishData | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "schema_version",
      "language",
      "content_version",
      "source",
      "lesson_order",
      "suppressed_items",
      "toolkit_nids",
    ]) ||
    value.schema_version !== 1 ||
    value.language !== language ||
    value.content_version !== contentVersion ||
    value.source !== "foundations-polish-v1" ||
    !isUniqueStringArray(value.lesson_order) ||
    !isUniqueStringArray(value.toolkit_nids) ||
    !Array.isArray(value.suppressed_items)
  ) {
    return null;
  }
  const seenSuppressions = new Set<string>();
  for (const item of value.suppressed_items) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, ["lesson", "nid"]) ||
      typeof item.lesson !== "string" ||
      item.lesson.length === 0 ||
      typeof item.nid !== "string" ||
      item.nid.length === 0
    ) {
      return null;
    }
    const key = `${item.lesson}\u0000${item.nid}`;
    if (seenSuppressions.has(key)) return null;
    seenSuppressions.add(key);
  }
  return value as unknown as FoundationsPolishData;
}

/** Missing, malformed, wrong-language, or stale data preserves legacy behavior. */
export async function loadFoundationsPolish(
  language: LanguageCode,
  contentVersion: string,
  fetcher: FoundationsPolishFetcher = fetch
): Promise<FoundationsPolishData | null> {
  try {
    // Only the real network path is remembered; injected fetchers (tests) are not.
    const remember = fetcher === fetch;
    if (remember && overlayKnownMissing("foundations.v1.json", language, contentVersion)) return null;
    const response = await fetcher(
      `/content/${language}/foundations.v1.json`,
      { cache: "no-store" }
    );
    if (!response.ok) {
      if (remember && (response as Response).status === 404) rememberOverlayMissing("foundations.v1.json", language, contentVersion);
      return null;
    }
    return parseFoundationsPolish(
      await response.json(),
      language,
      contentVersion
    );
  } catch {
    return null;
  }
}

/** Suppress realized duplicates only while viewing/studying Foundations. */
export function filterFoundationsMembers<T extends Pick<LessonMember, "nid">>(
  members: readonly T[],
  data: FoundationsPolishData | null | undefined,
  pathwayId: string | null | undefined,
  lessonId: string
): T[] {
  if (!data || pathwayId !== FOUNDATIONS_PATHWAY.id) return [...members];
  const suppressed = new Set([
    ...data.suppressed_items
      .filter((item) => item.lesson === lessonId)
      .map((item) => item.nid),
    ...(data.lesson_order.includes(lessonId) ? data.toolkit_nids : []),
  ]);
  return suppressed.size === 0
    ? [...members]
    : members.filter(({ nid }) => !suppressed.has(nid));
}

export function lessonInjections(
  data: CoreInjectionsData | null | undefined,
  pathwayId: string | null | undefined,
  lessonId: string
): CoreInjection[] {
  if (!data || !pathwayId) return [];
  return [...(data.injections[pathwayId]?.[lessonId] ?? [])].sort(compareInjections);
}

/** Append valid injected triples after the lesson's own cards for one pathway. */
export function mergePathwayLessonInjections(
  index: ContentIndex,
  lessons: readonly LessonMeta[],
  data: CoreInjectionsData | null | undefined,
  pathwayId: string | null | undefined
): LessonMeta[] {
  if (
    !data ||
    !pathwayId ||
    data.language !== index.language ||
    data.content_version !== index.version
  ) {
    return [...lessons];
  }
  const locations = buildNidLocationMap(index);
  return lessons.map((lesson) => {
    const seen = new Set(lesson.m.map(([nid]) => nid));
    const injected = lessonInjections(data, pathwayId, lesson.id).flatMap(
      ({ nid }) => {
        const triple = locations.get(nid)?.triple;
        if (!triple || seen.has(nid)) return [];
        seen.add(nid);
        return [triple];
      }
    );
    return injected.length > 0 ? { ...lesson, m: [...lesson.m, ...injected] } : lesson;
  });
}

/** Own fresh terms stay first; injected fresh terms follow in placement rank. */
export function buildPathwayLearnPool(
  ownMembers: readonly LessonMember[],
  injectedMembers: readonly LessonMember[],
  assignments: readonly CoreInjection[],
  knownNids: ReadonlySet<string>,
  limit: number
): LessonMember[] {
  const ownNids = new Set(ownMembers.map(({ nid }) => nid));
  const ownFresh = ownMembers.filter(({ nid }) => !knownNids.has(nid));
  const injectedByNid = new Map(
    injectedMembers.map((item) => [item.nid, item] as const)
  );
  const injectedFresh = [...assignments]
    .sort(compareInjections)
    .flatMap(({ nid }) => {
      const item = injectedByNid.get(nid);
      return item && !ownNids.has(nid) && !knownNids.has(nid) ? [item] : [];
    });
  return [...ownFresh, ...injectedFresh].slice(0, Math.max(0, limit));
}

function finalizedToolkitPrefix(
  lessons: readonly LessonMeta[] | undefined
): LessonMeta[] {
  if (
    !lessons ||
    lessons.length !== BEGINNER_LESSON_IDS.length ||
    lessons.some(
      (lesson, index) =>
        lesson.id !== BEGINNER_LESSON_IDS[index] ||
        lesson.theme !== "__beginner__"
    )
  ) {
    return [];
  }
  const seenNids = new Set<string>();
  for (const lesson of lessons) {
    for (const [nid] of lesson.m) {
      if (seenNids.has(nid)) return [];
      seenNids.add(nid);
    }
  }
  return [...lessons];
}

function withoutToolkitDuplicates(
  lessons: readonly LessonMeta[],
  toolkitNids: ReadonlySet<string>
): LessonMeta[] {
  if (toolkitNids.size === 0) return [...lessons];
  return lessons.map((lesson) => {
    const members = lesson.m.filter(([nid]) => !toolkitNids.has(nid));
    return members.length === lesson.m.length ? lesson : { ...lesson, m: members };
  });
}
export function createFoundationsLessons(
  lessons: readonly LessonMeta[],
  preview: PathwayPreviewV1,
  polish?: FoundationsPolishData | null,
  toolkit?: readonly LessonMeta[]
): LessonMeta[] {
  const categoryRank = new Map(
    FOUNDATIONS_CATEGORY_PRIORITY.map((category, index) => [category, index])
  );
  const legacyOrdered = lessons
    .filter((lesson) => Object.hasOwn(preview.shared_core_themes, lesson.theme))
    .sort((left, right) => {
      const leftCategory = preview.shared_core_themes[left.theme];
      const rightCategory = preview.shared_core_themes[right.theme];
      return (
        (categoryRank.get(leftCategory) ?? Number.MAX_SAFE_INTEGER) -
          (categoryRank.get(rightCategory) ?? Number.MAX_SAFE_INTEGER) ||
        (left.placement_mean ?? left.c) - (right.placement_mean ?? right.c) ||
        left.order - right.order ||
        left.id.localeCompare(right.id)
      );
    });
  const foundations = preview.pathways.find(
    ({ id }) => id === FOUNDATIONS_PATHWAY.id
  );
  const artifactLessonOrder =
    foundations && foundations.lesson_order.length > 0
      ? foundations.lesson_order
      : null;

  // Foundations ordering used to exist in both the build and this client, so the
  // client-side legacy sort silently won. A non-empty v1 artifact order is now
  // authoritative and also wins over polish; polish only reorders the legacy path.
  const requestedOrder = artifactLessonOrder ?? polish?.lesson_order;
  const ordered = !requestedOrder
    ? legacyOrdered
    : (() => {
        const byId = new Map(legacyOrdered.map((lesson) => [lesson.id, lesson]));
        const listed = requestedOrder.flatMap((lessonId) => {
          const lesson = byId.get(lessonId);
          return lesson ? [lesson] : [];
        });
        const listedIds = new Set(listed.map(({ id }) => id));
        return [
          ...listed,
          ...legacyOrdered.filter(({ id }) => !listedIds.has(id)),
        ];
      })();
  const prefix = finalizedToolkitPrefix(toolkit);
  return [
    ...prefix,
    ...withoutToolkitDuplicates(
      ordered,
      new Set(prefix.flatMap((lesson) => lesson.m.map(([nid]) => nid)))
    ),
  ];
}

export function createFoundationsPathway(
  lessons: readonly LessonMeta[],
  preview: PathwayPreviewV1,
  polish?: FoundationsPolishData | null,
  toolkit?: readonly LessonMeta[]
): PathwayDefinition {
  const ordered = createFoundationsLessons(lessons, preview, polish, toolkit);
  return {
    ...FOUNDATIONS_PATHWAY,
    themes: [...new Set(ordered.map(({ theme }) => theme))],
    lesson_order: ordered.map(({ id }) => id),
  };
}

export function withFoundationsPathway(
  lessons: readonly LessonMeta[],
  preview: PathwayPreviewV1,
  polish?: FoundationsPolishData | null,
  toolkit?: readonly LessonMeta[]
): readonly PathwayDefinition[] {
  return preview.pathways.some(({ id }) => id === FOUNDATIONS_PATHWAY.id)
    ? preview.pathways
    : [
        ...preview.pathways,
        createFoundationsPathway(lessons, preview, polish, toolkit),
      ];
}
