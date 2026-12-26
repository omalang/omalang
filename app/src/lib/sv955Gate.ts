import { binding, check, earlierOf, packSha256, releaseOnly, type SvBinding, type SvJoin, type SvTuple } from "./alphaBinding";
import { checkpointKey, type CheckpointEnvelope } from "./checkpointIdentity";
import {
  discardEventLogSnapshot, loadAllRaw, svProofTransaction, type AnyEvent, type GrammarAttemptEvent, type GrammarLessonCompletedV2Event,
  type GrammarPointLearnedEvent, type GrammarPointMetEvent,
} from "./events";
import { currentSvCatalog, loadGrammarCatalog, type GrammarCatalog } from "./grammarCatalog";
import { gateContext, lessonAccess } from "./grammarGates";
import type { GuidedLesson, GuidedPack } from "./guidedPack";
import type { GuidedCheckpointStateV1 } from "./guidedRuntime";
import { hex } from "./alphaWire";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import { progressSince, resetEpochFor } from "./progressBoundary";
import type { EarlierCourse, PriorGuided } from "./simpleTreeInventory";
import { SV_CONCEPT, SV_LESSON, SV_OWNER, SV_TARGET } from "./guidedGateOwners";

export { SV_OWNER, SV_TARGET };
export type SvBlock = "G0006" | "G0007" | "unavailable";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const host = (tuple: SvTuple) => tuple.hostId + ":sv";

function matches(lesson: GuidedLesson, tuple: SvTuple, projected = false) {
  const node = lesson.nodes?.[projected ? 0 : tuple.nodeIndex];
  return !lesson.cardsOnly && lesson.ordinal === tuple.ordinal && lesson.sequenceSha256 === tuple.sequenceHash &&
    [tuple.hostId, host(tuple)].includes(lesson.foundationsLessonId) &&
    node?.type === "pattern" && node.pointId === tuple.point &&
    lesson.items?.filter(i => i.kind === "pattern" && i.itemId === tuple.point).length === 1;
}

function verifiedSwedishPack(pack: GuidedPack) {
  const { row, sv } = binding("sv");
  if (pack.language === "sv" && pack.schema === "guided-pack.v1" && !pack.patternGates &&
      pack.courseVersion === row.course_version && packSha256(pack) === row.sha256) return sv;
}

export function sv955Absent(pack: GuidedPack): boolean {
  try {
    const sv = verifiedSwedishPack(pack);
    return !!sv && releaseOnly(sv) && lacksTarget(pack);
  } catch { return false; }
}
const lacksTarget = (pack: GuidedPack) => pack.lessons.every(lesson =>
  lesson.nodes?.every(node => !("pointId" in node) || node.pointId !== SV_TARGET) &&
  lesson.items?.every(item => item.itemId !== SV_TARGET));

/** Whether a pack has the form its binding names: without the target, or with both grammar cards in the bound places. */
export function matchesForm(pack: GuidedPack, sv: SvBinding): boolean {
  return sv.owner ? !!findOwners(pack, sv) : lacksTarget(pack);
}

export function resolveOwners(pack: GuidedPack) {
  try {
    const sv = verifiedSwedishPack(pack);
    return sv ? findOwners(pack, sv) : null;
  } catch { return null; }
}

function findOwners(pack: GuidedPack, sv: SvBinding) {
  if (!sv.owner ||
      sv.lessonId !== SV_LESSON || sv.conceptId !== SV_CONCEPT || !sv.releaseId || !sv.p003Revision) return null;
  const find = (tuple: SvTuple, point: string) => {
    if (tuple.point !== point ||
        !tuple.hostId || tuple.hostId.includes(":") || !/^[a-f0-9]{64}$/.test(tuple.sequenceHash)) return;
    const owners = pack.lessons.filter(l => l.ordinal === tuple.ordinal || l.items?.some(i => i.itemId === point));
    if (owners.length === 1 && matches(owners[0], tuple)) return owners[0];
  };
  const owner = find(sv.owner, SV_OWNER);
  const target = find(sv.target, SV_TARGET);
  const ordered = sv.owner.ordinal < sv.target.ordinal ||
    (sv.owner.ordinal === sv.target.ordinal && sv.owner.nodeIndex < sv.target.nodeIndex);
  return owner && target && ordered ? { sv, owner, target } : null;
}

