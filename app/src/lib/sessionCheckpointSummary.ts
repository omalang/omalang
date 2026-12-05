import {
  loadChunk,
  loadIndex,
  type LanguageCode,
  type LessonMember,
} from "./content";
import { hydrateNids } from "./customLesson";
import { getSessionCheckpointStore } from "./events";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import { inspectLearnResume } from "./sessionCheckpointRuntime";
import { inspectReviewResume } from "./sessionReviewCheckpointRuntime";
import { inspectDailyResume } from "./sessionDailyCheckpointRuntime";
import {
  buildDailySessionUrl,
  buildSessionUrl,
} from "./sessionNavigation";
import {
  validateSessionCheckpointState,
  type DailySessionCheckpointStateV1,
  type LearnSessionCheckpointStateV1,
  type ReviewSessionCheckpointStateV1,
} from "./sessionCheckpointState";

export interface ResumableSessionOwner {
  product: string;
  accountId: string;
}

export interface ResumableSessionSummary {
  lessonId: string;
  mode: "learn" | "review" | "practice" | "daily";
  lessonTitle: string;
  updatedAt: number;
  expiresAt: number;
  compatibility: "compatible";
  resumeHref: string;
}

function ownerFence(owner: ResumableSessionOwner): void {
  if (owner.product !== PRODUCT.id || owner.accountId !== getActiveAccountId()) {
    throw new Error("Checkpoint owner changed");
  }
}

function lessonTitle(
  lessonId: string,
  language: LanguageCode,
  index: Awaited<ReturnType<typeof loadIndex>>,
): string {
  if (lessonId === `daily:${language}`) return "Today's session";
  return [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ].find(({ id }) => id === lessonId)?.title ?? lessonId;
}

function allPlanNids(
  state: LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1 | DailySessionCheckpointStateV1,
): string[] {
  if (state.kind !== "daily") return state.plan.members.map(({ nid }) => nid);
  return [
    ...state.engine.reviewPlan.members.map(({ nid }) => nid),
    ...state.engine.learnPlan.members.map(({ nid }) => nid),
  ];
}

function ordinaryResumeHref(
  lessonId: string,
  state: LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1,
): string {
  return buildSessionUrl({
    lessonId,
    mode: state.kind,
    count: state.plan.requestedCount,
    ...(state.kind === "review" && state.plan.practice ? { scope: "practice" as const } : {}),
    exerciseTypes: state.plan.exerciseTypes,
    origin: state.plan.origin,
    returnTo: state.plan.returnTo,
    ...(state.plan.pathwayId ? { pathwayId: state.plan.pathwayId } : {}),
  });
}

/**
 * Read-only contract. Only active checkpoints that pass the same
 * state, content, semantic-exercise and outside-progress checks as Resume are
 * exposed. No recovery row is summarized or mutated.
 */
export async function listResumableSessions(
  owner: ResumableSessionOwner,
  language: LanguageCode,
): Promise<ResumableSessionSummary[]> {
  ownerFence(owner);
  const store = getSessionCheckpointStore();
  const [index, headers] = await Promise.all([
    loadIndex(language),
    store.listSlotHeaders({ ...owner, language }),
  ]);
  ownerFence(owner);
  const summaries: ResumableSessionSummary[] = [];
  for (const header of headers) {
    const slot = await store.inspectSlot(header);
    ownerFence(owner);
    if (slot.kind !== "record" || slot.envelope.id !== header.id || slot.envelope.revision !== header.revision || slot.envelope.updatedAt !== header.updatedAt) continue;
    const envelope = slot.envelope;
    if (
      envelope.mode !== "learn"
      && envelope.mode !== "review"
      && envelope.mode !== "practice"
      && envelope.mode !== "daily"
    ) continue;
    const mountMode = envelope.mode === "daily"
      ? "daily"
      : envelope.mode === "learn"
        ? "learn"
        : "review";
    const validation = validateSessionCheckpointState(envelope.state, {
      language,
      lessonId: envelope.lessonId,
      mode: mountMode,
      contentVersion: index.version,
    } as Parameters<typeof validateSessionCheckpointState>[1]);
    if (validation.kind !== "valid") continue;
    const state = validation.state;
    if (
      (envelope.mode === "daily" && state.kind !== "daily")
      || (envelope.mode === "learn" && state.kind !== "learn")
      || (envelope.mode === "review" && (state.kind !== "review" || state.plan.practice))
      || (envelope.mode === "practice" && (state.kind !== "review" || !state.plan.practice))
    ) continue;
    const members = await hydrateNids(
      index,
      allPlanNids(state),
      (subunit) => loadChunk(language, subunit),
    );
    ownerFence(owner);
    const byNid = new Map(members.map((member) => [member.nid, member]));
    const rehydrate = async (nids: readonly string[]): Promise<LessonMember[]> =>
      nids.flatMap((nid) => {
        const member = byNid.get(nid);
        return member ? [member] : [];
      });
    let resumeHref: string | null = null;
    if (state.kind === "daily") {
      const inspected = await inspectDailyResume({
        language,
        lessonId: envelope.lessonId,
        contentVersion: index.version,
        request: state.engine.request,
        rehydrate,
        store,
      });
      ownerFence(owner);
      if (inspected.kind !== "resume") continue;
      resumeHref = buildDailySessionUrl({
        language,
        reviewCount: state.engine.request.reviewCount,
        learnCount: state.engine.request.learnCount,
        ...(state.engine.request.learnLessonId
          ? { learnLessonId: state.engine.request.learnLessonId }
          : {}),
        exerciseTypes: state.engine.reviewPlan.exerciseTypes,
        origin: state.engine.reviewPlan.origin,
        returnTo: state.engine.reviewPlan.returnTo,
      });
    } else if (state.kind === "learn") {
      const inspected = await inspectLearnResume({
        language,
        lessonId: envelope.lessonId,
        contentVersion: index.version,
        availableMembers: members,
        store,
      });
      ownerFence(owner);
      if (inspected.kind !== "resume") continue;
      resumeHref = ordinaryResumeHref(envelope.lessonId, state);
    } else {
      const inspected = await inspectReviewResume({
        language,
        lessonId: envelope.lessonId,
        contentVersion: index.version,
        availableMembers: members,
        practice: state.plan.practice,
        store,
      });
      ownerFence(owner);
      if (inspected.kind !== "resume") continue;
      resumeHref = ordinaryResumeHref(envelope.lessonId, state);
    }
    summaries.push({
      lessonId: envelope.lessonId,
      mode: envelope.mode as ResumableSessionSummary["mode"],
      lessonTitle: lessonTitle(envelope.lessonId, language, index),
      updatedAt: envelope.updatedAt,
      expiresAt: envelope.expiresAt,
      compatibility: "compatible",
      resumeHref,
    });
  }
  ownerFence(owner);
  return summaries.sort((left, right) => right.updatedAt - left.updatedAt);
}