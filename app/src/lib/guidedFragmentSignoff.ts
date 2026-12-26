import type { GuidedItem } from "./guidedSession";
import { canonicalJson } from "./canonicalJson";
import type { GuidedPack, GuidedLesson, GuidedPItem, GuidedItemPair, ProductionRow } from "./guidedPack";
import { usableLegacyFragment, wholeExampleFragment } from "./patternProduction";
import { sha256Hex } from "./psp1/envelope";
import { SV_OWNER as TYPED_PROOF_POINT } from "./guidedGateOwners";

const UTF8 = new TextEncoder();
export function bindingDigest(value: unknown): string {
  return sha256Hex(UTF8.encode(canonicalJson(value)));
}

export function courseProductionDigest(language: string, rows: readonly ProductionRow[]): string {
  return bindingDigest({ language, rows });
}

export function verifySignoffMarker(value: unknown, namespace: "course" | "review", fullDigest: unknown): boolean {
  if (typeof value !== "string" || typeof fullDigest !== "string" || !/^[0-9a-f]{64}$/.test(fullDigest)) return false;
  const match = /^(course|review):(\d{4})-(\d{2})-(\d{2}):([0-9a-f]{16})$/.exec(value);
  if (!match || match[1] !== namespace || match[5] !== fullDigest.slice(0, 16)) return false;
  const [year, month, day] = match.slice(2, 5).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && day > 0 && day <= days[month - 1];
}

/** v1 with reviews uses the same course binding, but may predate the full input pin. */
export function verifyV2FragmentSignoff(pack: GuidedPack, rows?: ProductionRow[]): string | undefined {
  const marker = pack.fragmentProduction;
  const pin = pack.inputs.fragment_production;
  if (!marker) {
    if (pin !== undefined || pack.schema === "guided-pack.v1") throw new Error("Invalid guided pack: missing fragment_production marker");
    return;
  }
  if (!rows?.length) throw new Error("Invalid guided pack: missing production rows");
  const digest = courseProductionDigest(pack.language, rows);
  if (!verifySignoffMarker(marker.contentSignoff, "course", digest) ||
      ((pack.schema === "guided-pack.v2" || pin !== undefined) && pin !== digest)) {
    throw new Error("Invalid guided pack: invalid or stale fragment_production sign-off");
  }
  return digest;
}

export type PackMeta = Pick<GuidedPack, "schema" | "language" | "fragmentProduction" | "inputs" | "unsignedProductions">;
type Resolution = { kind: "bypass"; owner?: GuidedPItem } | { kind: "available" | "own-phrase" | "flips-only"; owner: GuidedPItem } | { kind: "unavailable" };

/** Undefined bypasses v1 Pattern grading. Null holds a step whose owner or marked coverage was lost. */
export function legacyV1ProductionOwner(pack: PackMeta, lesson: GuidedLesson, head: GuidedItem | null): GuidedPItem | null | undefined {
  if (pack.schema !== "guided-pack.v1" || head?.kind !== "production" || head.cardId !== undefined) return undefined;
  let owner: GuidedPItem | undefined;
  for (const item of lesson.items ?? []) {
    if (item.itemId !== head.pointId) continue;
    if (owner || item.kind !== "pattern") return null;
    owner = item;
  }
  if (!owner) return null;
  if (pack.fragmentProduction) {
    if (!owner.firstExample?.production || !owner.examples?.length || owner.examples.length > 50) return null;
    for (const pair of owner.examples) if (!pair?.production) return null;
  }
  return owner;
}

export function activePatternPair(owner: GuidedPItem, pair?: GuidedItemPair): boolean {
  return !!pair?.production && (owner.firstExample === pair || owner.examples.includes(pair));
}

/**
 * The checkpoint identifies a step. Only the current pack can supply its exercise.
 * - `available`: the pack has a marker, and the drawn line's signed production is the exercise.
 * - `own-phrase` (v2): the pack has no signed exercise at all, and the learner types the Pattern's own phrase,
 *   as in unmarked v1.
 * - `flips-only`: the pack has no signed exercise at all, and that phrase is a whole example, which is never a
 *   typing target: the card ends after its example flip. Unmarked v2 and unmarked v1 Patterns alike.
 * - `unavailable`: among others, every Pattern of a v2 pack that carried exercises but lost its marker.
 */
export function resolveV2PatternStep(pack: PackMeta, lesson: GuidedLesson, head: GuidedItem | null, selectedPair?: GuidedItemPair): Resolution {
  if ((pack.schema !== "guided-pack.v2" && pack.schema !== "guided-pack.v1") ||
      (head?.kind !== "fragment" && head?.kind !== "production")) return { kind: "bypass" };
  let owner: GuidedPItem | undefined;
  for (const item of lesson.items ?? []) {
    if (item.itemId !== head.pointId) continue;
    if (owner) return { kind: "unavailable" };
    owner = item;
  }
  if (!owner) return { kind: "unavailable" };
  if (owner.kind === "phrase") {
    return head.kind === "production" && head.cardId !== owner.itemId ? { kind: "unavailable" } : { kind: "bypass", owner };
  }
  if (head.kind === "production" && head.cardId !== undefined) return { kind: "unavailable" };
  const marker = pack.fragmentProduction;
  const unmarked = marker === undefined && pack.inputs.fragment_production === undefined;
  if (pack.schema === "guided-pack.v1") {
    if (!unmarked) return { kind: "bypass", owner };
    return wholeExampleFragment(owner) && owner.itemId !== TYPED_PROOF_POINT ? { kind: "flips-only", owner } : { kind: "bypass", owner };
  }
  if (pack.unsignedProductions) return { kind: "unavailable" };
  if (unmarked) {
    if (usableLegacyFragment(owner)) return { kind: "own-phrase", owner };
    return wholeExampleFragment(owner) && owner.itemId !== TYPED_PROOF_POINT ? { kind: "flips-only", owner } : { kind: "unavailable" };
  }
  if (marker?.contract !== 1 ||
      !verifySignoffMarker(marker.contentSignoff, "course", pack.inputs.fragment_production) ||
      !owner.firstExample?.production || !owner.examples?.length || owner.examples.length > 50 ||
      (selectedPair !== undefined && !activePatternPair(owner, selectedPair))) return { kind: "unavailable" };
  for (const pair of owner.examples) if (!pair?.production) return { kind: "unavailable" };
  return { kind: "available", owner };
}

/** The Patterns of a lesson that play their two flips and no typed step. */
export function flipsOnlyPatterns(pack: PackMeta, lesson: GuidedLesson): ReadonlySet<string> {
  return new Set((lesson.items ?? []).map((item) => item.itemId).filter((pointId) =>
    resolveV2PatternStep(pack, lesson, { kind: "fragment", key: `fragment:${pointId}:0`, pointId, index: 0, words: [] }).kind === "flips-only"));
}
