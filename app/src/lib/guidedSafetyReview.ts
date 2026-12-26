import { bindingDigest, verifySignoffMarker } from "./guidedFragmentSignoff";
import { FI08_PATTERN, FI964, findNode } from "./guidedGateOwners";
import type { GuidedPack, GuidedPItem, GuidedCheckedCard } from "./guidedPack";

type Raw = Record<string, unknown>;
type Ready = Extract<GuidedCheckedCard, { status: "ready" }>;
type Token = { index: number; surface: string; lemma: string };
type ReviewedText = { text: string; tokens: Token[] };
type Field = ReviewedText & { role: string };
type Slot = {
  slot: "first" | "check" | number;
  answers: ReviewedText[];
  fields: Field[];
  ownerFields?: Field[];
};

/** Immutable evidence only. A decision still needs the active projection and revision. */
export interface ReviewedSafety {
  language: string;
  itemId: string;
  revision: string | Ready["evidence"];
  slots: Slot[];
}

export function lexicalTokens(text: string) {
  const tokens: { start: number; end: number; surface: string }[] = [];
  for (const match of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const surface = match[0].normalize("NFC").replace(/\u0301/g, "");
    if (surface) tokens.push({ start: match.index, end: match.index + match[0].length, surface });
  }
  return tokens;
}

export function splitCheckedFrame(text: string) {
  const parts = text.split(/_{3,}/u);
  if (parts.length !== 2 || parts.some(side => side.includes("_")) || !parts.some(side => lexicalTokens(side).length)) return null;
  return { before: parts[0], after: parts[1] };
}

function invalid(): never {
  throw new Error("Invalid guided pack: invalid reviewed_safety evidence");
}

function closed(value: unknown, required: string[], optional: string[] = []): Raw {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) invalid();
  return value as Raw;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) invalid();
  return Array.from(value);
}

