/**
 * Continuation grammar gates.
 *
 * Every check here is local and cheap: it reads evidence already in memory
 * (lesson and record completion events) and the decoded catalogue, and makes
 * no network requests. Launch catalogues carry no step gates and no records,
 * so for them every function reduces to the pre-existing concept-level rule.
 *
 * Rules implemented:
 * - A step is eligible only when EVERY facet in its `requiredPriorFacets` has
 *   been taught. A taught facet never stands in for its whole concept, and a
 *   facet the learner has not completed is never granted.
 * - Transfer exercises inherit their owning facet's step gates; record
 *   exercises inherit the record's gates and are served only through records.
 * - A record is placed after its resolved checkpoint anchor (a completed lesson
 *   or record), ordered by ordinal. Placement is sequencing, never a grammar
 *   prerequisite; the record's own gates still apply.
 * - Records grant no coverage: their completions are read here only to place
 *   later records, never to mark a facet or lesson taught.
 * - Direct entry (deep links) uses the same checks as the in-app paths, and a
 *   locked concept's lessons are refused, and so is its practice
 *   until one of its lessons is done.
 */

import type {
  GrammarCatalog,
  GrammarCatalogLesson,
  GrammarContinuationRecord,
  GrammarConceptProgressSummary,
} from "./grammarCatalog";
import type { GrammarExerciseInstance } from "./grammarExercises";
import { SV_LESSON } from "./guidedGateOwners";
import type { PacedMode } from "./grammarPools";

export interface GrammarGateContext {
  /** Facets taught by completed lessons (lesson completions only). */
  taughtFacets: ReadonlySet<string>;
  completedLessonIds: ReadonlySet<string>;
  completedRecordIds: ReadonlySet<string>;
  /** Concept ids whose concept-level prerequisites are met. */
  unlockedConceptIds: ReadonlySet<string>;
  /**
   * "power" in the unrestricted learning mode (learningMode.ts
   * grammarGatesFor) opens practice, checks and practice items. Absent keeps
   * every gate; gateContext never sets it. lessonAccess reads only its own
   * mode argument, so the home's next step stays as progress gives it.
   */
  mode?: PacedMode;
}

export function gateContext(input: {
  progress: readonly Pick<GrammarConceptProgressSummary, "conceptId" | "unlocked">[];
  lessonCompletions: readonly { lesson_id: string; covered_facets: readonly string[] }[];
  recordCompletions?: readonly { record_id: string }[];
}): GrammarGateContext {
  const taughtFacets = new Set<string>();
  const completedLessonIds = new Set<string>();
  for (const completion of input.lessonCompletions) {
    completedLessonIds.add(completion.lesson_id);
    for (const facet of completion.covered_facets) taughtFacets.add(facet);
  }
  return {
    taughtFacets,
    completedLessonIds,
    completedRecordIds: new Set((input.recordCompletions ?? []).map((event) => event.record_id)),
    unlockedConceptIds: new Set(input.progress.filter((entry) => entry.unlocked).map((entry) => entry.conceptId)),
  };
}

export function missingFacets(required: readonly string[] | undefined, ctx: GrammarGateContext): string[] {
  return (required ?? []).filter((facet) => !ctx.taughtFacets.has(facet));
}

export type GrammarAccess =
  | { allowed: true }
  | { allowed: false; reason: "unknown" }
  | { allowed: false; reason: "concept_locked"; conceptId: string }
  | { allowed: false; reason: "earlier_lessons"; lessonIds: string[] }
  | { allowed: false; reason: "facets_missing"; missingFacets: string[] };

/**
 * Whether a lesson may start. The concept must be unlocked, every earlier
 * lesson of the same concept must be completed (A3: lessons run in order,
 * deep links included; replaying a completed lesson stays open), and every
 * step's gates must be met: a lesson is completed as a whole, so one blocked
 * step blocks the lesson (its transfers inherit those step gates).
 */
