import { overlayKnownMissing, rememberOverlayMissing } from "./overlayMissing";
import {
  cardHash,
  type ContentIndex,
  type LanguageCode,
  type Lesson,
  type LessonMember,
  type LessonMeta,
  type MemberTriple,
} from "./content";
import { applyDisplayOverridesToMembers, displayOverridesReady } from "./displayOverrides";
import { accountOwnedStorageKey } from "./localNamespace";
import { buildNidLocationMap, hydrateNids } from "./customLesson";
import { isPathLessonComplete, type PathLessonProgress } from "./pathRecommendation";
import { filterReportedLite } from "./scheduler";
import type { SchedulerCardSnapshot } from "./scheduler";
import type { ProgressLabelCounts } from "./progressPresentation";
import type { PathwayDefinition } from "./pathwayPreview";

export const BEGINNER_PATH_STORAGE_KEY = "beginner-path-state";

export type BeginnerPathState = "active" | "completed" | "skipped";

export interface BeginnerLessonDefinition {
  readonly id: string;
  readonly title: string;
  readonly nids: readonly string[];
  /** Exact realization pins for the owner-curated Toolkit. */
  readonly items?: readonly CuratedBeginnerItem[];
}

export interface CuratedBeginnerItem {
  /** Canonical scheduler/card pointer shared by every placement. */
  readonly nid: string;
  /** Semantic context of this particular Toolkit placement. */
  readonly notion_id?: string;
  /** Concrete word identity represented by the canonical card pointer. */
  readonly realization_id?: number;
  readonly target: string;
  readonly en: string;
  readonly syns?: readonly string[];
}

export interface BeginnerPathData {
  readonly schema_version: string;
  readonly language: string;
  readonly content_version: string;
  readonly lessons: readonly BeginnerLessonDefinition[];
}

export interface BeginnerLessonStats {
  readonly activeCount: number;
  readonly knownCount: number;
  readonly dueCount: number;
  /** Four-way label counts over the lesson's active words; knownCount above stays the gating count. */
  readonly labelCounts: ProgressLabelCounts;
}

export interface BeginnerGate {
  readonly status: BeginnerPathState;
  readonly view: "gate" | "normal" | "revisit";
}

export type BeginnerGateEvent =
  | { readonly type: "complete" }
  | { readonly type: "skip" }
  | { readonly type: "revisit" }
  | { readonly type: "leave" };

interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type BeginnerFetcher = (
  input: string,
  init?: RequestInit
) => Promise<Pick<Response, "ok" | "json">>;

interface NidProgressSummary {
  readonly byNid: ReadonlyMap<string, string>;
  readonly dueNids: ReadonlySet<string>;
  readonly schedulerByNid: ReadonlyMap<string, Pick<SchedulerCardSnapshot, "label">>;
}

interface BeginnerStatsDependencies {
  filterReportedLite: (
    triples: MemberTriple[],
    language: LanguageCode
  ) => Promise<MemberTriple[]>;
}

const beginnerStatsDependencies: BeginnerStatsDependencies = {
  filterReportedLite,
};

export const BEGINNER_LESSON_IDS = Array.from(
  { length: 5 },
  (_, index) => `beginner_${index + 1}`
);

