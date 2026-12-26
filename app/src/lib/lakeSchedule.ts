/**
 * Lake checkpoints: the schedule.
 *
 * The tree ships the lakes as their own file, `lakes.<ver>.json` (schema 2,
 * manifest key "lakes"), beside the unchanged schema-1 course-gating file. The
 * app takes the pathway walks from course-gating.
 *
 * Lake k is reached once the learner has completed `at` distinct lessons. The
 * ladder lakes open, in a fixed order, Grammar, Sentences, pathways 1–4, the
 * Reader and pathways 5–9. Later lakes are reward lakes, and a final lake
 * closes the course.
 *
 * The app fails closed on anything it doesn't understand: validateLakeSchedule
 * returns null, and nothing beyond Foundations opens.
 */
import { FOUNDATIONS_PATHWAY, type CourseGating, type GatingPathway } from "./courseGating";

import { authenticEvents } from "./alphaWire";
export const LAKE_FEATURES = ["feature:grammar", "feature:sentences", "feature:reader"] as const;
export type LakeFeature = (typeof LAKE_FEATURES)[number];
export type LakeUnlock = LakeFeature | `pathway:${string}`;
/** Informational only: the schedule's shape comes from `at` and `unlocks`. */
export type LakeKind = "ladder" | "reward" | "final";

export interface Lake {
  readonly index: number;
  /** Reached when the learner has completed this many distinct lessons. */
  readonly at: number;
  readonly kind: LakeKind;
  readonly unlocks: readonly LakeUnlock[];
}

export interface LakeCadence {
  readonly early: number;
  readonly late: number;
  readonly ladder_end: number;
}

export interface LakeSchedule {
  readonly schema_version: 2 | 3;
  readonly profile_sha256?: string;
  readonly schedule_sha256?: string;
  readonly profile?: string;
  readonly revision?: string;
  readonly content_version: string;
  readonly language: string;
  /** Opaque; part of every lake's identity (§5.2). */
  readonly schedule_id: string;
  readonly cadence: LakeCadence;
  readonly ladder: readonly LakeUnlock[];
  /** Lessons, bonus and supplemental lessons: where the final lake sits. */
  readonly total_lessons: number;
  readonly lakes: readonly Lake[];
  /** From course-gating: each pathway's lessons in P order. */
  readonly pathways: readonly GatingPathway[];
  readonly unassigned: readonly string[];
  /** Derived on this device from course-gating alone, for testing only. */
  readonly derived?: true;
}

const isPositiveInt = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/** A known unlock id, or null. Pathway unlocks must name a topic pathway. */
function parseUnlock(raw: unknown, topics: ReadonlySet<string>): LakeUnlock | null {
  if (typeof raw !== "string") return null;
  if ((LAKE_FEATURES as readonly string[]).includes(raw)) return raw as LakeFeature;
  if (raw.startsWith("pathway:") && topics.has(raw.slice("pathway:".length))) return raw as LakeUnlock;
  return null;
}

/**
 * Accept a lakes file only if every rule of §2 holds for the same content
 * version as its course-gating file; otherwise null, which means fail closed.
 * - Lake indexes and `at` are strictly increasing.
 * - The ladder names every feature and every course-gating topic pathway
 *   exactly once.
 * - The lakes open exactly the ladder, in its order.
 */