export function boundLesson(pack: GuidedPack, lesson: GuidedLesson, which: "owner" | "target") {
  const owners = resolveOwners(pack);
  if (!owners || lesson.patternReview && which === "owner") return false;
  const tuple = owners.sv[which];
  const projected = lesson.patternOnly !== undefined;
  if (projected && (lesson.patternOnly !== tuple.point || lesson.nodes?.length !== 1)) return false;
  return !!matches(lesson, tuple, projected) && lesson.items?.find(i => i.itemId === tuple.point) ===
    owners[which].items?.find(i => i.itemId === tuple.point);
}

export function sv955Block(pack: GuidedPack, ordinary: boolean, assessed: boolean): SvBlock | null {
  if (!resolveOwners(pack)) return "unavailable";
  if (!ordinary) return "G0006";
  return assessed ? null : "G0007";
}

export function sv955Prerequisite(pack: GuidedPack, block: SvBlock) {
  const owners = resolveOwners(pack);
  if (!owners || block === "unavailable") return null;
  if (block === "G0006") return { href: "/grammar/lessons/" + encodeURIComponent(owners.sv.lessonId), label: "Open the prerequisite lesson" };
  return {
    href: "/session/" + encodeURIComponent(host(owners.sv.owner)) + `?pattern=${SV_OWNER}&guided-prerequisite=1`,
    label: `Open the Lesson ${owners.owner.ordinal} Pattern`,
  };
}

/**
 * The prerequisite lesson, done in the current grammar release or in an earlier one with the same content (`p003Revision`).
 * The lessons before it may come from any earlier release: their steps and sentences aren't asked for here.
 */
export function checkedP003(catalog: GrammarCatalog, all: readonly AnyEvent[], sv: SvJoin, earlier: readonly EarlierCourse[] = []) {
  if (catalog.language !== "sv" || catalog.release !== sv.releaseId) return false;
  const lesson = catalog.lessons.find(l => l.lessonId === sv.lessonId);
  if (!lesson || lesson.conceptId !== sv.conceptId || lesson.steps.length !== 2 ||
      new Set(lesson.steps.flatMap(s => s.requiredPriorFacets ?? [])).size !== 6 ||
      !sv.transferIds.length || !same(lesson.transferExerciseInstanceIds, sv.transferIds)) return false;
  const events = progressSince(all, resetEpochFor(all, "sv")).filter(e => "lang" in e && e.lang === "sv");
  const released = new Set([catalog.release, ...earlier.flatMap(row => row.sv ? [row.sv.releaseId] : [])]);
  const unchanged = new Set([catalog.release,
    ...earlier.flatMap(row => row.sv && row.sv.p003Revision !== null && row.sv.p003Revision === sv.p003Revision ? [row.sv.releaseId] : [])]);
  const completions = events.filter((e): e is GrammarLessonCompletedV2Event =>
    e.type === "grammar_lesson_completed_v2" && released.has(e.lesson_revision) && !e.tested_out);
  const facets = lesson.steps.map(s => s.facetId);
  return completions.some(done => {
    if (!unchanged.has(done.lesson_revision) || done.lesson_id !== lesson.lessonId || done.primary_concept_id !== lesson.conceptId ||
        !done.session_id || !same([...done.covered_facets].sort(), [...facets].sort())) return false;
    const session = events.filter(e => "session_id" in e && e.session_id === done.session_id && e.ts <= done.ts);
    const before = completions.filter(e => e.lesson_id !== done.lesson_id && session.every(s => e.ts <= s.ts) &&
      catalog.lessons.some(l => l.lessonId === e.lesson_id && l.conceptId === e.primary_concept_id &&
        e.covered_facets.every(f => l.steps.some(s => s.facetId === f))));
    const context = gateContext({
      progress: catalog.concepts.map(c => ({ conceptId: c.conceptId,
        unlocked: c.prerequisiteIds.every(id => before.some(e => e.primary_concept_id === id)) })),
      lessonCompletions: before,
    });
    if (!lessonAccess(catalog, context, lesson).allowed) return false;
    function correct(id: string) {
      const expected = catalog.exerciseInstances[id];
      if (!expected) return false;
      return session.some(event => {
        if (event.type !== "grammar_attempt" || event.outcome !== "correct" || event.assisted !== false ||
            (event.exercise_instance_id !== id && event.exercise_instance_id !== expected.variants?.nonTypedId)) return false;
        const actual = catalog.exerciseInstances[event.exercise_instance_id];
        return actual && actual.sentenceId === event.sentence_id && actual.sentenceRevisionId === event.sentence_revision_id &&
          actual.tested.every(t => event.concept_ids.includes(t.conceptId) && event.facet_ids.includes(t.facetId));
      });
    }
    return !session.some(e => e.type === "grammar_attempt" && e.outcome === "revealed") &&
      lesson.steps.every((step, index) => step.exerciseInstanceIds.length && step.exerciseInstanceIds.every(correct) &&
        session.some(e => e.type === "grammar_step_completed" && e.lesson_revision === done.lesson_revision &&
          e.lesson_id === lesson.lessonId && e.concept_id === lesson.conceptId && e.step_index === index &&
          e.step_id === step.stepId && same(e.facet_ids, [step.facetId]) &&
          same(e.example_sentence_ids, step.exerciseInstanceIds.map(id => catalog.exerciseInstances[id]?.sentenceId)))) &&
      sv.transferIds.every(correct);
  });
}