export const BEGINNER_PATHWAY: PathwayDefinition = {
  id: "beginner",
  label: "Survivor toolkit",
  official: "Survivor toolkit",
  themes: ["__beginner__"],
  lesson_order: BEGINNER_LESSON_IDS,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBeginnerPath(
  value: unknown,
  language: LanguageCode,
  contentVersion: string
): BeginnerPathData | null {
  if (
    !isRecord(value) ||
    (value.schema_version !== "beginner.v1" &&
      value.schema_version !== "beginner.v1.draft") ||
    value.language !== language ||
    value.content_version !== contentVersion ||
    !Array.isArray(value.lessons) ||
    value.lessons.length !== BEGINNER_LESSON_IDS.length
  ) {
    return null;
  }

  const valid = value.lessons.every((lesson, index) => {
    if (
      !isRecord(lesson) ||
      lesson.id !== BEGINNER_LESSON_IDS[index] ||
      typeof lesson.title !== "string" ||
      lesson.title.trim().length === 0 ||
      !Array.isArray(lesson.nids) ||
      lesson.nids.length === 0 ||
      !lesson.nids.every(
        (nid) => typeof nid === "string" && nid.length > 0
      )
    ) {
      return false;
    }
    const lessonNids = lesson.nids;
    if (new Set(lessonNids).size !== lessonNids.length) return false;
    if (lesson.items === undefined) return true;
    if (!Array.isArray(lesson.items) || lesson.items.length !== lessonNids.length) {
      return false;
    }
    return lesson.items.every((item, itemIndex) =>
      isRecord(item) &&
      item.nid === lessonNids[itemIndex] &&
      typeof item.target === "string" && item.target.trim().length > 0 &&
      typeof item.en === "string" && item.en.trim().length > 0 &&
      (item.syns === undefined ||
        (Array.isArray(item.syns) &&
          item.syns.every(
            (syn) => typeof syn === "string" && syn.trim().length > 0
          )))
    );
  });

  return valid ? (value as unknown as BeginnerPathData) : null;
}

/** Missing, malformed, or stale beginner data disables the feature. */
export async function loadBeginnerPath(
  language: LanguageCode,
  contentVersion: string,
  fetcher: BeginnerFetcher = fetch
): Promise<BeginnerPathData | null> {
  try {
    // Only the real network path is remembered; injected fetchers (tests) are not.
    const remember = fetcher === fetch;
    if (remember && overlayKnownMissing("beginner.v1.json", language, contentVersion)) return null;
    const response = await fetcher(
      `/content/${language}/beginner.v1.json`,
      { cache: "no-store" }
    );
    if (!response.ok) {
      if (remember && (response as Response).status === 404) rememberOverlayMissing("beginner.v1.json", language, contentVersion);
      return null;
    }
    return parseBeginnerPath(await response.json(), language, contentVersion);
  } catch {
    return null;
  }
}

export function isBeginnerLessonId(id: string): boolean {
  return /^beginner_[1-5]$/.test(id);
}

/** Build virtual trail nodes from the canonical nid triples, preserving order. */
export function createBeginnerTrailLessons(
  data: BeginnerPathData,
  index: ContentIndex
): LessonMeta[] {
  if (
    data.language !== index.language ||
    data.content_version !== index.version
  ) {
    return [];
  }
  const locations = buildNidLocationMap(index);
  const lessons = data.lessons.map((definition, position): LessonMeta | null => {
    const pins = new Map(definition.items?.map((item) => [item.nid, item]));
    const triples = definition.nids.flatMap((nid): MemberTriple[] => {
      const location = locations.get(nid);
      if (!location) return [];
      const pin = pins.get(nid);
      return pin
        ? [[nid, pin.target, cardHash(pin.en, pin.target, [...(pin.syns ?? [])])]]
        : [location.triple];
    });
    if (triples.length !== definition.nids.length) return null;
    return {
      id: definition.id,
      title: definition.title,
      theme: "__beginner__",
      r: 0,
      c: 0,
      order: position,
      seq: position + 1,
      unit: 1,
      subunit: "beginner",
      m: triples,
    };
  });
  return lessons.every((lesson) => lesson !== null)
    ? (lessons as LessonMeta[])
    : [];
}

/** Apply exact Toolkit word/cue pins after canonical course hydration. */
export function applyCuratedBeginnerItems(
  definition: BeginnerLessonDefinition,
  members: readonly LessonMember[]
): LessonMember[] {
  if (!definition.items) return [...members];
  const pins = new Map(definition.items.map((item) => [item.nid, item]));
  return members.map((member) => {
    const pin = pins.get(member.nid);
    if (!pin) return member;
    return {
      ...member,
      en: pin.en,
      target: pin.target,
      syns: [...(pin.syns ?? [])],
      def: undefined,
      teaching_cue_en: undefined,
      extras: {
        ...member.extras,
        beginner_curated: true,
        generated_target: member.target,
      },
    };
  });
}

function labelCountsFor(nids: readonly string[], summary: NidProgressSummary): ProgressLabelCounts {
  return nids.reduce<ProgressLabelCounts>((counts, nid) => {
    counts[summary.schedulerByNid.get(nid)?.label ?? "new"]++;
    return counts;
  }, { known: 0, learning: 0, new: 0, alreadyKnew: 0 });
}

export function beginnerLessonStats(
  data: BeginnerPathData,
  summary: NidProgressSummary
): Record<string, BeginnerLessonStats> {
  return Object.fromEntries(
    data.lessons.map((lesson) => {
      const activeNids = lesson.nids.filter((nid) => summary.byNid.has(nid));
      return [
        lesson.id,
        {
          activeCount: activeNids.length,
          knownCount: activeNids.filter(
            (nid) => summary.byNid.get(nid) !== "new"
          ).length,
          dueCount: activeNids.filter((nid) => summary.dueNids.has(nid)).length,
          labelCounts: labelCountsFor(activeNids, summary),
        },
      ];
    })
  );
}

/**
 * Derive Toolkit stats from the curated virtual-card fingerprints the learner
 * actually sees. The generated source card can have a different fingerprint.
 */
export async function loadBeginnerLessonStats(
  lessons: readonly Pick<LessonMeta, "id" | "m">[],
  summary: NidProgressSummary,
  language: LanguageCode,
  dependencies: BeginnerStatsDependencies = beginnerStatsDependencies
): Promise<Record<string, BeginnerLessonStats>> {
  const active = await dependencies.filterReportedLite(
    lessons.flatMap((lesson) => lesson.m),
    language
  );
  const activeKeys = new Set(
    active.map(([nid, , hash]) => `${nid}\u0000${hash}`)
  );
  return Object.fromEntries(
    lessons.map((lesson) => {
      const activeNids = lesson.m
        .filter(([nid, , hash]) => activeKeys.has(`${nid}\u0000${hash}`))
        .map(([nid]) => nid);
      return [
        lesson.id,
        {
          activeCount: activeNids.length,
          knownCount: activeNids.filter((nid) => {
            const state = summary.byNid.get(nid);
            return state !== undefined && state !== "new";
          }).length,
          dueCount: activeNids.filter((nid) => summary.dueNids.has(nid)).length,
          labelCounts: labelCountsFor(activeNids, summary),
        },
      ];
    })
  );
}

export function isBeginnerPathComplete(
  lessons: readonly Pick<LessonMeta, "id">[],
  stats: Readonly<Record<string, PathLessonProgress | undefined>>
): boolean {
  return (
    lessons.length === BEGINNER_LESSON_IDS.length &&
    lessons.every((lesson) => isPathLessonComplete(stats[lesson.id]))
  );
}

export function createBeginnerGate(status: BeginnerPathState): BeginnerGate {
  return { status, view: status === "active" ? "gate" : "normal" };
}

export function reduceBeginnerGate(
  gate: BeginnerGate,
  event: BeginnerGateEvent
): BeginnerGate {
  if (event.type === "complete" && gate.status === "active") {
    return { status: "completed", view: "normal" };
  }
  if (event.type === "skip" && gate.status === "active") {
    return { status: "skipped", view: "normal" };
  }
  if (event.type === "revisit" && gate.status !== "active") {
    return { status: gate.status, view: "revisit" };
  }
  if (event.type === "leave" && gate.status !== "active") {
    return { status: gate.status, view: "normal" };
  }
  return gate;
}

function parseStoredStates(
  raw: string | null
): Partial<Record<LanguageCode, BeginnerPathState>> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (!isRecord(value)) return {};
    const states: Partial<Record<LanguageCode, BeginnerPathState>> = {};
    for (const language of ["fi", "sv", "ru", "de"] as const) {
      const state = value[language];
      if (state === "active" || state === "completed" || state === "skipped") {
        states[language] = state;
      }
    }
    return states;
  } catch {
    return {};
  }
}