export function validateLakeSchedule(raw: unknown, gating: CourseGating): LakeSchedule | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const alpha = gating.schema_version === 2;
  if (value.schema_version !== (alpha ? 3 : 2) || value.content_version !== gating.content_version) return null;
  if (typeof value.language !== "string" || !value.language) return null;
  if (typeof value.schedule_id !== "string" || !/^[0-9a-f]{16}$/.test(value.schedule_id)) return null;
  const cadence = value.cadence as Record<string, unknown> | null | undefined;
  if (!cadence || typeof cadence !== "object") return null;
  if (!isPositiveInt(cadence.early) || !isPositiveInt(cadence.late) || !isPositiveInt(cadence.ladder_end)) return null;
  if (!isPositiveInt(value.total_lessons)) return null;
  const topics = new Set(gating.pathways.filter((p) => p.id !== FOUNDATIONS_PATHWAY).map((p) => p.id));

  if (!Array.isArray(value.ladder)) return null;
  const ladder: LakeUnlock[] = [];
  for (const id of value.ladder) {
    const unlock = parseUnlock(id, topics);
    if (!unlock || ladder.includes(unlock)) return null;
    ladder.push(unlock);
  }
  if (alpha && !authenticEvents(value, gating)) return null;
  if (!alpha && !LAKE_FEATURES.every((feature) => ladder.includes(feature))) return null;
  if (![...topics].every((id) => ladder.includes(`pathway:${id}`))) return null;

  if (!Array.isArray(value.lakes) || value.lakes.length === 0) return null;
  const lakes: Lake[] = [];
  const opened: LakeUnlock[] = [];
  for (const entry of value.lakes) {
    if (!entry || typeof entry !== "object") return null;
    const lake = entry as Record<string, unknown>;
    const previous = lakes[lakes.length - 1];
    if (!isPositiveInt(lake.index) || (previous && lake.index <= previous.index)) return null;
    if (!isPositiveInt(lake.at) || (previous && lake.at <= previous.at)) return null;
    if (!Array.isArray(lake.unlocks)) return null;
    const unlocks: LakeUnlock[] = [];
    for (const id of lake.unlocks) {
      const unlock = parseUnlock(id, topics);
      if (!unlock) return null;
      unlocks.push(unlock);
    }
    opened.push(...unlocks);
    const kind: LakeKind = lake.kind === "ladder" || lake.kind === "reward" || lake.kind === "final"
      ? lake.kind
      : unlocks.length > 0 ? "ladder" : "reward";
    lakes.push({ index: lake.index, at: lake.at, kind, unlocks });
  }
  if (opened.length !== ladder.length || opened.some((unlock, i) => unlock !== ladder[i])) return null;

  return {
    schema_version: alpha ? 3 : 2,
    ...(alpha ? { profile_sha256:gating.profile_sha256, schedule_sha256:gating.schedule_sha256, profile:value.profile as string, revision:value.revision as string } : {}),
    content_version: gating.content_version,
    language: value.language,
    schedule_id: value.schedule_id,
    cadence: { early: cadence.early, late: cadence.late, ladder_end: cadence.ladder_end },
    ladder,
    total_lessons: value.total_lessons,
    lakes,
    pathways: gating.pathways,
    unassigned: gating.unassigned,
  };
}

/** 16 hex digits from two 32-bit FNV-1a passes: an id for a derived schedule.
 *  It never equals a built file's id, and doesn't need to: ids are opaque. */
function scheduleIdOf(text: string): string {
  const fnv = (offset: number) => {
    let hash = offset;
    for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
    return hash.toString(16).padStart(8, "0");
  };
  return fnv(0x811c9dc5) + fnv(0x050c5d1f);
}

/**
 * The schedule the build would emit for this tree, derived from course-gating.
 * For testing only, on a device with the next-build override, when the tree
 * has no lakes file yet. It follows the build's rules:
 * - cadence 5 through the ladder, then 10;
 * - the fixed ladder, with pathways in release order;
 * - reward lakes every 10 lessons;
 * - a final lake always at the last lesson. A reward lake landing there is
 *   the final lake, and on a course shorter than the ladder, the final lake
 *   carries every unlock still pending.
 */
export function deriveLakeSchedule(gating: CourseGating, language: string, totalLessons: number): LakeSchedule {
  if (gating.schema_version === 2) throw Error("A signed schedule is required");
  const topics = gating.pathways
    .filter((p) => p.id !== FOUNDATIONS_PATHWAY)
    .sort((a, b) =>
      (a.release_index ?? Infinity) - (b.release_index ?? Infinity) ||
      (a.threshold_p ?? Infinity) - (b.threshold_p ?? Infinity) ||
      (a.walk_p[0] ?? Infinity) - (b.walk_p[0] ?? Infinity) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  const paths = topics.map((p) => `pathway:${p.id}` as const);
  const ladder: LakeUnlock[] = ["feature:grammar", "feature:sentences", ...paths.slice(0, 4), "feature:reader", ...paths.slice(4)];
  const cadence: LakeCadence = { early: 5, late: 10, ladder_end: ladder.length };
  const lakes: Lake[] = [];
  const pending: LakeUnlock[] = [];
  ladder.forEach((unlock, i) => {
    const at = cadence.early * (i + 1);
    if (at < totalLessons) lakes.push({ index: lakes.length + 1, at, kind: "ladder", unlocks: [unlock] });
    else pending.push(unlock);
  });
  let at = cadence.early * ladder.length;
  while (at + cadence.late < totalLessons) {
    at += cadence.late;
    lakes.push({ index: lakes.length + 1, at, kind: "reward", unlocks: [] });
  }
  lakes.push({ index: lakes.length + 1, at: totalLessons, kind: "final", unlocks: pending });
  return {
    schema_version: 2,
    content_version: gating.content_version,
    language,
    schedule_id: scheduleIdOf(JSON.stringify({ cadence, ladder })),
    cadence,
    ladder,
    total_lessons: totalLessons,
    lakes,
    pathways: gating.pathways,
    unassigned: gating.unassigned,
    derived: true,
  };
}