type Owner = Pick<CheckpointEnvelope, "product" | "accountId">;
export type Assessment = Owner & {
  sessionId: string; revision: number; slot: string; fingerprint: string; resetEpoch: string;
  generation: string; release: string; attempt: number; correct: true;
};

/** A course version in which the prerequisite could be checked: its proof is stored under these names. */
export interface CheckRelease {
  version: string; packSha256: string; releaseId: string; owner: SvTuple;
  /** The installed course, not an earlier version. */
  current: boolean;
}
export function currentRelease(): CheckRelease | null {
  try {
    const { row, sv } = binding("sv");
    return sv?.owner ? { version: row.course_version, packSha256: row.sha256, releaseId: sv.releaseId, owner: sv.owner, current: true } : null;
  } catch { return null; }
}
/** The version an archive holds. */
export function archivedRelease({ index, packSha256, sv }: PriorGuided): CheckRelease | null {
  return sv?.owner ? { version: index.version, packSha256, releaseId: sv.releaseId, owner: sv.owner, current: false } : null;
}
export function releasesFor(newest: CheckRelease | null, earlier: readonly EarlierCourse[]): CheckRelease[] {
  return [...newest ? [newest] : [], ...earlier.flatMap(({ version, sv }) => sv?.owner
    ? [{ version, packSha256: sv.packSha256, releaseId: sv.releaseId, owner: sv.owner, current: false }] : [])];
}
/** Every version whose prerequisite check counts for this pack. */
export function checksFor(pack: GuidedPack): CheckRelease[] {
  return pack.language === "sv" ? releasesFor(currentRelease(), earlierOf(pack)) : [];
}

function key(owner: Owner, epoch: string, release: CheckRelease | null) {
  check(release);
  const { version, packSha256, owner: tuple } = release;
  return [owner.product, owner.accountId, epoch, "sv", version, packSha256,
    tuple.hostId, tuple.nodeIndex, tuple.sequenceHash, SV_OWNER];
}
export function proofKey(proof: Assessment, release = currentRelease()) {
  return JSON.stringify([...key(proof, proof.resetEpoch, release), proof.sessionId, proof.revision]);
}
function active(owner: Owner) {
  return owner.product === PRODUCT.id && owner.accountId === getActiveAccountId();
}

/** The same course and pack. The build, its admission and the card faces (binding(), alphaBinding.ts) may differ. */
function sameCourse(generation: unknown, release: CheckRelease) {
  if (typeof generation !== "string") return false;
  const parts = generation.split(":");
  const [language, version, inventory, selection, packHash, faces] = parts.slice(-6);
  return parts.length >= 11 && parts[0] === "omalang-guided" && hex(faces) && packHash === release.packSha256 &&
    hex(selection) && hex(inventory) && version === release.version && language === "sv";
}

export function assessment(pack: GuidedPack, lesson: GuidedLesson, checkpoint: CheckpointEnvelope,
  resetEpoch: string, attempt: number): Assessment | undefined {
  if (!boundLesson(pack, lesson, "owner") || !active(checkpoint) || checkpoint.language !== "sv" ||
      checkpoint.contentVersion !== pack.courseVersion || checkpoint.lessonId !== lesson.foundationsLessonId) return;
  const b = binding("sv");
  return { product: checkpoint.product, accountId: checkpoint.accountId, sessionId: checkpoint.id,
    slot: checkpointKey(checkpoint), fingerprint: checkpoint.planFingerprint, revision: checkpoint.revision + 1,
    generation: b.generation, release: b.sv!.releaseId, resetEpoch, attempt, correct: true };
}

