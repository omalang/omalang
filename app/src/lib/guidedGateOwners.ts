import type { GuidedLesson, GuidedPack } from "./guidedPack";

// Invented ids for the sample. Pattern ids use two letters and three digits.
export const FI964 = "zz002";
export const FI08_PATTERN = "zz001";
export const FI08_KEY = "ZZ01";
export const FI18_CHECK = { key: "ZZ03.L1", version: 1, card_id: "sample-card-1" } as const;
export const SV_OWNER = "zz004";
export const SV_TARGET = "zz005";
export const SV_LESSON = "sv-sample-l01";
export const SV_CONCEPT = "sv-sample";

export interface Fi964Gate {
  lesson_ordinal: number;
  node_index: number;
  all_of: readonly [typeof FI18_CHECK & { lesson_ordinal: number; node_index: number }, { key: typeof FI08_KEY }];
}

export interface FoundNode {
  lesson: GuidedLesson;
  nodeIndex: number;
}

/** Every place of an id in the play order, phrase cards included. */
export function nodePlaces(pack: Pick<GuidedPack, "lessons">, id: string): FoundNode[] {
  return pack.lessons.flatMap((lesson) => (lesson.nodes ?? []).flatMap((node, nodeIndex) =>
    (node.type === "card" ? node.cardId : node.pointId) === id ? [{ lesson, nodeIndex }] : []));
}

/** The lesson and node of a card (no phrase) or a Pattern, or null when it isn't in the pack exactly once. */
export function findNode(pack: Pick<GuidedPack, "lessons">, id: string): FoundNode | null {
  const places = nodePlaces(pack, id);
  if (places.length !== 1) return null;
  const node = places[0].lesson.nodes![places[0].nodeIndex];
  return node.type === "card" && node.phrase ? null : places[0];
}