export function lessonAccess(
  catalog: GrammarCatalog,
  ctx: GrammarGateContext,
  lesson: GrammarCatalogLesson | undefined,
  mode: PacedMode = "paced"
): GrammarAccess {
  if (!lesson) return { allowed: false, reason: "unknown" };
  // Power mode still checks the prerequisite lesson.
  if (mode === "power" && !(catalog.language === "sv" && lesson.lessonId === SV_LESSON)) return { allowed: true };
  if (!ctx.unlockedConceptIds.has(lesson.conceptId)) {
    return { allowed: false, reason: "concept_locked", conceptId: lesson.conceptId };
  }
  if (!ctx.completedLessonIds.has(lesson.lessonId)) {
    const earlier = catalog.lessons
      .filter(
        (candidate) =>
          candidate.conceptId === lesson.conceptId &&
          candidate.sequence < lesson.sequence &&
          !ctx.completedLessonIds.has(candidate.lessonId)
      )
      .sort((a, b) => a.sequence - b.sequence);
    if (earlier.length) {
      return { allowed: false, reason: "earlier_lessons", lessonIds: earlier.map((entry) => entry.lessonId) };
    }
  }
  const missing = [...new Set(lesson.steps.flatMap((step) => missingFacets(step.requiredPriorFacets, ctx)))];
  if (missing.length) return { allowed: false, reason: "facets_missing", missingFacets: missing };
  return { allowed: true };
}

/** Whether concept practice may open (direct entry included). */
export function practiceAccess(
  catalog: GrammarCatalog,
  ctx: GrammarGateContext,
  conceptId: string
): GrammarAccess {
  const concept = catalog.concepts.find((entry) => entry.conceptId === conceptId);
  if (!concept || concept.publicationForm === "reference_only") return { allowed: false, reason: "unknown" };
  if (ctx.mode === "power") return { allowed: true };
  // Completing one lesson opens practice for the material already taught.
  const lessons = catalog.lessons
    .filter((lesson) => lesson.conceptId === conceptId)
    .sort((a, b) => a.sequence - b.sequence);
  if (lessons.some((lesson) => ctx.completedLessonIds.has(lesson.lessonId))) return { allowed: true };
  if (!ctx.unlockedConceptIds.has(conceptId)) return { allowed: false, reason: "concept_locked", conceptId };
  if (lessons.length > 0) return { allowed: false, reason: "earlier_lessons", lessonIds: [lessons[0].lessonId] };
  return { allowed: true };
}

type Owner = { kind: "step" | "transfer"; gates: readonly string[] } | { kind: "record" };

const ownershipMemo = new WeakMap<GrammarCatalog, Map<string, Owner>>();

/** Which step, transfer or record owns each exercise, computed once per catalogue. */
function exerciseOwnership(catalog: GrammarCatalog): Map<string, Owner> {
  const cached = ownershipMemo.get(catalog);
  if (cached) return cached;
  const owners = new Map<string, Owner>();
  for (const lesson of catalog.lessons) {
    for (const step of lesson.steps) {
      for (const id of step.exerciseInstanceIds) owners.set(id, { kind: "step", gates: step.requiredPriorFacets ?? [] });
    }
    for (const id of lesson.transferExerciseInstanceIds) {
      // A transfer inherits the gates of the step(s) whose facet it tests.
      const instance = catalog.exerciseInstances[id];
      const tested = new Set(instance?.tested.map((entry) => entry.facetId) ?? []);
      const owning = lesson.steps.filter((step) => tested.has(step.facetId));
      const source = owning.length ? owning : lesson.steps;
      owners.set(id, {
        kind: "transfer",
        gates: [...new Set(source.flatMap((step) => step.requiredPriorFacets ?? []))],
      });
    }
  }
  for (const record of catalog.continuationRecords ?? []) {
    for (const id of record.exerciseInstanceIds) owners.set(id, { kind: "record" });
  }
  ownershipMemo.set(catalog, owners);
  return owners;
}

/**
 * Whether an exercise may be served in concept practice or review. It must
 * test only facets the learner's finished lessons taught. Record exercises are served only through their record (which
 * applies its gates); step and transfer exercises also need their inherited
 * gates met.
 */
export function exerciseEligibleForPractice(
  catalog: GrammarCatalog,
  ctx: GrammarGateContext,
  instance: GrammarExerciseInstance
): boolean {
  const owner = exerciseOwnership(catalog).get(instance.exerciseInstanceId);
  if (owner?.kind === "record") return false;
  if (ctx.mode === "power") return true;
  if (!instance.tested.every((entry) => ctx.taughtFacets.has(entry.facetId))) return false;
  return !owner || missingFacets(owner.gates, ctx).length === 0;
}

function anchorDone(ctx: GrammarGateContext, anchor: { kind: "lesson" | "record"; id: string }): boolean {
  return anchor.kind === "lesson" ? ctx.completedLessonIds.has(anchor.id) : ctx.completedRecordIds.has(anchor.id);
}