export function readBeginnerPathState(
  storage: Pick<PreferenceStorage, "getItem">,
  language: LanguageCode
): BeginnerPathState {
  return (
    parseStoredStates(
      storage.getItem(accountOwnedStorageKey(BEGINNER_PATH_STORAGE_KEY))
    )[language] ??
    "active"
  );
}

export function writeBeginnerPathState(
  storage: PreferenceStorage,
  language: LanguageCode,
  state: BeginnerPathState
): void {
  const key = accountOwnedStorageKey(BEGINNER_PATH_STORAGE_KEY);
  const states = parseStoredStates(storage.getItem(key));
  states[language] = state;
  storage.setItem(key, JSON.stringify(states));
}

/** Resolve a virtual beginner id through the existing canonical chunk hydrator. */
export async function resolveBeginnerSessionLesson(
  index: ContentIndex,
  id: string,
  data?: BeginnerPathData | null
): Promise<Lesson | undefined> {
  if (!isBeginnerLessonId(id)) return undefined;
  const beginner = data ?? (await loadBeginnerPath(
    index.language as LanguageCode,
    index.version
  ));
  if (!beginner) return undefined;
  const position = beginner.lessons.findIndex((lesson) => lesson.id === id);
  const definition = beginner.lessons[position];
  if (!definition || position < 0) return undefined;
  const generatedMembers = await hydrateNids(index, definition.nids);
  const members = applyCuratedBeginnerItems(definition, generatedMembers);
  // The curated copy clears `def`; a live display override still wins.
  await displayOverridesReady(index.language);
  applyDisplayOverridesToMembers(index.language, members);
  if (members.length !== definition.nids.length) return undefined;
  return {
    id: definition.id,
    title: definition.title,
    theme: "__beginner__",
    r: 0,
    c: 0,
    order: position,
    seq: position + 1,
    unit: 1,
    members,
  };
}
