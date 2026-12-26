import { resetAppliesTo } from "@/lib/progressBoundary";
import type { GuidedCheckedCard, GuidedLesson, GuidedPack } from "./guidedPack";
import { FI964, FI08_PATTERN, FI18_CHECK, findNode } from "./guidedGateOwners";
export { FI964, FI08_PATTERN, FI18_CHECK, findNode };
import type { GrammarProgressEvent } from "./wovenLesson";

export interface CheckedCardOwner {
  key: string;
  version: 1;
  lesson_ordinal: number;
  node_index: number;
  card_id: string;
}

export type CheckedCardProgressEvent = GrammarProgressEvent & {
  evidence_key?: unknown;
  evidence_version?: unknown;
  lesson_ordinal?: unknown;
  node_index?: unknown;
  card_id?: unknown;
};

export function checkedCardOwner(lesson: GuidedLesson, card: GuidedCheckedCard): CheckedCardOwner | null {
  if (card.status !== "ready" || !lesson.nodes || lesson.ordinal === undefined) return null;
  const nodeIndex = lesson.nodes.findIndex((node) => node.type === "card" && node.cardId === card.itemId);
  if (nodeIndex < 0) return null;
  return { ...card.evidence, lesson_ordinal: lesson.ordinal, node_index: nodeIndex, card_id: card.itemId };
}

/** The lesson and node in the event don't count, so a learner keeps the check when its lesson moves. */
export function checkedCardCompleted(
  events: readonly CheckedCardProgressEvent[],
  language: string,
  owner: Pick<CheckedCardOwner, "key" | "version" | "card_id">,
): boolean {
  // The log is ordered by timestamp and id. A reset begins a new progress epoch.
  const sinceReset = events.findLastIndex((event) => event.type === "progress_reset" && resetAppliesTo(event, language));
  return events.some((event, index) =>
    index > sinceReset && event.type === "guided_checked_card_completed" && event.lang === language &&
    event.evidence_key === owner.key && event.evidence_version === owner.version &&
    event.card_id === owner.card_id
  );
}

export type Fi964Block = "not-emitted" | "checked-card" | "pattern";

export function fi964Destination(pack: GuidedPack | null): GuidedLesson | undefined {
  const gate = pack?.patternGates?.[FI964];
  if (!gate || pack.language !== "fi") return;
  const found = findNode(pack, FI964);
  if (found?.lesson.ordinal === gate.lesson_ordinal && found.nodeIndex === gate.node_index &&
      found.lesson.items?.some((item) => item.kind === "pattern" && item.itemId === FI964)) return found.lesson;
}

export function fi964Block(
  pack: GuidedPack | null,
  checked: boolean,
  completed: ReadonlySet<string>,
): Fi964Block | null {
  if (!fi964Destination(pack)) return "not-emitted";
  if (!checked) return "checked-card";
  return completed.has(FI08_PATTERN) ? null : "pattern";
}

export function fi964Prerequisite(pack: GuidedPack, block: Fi964Block): { href: string; label: string } | null {
  if (block === "not-emitted") return null;
  const lesson = findNode(pack, block === "pattern" ? FI08_PATTERN : FI18_CHECK.card_id)?.lesson;
  if (!lesson) return null;
  const id = lesson.foundationsLessonId;
  const href = `/session/${encodeURIComponent(id.includes(":") ? id : `${id}:fi`)}`;
  if (block === "checked-card" && lesson.checkedCards?.some((card) => card.itemId === FI18_CHECK.card_id)) {
    return { href: `${href}?checked-card=${FI18_CHECK.card_id}`, label: `Open the Lesson ${lesson.ordinal} check` };
  }
  if (block === "pattern" && lesson.items?.some((item) => item.kind === "pattern" && item.itemId === FI08_PATTERN)) {
    return { href: `${href}?pattern=${FI08_PATTERN}&guided-prerequisite=1`, label: `Open the Lesson ${lesson.ordinal} Pattern` };
  }
  return null;
}

/** A private FI assessment must belong to this version's actual owners. */
export async function privateFiBlock(pack: GuidedPack): Promise<Fi964Block | null> {
  try {
    const { packSha256 } = await import("./alphaBinding");
    if (!packSha256(pack) || !fi964Destination(pack)) return "not-emitted";
    const found = findNode(pack, FI18_CHECK.card_id);
    const lesson = found?.lesson;
    const card = lesson?.checkedCards?.find(c => c.itemId === FI18_CHECK.card_id);
    const owner = lesson && card && checkedCardOwner(lesson, card);
    if (!owner || owner.key !== FI18_CHECK.key || owner.node_index !== found.nodeIndex ||
        owner.version !== FI18_CHECK.version) return "not-emitted";
    if (!fi964Prerequisite(pack, "pattern")) return "not-emitted";
    const { loadAllRaw } = await import("./events");
    const { progressSince, resetEpochFor } = await import("./progressBoundary");
    const all = await loadAllRaw();
    const events = progressSince(all, resetEpochFor(all, "fi"));
    const learned = new Set(events.flatMap(e => e.type === "grammar_point_learned" && e.lang === "fi" ? [e.point_id] : []));
    return fi964Block(pack, checkedCardCompleted(events, "fi", FI18_CHECK), learned);
  } catch { return "not-emitted"; }
}