function position(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

function decodeText(text: string, value: unknown, complete: boolean, answer = false): ReviewedText {
  const runs = lexicalTokens(text);
  const entries = list(value);
  if ((answer && !runs.length) || (complete && entries.length !== runs.length)) invalid();
  let last = -1;
  const tokens = entries.map(entry => {
    const raw = closed(entry, ["index", "surface", "lemma"]);
    const index = position(raw.index);
    const { surface, lemma } = raw;
    if (index <= last || index >= runs.length || surface !== runs[index].surface ||
        typeof surface !== "string" || surface.normalize("NFC") !== surface ||
        typeof lemma !== "string" || lemma !== lemma.normalize("NFC") ||
        !/[\p{L}\p{N}]/u.test(lemma) || /[\s\p{Cc}]/u.test(lemma)) invalid();
    last = index;
    return { index, surface, lemma };
  });
  return { text, tokens };
}

type Sources = Record<string, string | undefined>;
function fields(value: unknown, target: Sources, mixed: Sources): Field[] {
  const seen = new Set<string>();
  return list(value).map(entry => {
    const { role, target_tokens } = closed(entry, ["role", "target_tokens"]);
    if (typeof role !== "string" || seen.has(role)) invalid();
    seen.add(role);
    const complete = Object.hasOwn(target, role);
    const text = complete ? target[role] : Object.hasOwn(mixed, role) ? mixed[role] : undefined;
    if (text === undefined) invalid();
    return { role, ...decodeText(text, target_tokens, complete) };
  });
}

function slot(value: unknown, id: Slot["slot"], answers: string[], target: Sources, mixed: Sources): Slot {
  const raw = closed(value, ["slot", "answers", "fields"]);
  const entries = list(raw.answers);
  if (raw.slot !== id || entries.length !== answers.length) invalid();
  return {
    slot: id,
    answers: answers.map((text, i) => decodeText(text, entries[i], true, true)),
    fields: fields(raw.fields, target, mixed),
  };
}

function checkedSlots(owner: Raw, card: Ready): Slot[] {
  const entries = list(owner.slots);
  if ("owner_fields" in owner || entries.length !== 1) invalid();
  const { check, workedExample, instruction } = card;
  return [slot(entries[0], "check", [check.key], {
    ...splitCheckedFrame(check.frame.text), context_front: check.context.front.text, worked_front: workedExample.front.text,
  }, {
    prompt: check.prompt, context_back: check.context.back, worked_back: workedExample.back, note: workedExample.note,
    instruction: instruction.text, can_do: instruction.canDo, explanation: instruction.explanation,
  })];
}

function patternSlots(owner: Raw, item: GuidedPItem): Slot[] {
  const shared = fields(owner.owner_fields, { item_front: item.front.text }, { item_back: item.back, explanation: item.explanation });
  const entries = list(owner.slots);
  if (entries.length !== item.examples.length + 1) invalid();
  return [item.firstExample, ...item.examples].map((pair, i) => {
    if (!pair.production) invalid();
    const { frame, accepted } = pair.production;
    const review = slot(entries[i], i ? i - 1 : "first", accepted, {
      before: frame.before, after: frame.after, pair_front: pair.front.text,
    }, { cue: frame.back, pair_back: pair.back });
    return { ...review, ownerFields: shared };
  });
}

type BindingRow = [unknown, unknown, unknown, unknown, Raw];

export function reviewedSafetyDigest(raw: Raw, owners: BindingRow[], fullProductionDigest?: string) {
  return bindingDigest({
    card_steps: (raw.inputs as Raw).card_steps ?? null,
    checker_version: raw.checker_version, contract: (raw.reviewed_safety as Raw).contract, course_version: raw.course_version,
    fragment_production: raw.fragment_production ?? null, fragment_production_sha256: fullProductionDigest ?? null,
    language: raw.language, owners, schema: raw.schema,
  });
}

function freezeGraph(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeGraph(child);
  Object.freeze(value);
}

/** Resolve original wire nodes before any standalone projection. Attach nothing until the whole binding verifies. */
export function bindReviewedSafety(pack: GuidedPack, raw: Raw, fullProductionDigest?: string): void {
  const review = closed(raw.reviewed_safety, ["contract", "review_signoff", "owners"]);
  const owners = list(review.owners);
  if (review.contract !== 1 || !owners.length) invalid();
  const pending: [GuidedPItem | Ready, ReviewedSafety][] = [];
  let previousOrdinal = -1;
  let previousIndex = -1;
  const rows = owners.map((entry): BindingRow => {
    const owner = closed(entry, ["ordinal", "node_index", "item_id", "slots"], ["owner_fields"]);
    const ordinal = position(owner.ordinal);
    const index = position(owner.node_index);
    if (ordinal < previousOrdinal || (ordinal === previousOrdinal && index <= previousIndex)) invalid();
    previousOrdinal = ordinal;
    previousIndex = index;
    const lessonIndex = pack.lessons.findIndex(lesson => lesson.ordinal === ordinal);
    const lesson = pack.lessons[lessonIndex];
    const node = lesson?.nodes?.[index];
    const id = owner.item_id;
    if (!node || typeof id !== "string") invalid();
    const wire = (raw.lessons as Raw[])[lessonIndex];
    const matches = (wire.items as Raw[]).filter(item => item.item_id === id);
    if (matches.length !== 1) invalid();
    const item = matches[0];
    const identity = { language: pack.language, itemId: id };
    if (node.type === "card") {
      const card = lesson.checkedCards?.find(c => c.itemId === id);
      if (pack.schema !== "guided-pack.v2" || node.phrase || node.cardId !== id ||
          item.kind !== "checked_card" || card?.status !== "ready") invalid();
      pending.push([card, { ...identity, revision: { ...card.evidence }, slots: checkedSlots(owner, card) }]);
    } else {
      const protectedItem = id === FI08_PATTERN || (pack.schema === "guided-pack.v2" && id === FI964);
      const found = findNode(pack, id);
      const pattern = lesson.items?.find(p => p.itemId === id);
      if (!protectedItem || found?.lesson !== lesson || found.nodeIndex !== index || node.pointId !== id || pack.language !== "fi" ||
          !pack.fragmentProduction || item.kind !== "pattern" || pattern?.kind !== "pattern") invalid();
      pending.push([pattern, { ...identity, revision: pack.fragmentProduction.contentSignoff, slots: patternSlots(owner, pattern) }]);
    }
    return [wire.foundations_lesson_id, wire.sequence_sha256, (wire.nodes as unknown[])[index], item, owner];
  });
  const digest = reviewedSafetyDigest(raw, rows, fullProductionDigest);
  if (pack.inputs.reviewed_safety !== digest || !verifySignoffMarker(review.review_signoff, "review", digest)) {
    throw new Error("Invalid guided pack: invalid or stale reviewed_safety sign-off");
  }
  for (const [item, review] of pending) {
    item.reviewedSafety = review;
    freezeGraph(item);
  }
}