export function validAssessment(value: unknown, release = currentRelease()): value is Assessment {
  try {
    const a = value as Assessment;
    return !!release && !!a && active(a) && a.correct === true && [1, 2].includes(a.attempt) &&
      typeof a.sessionId === "string" && !!a.sessionId && typeof a.resetEpoch === "string" &&
      typeof a.fingerprint === "string" && typeof a.slot === "string" && sameCourse(a.generation, release) &&
      a.release === release.releaseId && Number.isSafeInteger(a.revision) && a.revision > 0;
  } catch { return false; }
}

export function assessedCheckpoint(a: Assessment, cp: CheckpointEnvelope, release = currentRelease()) {
  if (!release || !validAssessment(a, release) || !cp || cp.id !== a.sessionId || checkpointKey(cp) !== a.slot ||
      cp.accountId !== a.accountId || cp.product !== a.product || cp.language !== "sv" ||
      cp.planFingerprint !== a.fingerprint || cp.revision < a.revision || cp.status === "discarded" ||
      cp.contentVersion !== release.version ||
      !["guided", `guided-pattern:${SV_OWNER}`].includes(cp.mode)) return false;
  if (![release.owner.hostId, host(release.owner)].includes(cp.lessonId)) return false;
  const state = cp.state as GuidedCheckpointStateV1;
  const session = state?.session;
  if (state?.stateSchema !== 1 || state.kind !== "guided" || state.resetBaseline !== a.resetEpoch || state.lessonId !== cp.lessonId || !session?.learnedPoints.includes(SV_OWNER)) return false;
  const items = session.played.filter(i => "pointId" in i && i.pointId === SV_OWNER);
  return items.length === 2 + a.attempt && items.every((item, index) => index < 2
    ? item.kind === "fragment" && item.index === index && item.key === `fragment:${SV_OWNER}:${index}`
    : item.kind === "production" && item.cardId === undefined && item.attempt === index - 1 &&
      item.key === `production:${SV_OWNER}:${item.attempt}`) &&
    !session.queue.some(i => "pointId" in i && i.pointId === SV_OWNER);
}

type Proof = { assessment: Assessment; learnedId: string };
type ProofTransaction = Awaited<ReturnType<typeof svProofTransaction>>;
const resetsIn = async (tx: ProofTransaction, language = "sv") =>
  resetEpochFor(await tx.objectStore("events").index("by-type").getAll("progress_reset"), language);
/** The boundary of the last reset in the store, also when another tab made it. */
export async function storedEpoch(language: string) {
  const tx = await svProofTransaction({ product: PRODUCT.id, accountId: getActiveAccountId() }, false);
  const epoch = await resetsIn(tx, language);
  await tx.done;
  return epoch;
}

/** The assessment belongs to this version, account and epoch, and its learned event is in the log. */
async function checkEvidence(tx: ProofTransaction, owner: Owner, epoch: string, { assessment: a, learnedId }: Proof, release: CheckRelease) {
  check(validAssessment(a, release) && a.resetEpoch === epoch && active(owner));
  const event = await tx.objectStore("events").get(learnedId);
  check(event?.type === "grammar_point_learned" && event.lang === "sv" && event.point_id === SV_OWNER &&
    event.via === "guided" && event.ts >= epoch);
  return await tx.objectStore("sessionCheckpoints").get(a.slot);
}

/** The progress was reset after this record was accepted: nothing was written. */
export class ProgressResetError extends Error {
  constructor() {
    super("Progress was reset before this record was written");
    this.name = "ProgressResetError";
  }
}

export type GuidedEvent = GrammarAttemptEvent | GrammarPointMetEvent | GrammarPointLearnedEvent;
function sameRecord(stored: AnyEvent, event: GuidedEvent, epoch: string) {
  if (stored.type !== event.type || stored.lang !== event.lang) return false;
  // An attempt is one for its session. A point is one for each reset.
  return stored.type === "grammar_attempt"
    ? event.type === "grammar_attempt" && stored.session_id === event.session_id && stored.presentation_id === event.presentation_id
    : "point_id" in stored && "point_id" in event && stored.point_id === event.point_id && stored.ts >= epoch;
}