/** Whether a record may run now (direct entry included). */
export function recordAccess(
  catalog: GrammarCatalog,
  ctx: GrammarGateContext,
  record: GrammarContinuationRecord | undefined
): GrammarAccess | { allowed: false; reason: "not_reached" } {
  if (!record) return { allowed: false, reason: "unknown" };
  if (ctx.mode === "power") return { allowed: true };
  if (!anchorDone(ctx, record.resolvedCheckpoint.after)) return { allowed: false, reason: "not_reached" };
  const missing = missingFacets(record.requiredPriorFacets, ctx);
  if (missing.length) return { allowed: false, reason: "facets_missing", missingFacets: missing };
  return { allowed: true };
}

/**
 * Records ready to run and not yet completed, in placement order: by the
 * anchor's position (lesson sequence, or after its anchoring record), then
 * ordinal. A record whose `before` anchor is already done is still offered;
 * `before` orders placement, it does not expire a record.
 */
export function availableRecords(catalog: GrammarCatalog, ctx: GrammarGateContext): GrammarContinuationRecord[] {
  const lessonRank = new Map(
    [...catalog.lessons].sort((a, b) => a.sequence - b.sequence).map((lesson, index) => [lesson.lessonId, index])
  );
  const records = catalog.continuationRecords ?? [];
  const byId = new Map(records.map((record) => [record.recordId, record]));
  const rank = (record: GrammarContinuationRecord, depth = 0): number => {
    const anchor = record.resolvedCheckpoint.after;
    if (anchor.kind === "lesson") return lessonRank.get(anchor.id) ?? Number.MAX_SAFE_INTEGER;
    const parent = byId.get(anchor.id);
    return parent && depth < records.length ? rank(parent, depth + 1) : Number.MAX_SAFE_INTEGER;
  };
  return records
    .filter((record) => !ctx.completedRecordIds.has(record.recordId))
    .filter((record) => recordAccess(catalog, ctx, record).allowed)
    .map((record, index) => ({ record, index, rank: rank(record) }))
    .sort((a, b) => a.rank - b.rank || a.record.resolvedCheckpoint.ordinal - b.record.resolvedCheckpoint.ordinal || a.index - b.index)
    .map(({ record }) => record);
}

/**
 * Primary exercises for a record, in authored order. Paired alternates are
 * reserved for modality substitution and never add another exercise.
 */
export function recordExerciseInstances(
  catalog: GrammarCatalog,
  record: GrammarContinuationRecord
): GrammarExerciseInstance[] {
  return record.exerciseInstanceIds
    .map((id) => catalog.exerciseInstances[id])
    .filter((instance): instance is GrammarExerciseInstance => instance !== undefined)
    .filter((instance) => !instance.variants || instance.variants.typedId === instance.exerciseInstanceId);
}

/** Readable prerequisite names for a blocked activity (lesson titles by facet). */
export function describeMissingFacets(catalog: GrammarCatalog, facets: readonly string[]): string[] {
  const titles: string[] = [];
  for (const facet of facets) {
    const lesson = catalog.lessons.find((entry) => entry.steps.some((step) => step.facetId === facet));
    const title = lesson ? lesson.title : facet;
    if (!titles.includes(title)) titles.push(title);
  }
  return titles;
}

export interface GrammarCheckCard { recordId: string; title: string; task: string; sequence: string | null; accessibleName: string }
export function grammarCheckCards(
  catalog: Pick<GrammarCatalog, "concepts">,
  records: readonly Pick<GrammarContinuationRecord, "recordId" | "kind" | "recipes">[],
  shown: (title: string) => string = (t) => t,
): GrammarCheckCard[] {
  const titles = new Map(catalog.concepts.map(c => [c.conceptId, shown(c.title)]));
  const totals = new Map<string, number>();
  const cards = records.map(record => {
    const names = [...new Set(record.recipes.map(r => titles.get(r.conceptId)).filter((t): t is string => !!t))];
    const title = names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names.at(-1) : names[0] ?? "Grammar check";
    totals.set(title, (totals.get(title) ?? 0) + 1);
    const task = record.kind === "review_transfer" ? "Use it in a new sentence" : "Quick check";
    return { recordId: record.recordId, title, task };
  });
  const seen = new Map<string, number>();
  return cards.map(card => {
    const n = totals.get(card.title)!;
    const k = (seen.get(card.title) ?? 0) + 1;
    seen.set(card.title, k);
    const sequence = n > 1 ? `Check ${k} of ${n}` : null;
    return { ...card, sequence, accessibleName: `Start check: ${card.title}${sequence ? `, ${sequence}` : ""}` };
  });
}