/**
 * Store a record once, in one transaction with `more`: all of it, or nothing. That transaction reads the resets too. When
 * there is one after `planned`, it stops with ProgressResetError. IndexedDB runs writing transactions on a store one at a
 * time, across tabs, so no reset can come between that check and the record.
 */
async function writeOnce(owner: Owner, event: GuidedEvent, planned: string | undefined,
  more?: (tx: ProofTransaction, epoch: string, id: string) => Promise<void>) {
  const tx = await svProofTransaction(owner, true);
  const done = tx.done;
  void done.catch(() => {});
  try {
    const epoch = await resetsIn(tx, event.lang);
    if (planned !== undefined && epoch > planned) throw new ProgressResetError();
    const store = tx.objectStore("events");
    const stored = (await store.index("by-type").getAll(event.type)).find(old => sameRecord(old, event, epoch));
    if (!stored) await store.add!(event);
    await more?.(tx, epoch, (stored ?? event).id);
    check(active(owner));
    await done;
    if (!stored) discardEventLogSnapshot();
    check(active(owner));
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already ended */ }
    throw error;
  }
}
export const saveRecord = (owner: Owner, event: GuidedEvent, planned?: string) => writeOnce(owner, event, planned);

/** A passed check: its learned event and its proof, both or neither. */
export async function saveProof(owner: Owner, a: Assessment, learned: GrammarPointLearnedEvent, release = currentRelease()) {
  check(release);
  await writeOnce(owner, learned, a.resetEpoch, async (tx, epoch, learnedId) => {
    const proof = { assessment: a, learnedId };
    const row = await checkEvidence(tx, owner, epoch, proof, release);
    check(row && assessedCheckpoint(a, row.checkpoint, release) && active(owner));
    const state = row.checkpoint.state as GuidedCheckpointStateV1;
    check(state.outbox.some(entry => entry.kind === "grammar_point_learned" && entry.pointId === SV_OWNER &&
      entry.key === proofKey(a, release) && same(entry.assessment, a)));
    await tx.objectStore("svCheckedProofs").put!(proof, key(owner, epoch, release));
  });
}

/** Whether one of these versions has a proof that holds. A version without one, or with a bad one, doesn't stop the next. */
export async function readProof(releases: readonly CheckRelease[] = releasesFor(currentRelease(), [])) {
  if (!releases.length) return false;
  const owner = { product: PRODUCT.id, accountId: getActiveAccountId() };
  try {
    const tx = await svProofTransaction(owner, false);
    const done = tx.done;
    void done.catch(() => {});
    const epoch = await resetsIn(tx);
    async function holds(release: CheckRelease) {
      const proof = await tx.objectStore("svCheckedProofs").get(key(owner, epoch, release)) as Proof | undefined;
      if (!proof) return false;
      try {
        const row = await checkEvidence(tx, owner, epoch, proof, release);
        // The slot belongs to the latest sitting. A committed proof can outlive it.
        // Opening the lesson after an update discards the old session, so only the current version's is looked at.
        if (release.current && row?.checkpoint.id === proof.assessment.sessionId) check(assessedCheckpoint(proof.assessment, row.checkpoint, release));
        return true;
      } catch { return false; }
    }
    let found = false;
    for (const release of releases) if (await holds(release)) { found = true; break; }
    await done;
    return found && active(owner);
  } catch { return false; }
}

export interface SvAccess {
  block: SvBlock | null;
  current(): boolean;
}
export async function svAccess(pack: GuidedPack, catalog?: GrammarCatalog | null, events?: readonly AnyEvent[]): Promise<SvAccess> {
  const closed = { block: "unavailable" as const, current: () => false };
  const account = getActiveAccountId();
  try {
    const owners = resolveOwners(pack);
    if (!owners) return closed;
    const currentCatalog = catalog === undefined ? await loadGrammarCatalog("sv") : catalog;
    if (!currentCatalog || !currentSvCatalog(currentCatalog)) return closed;
    const ordinary = checkedP003(currentCatalog, events ?? await loadAllRaw(), owners.sv, earlierOf(pack));
    const assessed = ordinary && await readProof(checksFor(pack));
    const current = () => account === getActiveAccountId() && !!resolveOwners(pack) && currentSvCatalog(currentCatalog);
    return current() ? { block: sv955Block(pack, ordinary, assessed), current } : closed;
  } catch { return closed; }
}
