/**
 * The lake moment's screen: which
 * screen the /lake route shows, which lakes it marks seen, and its copy. Pure:
 * the route and its components do the reading and writing.
 *
 * - The default screen is the earliest batch of unseen lakes (nextLakeMoment).
 *   Once shown, a screen is kept: a later evaluation never swaps it out from
 *   under the learner. Continue takes the next unseen batch, else Home.
 * - `?index=k` revisits a stored lake from the trail: its stored reward, and
 *   nothing is written.
 * - Nothing to show (no lakes, lakes off, nothing unseen, a lake not reached)
 *   sends the learner Home, so the route is never a dead end.
 *
 * Counts in the copy come from stored rewards and published data only.
 */
import { FOUNDATIONS_PATHWAY, type GatingPathway } from "./courseGating";
import type { GrammarConceptProgressSummary } from "./grammarCatalog";
import type { LakeStateResult } from "./lakeEvaluation";
import { nextLakeMoment, revisitLakeMoment, type LakeMomentView } from "./lakeMoment";
import { promisedUnlocks, type LakeContent } from "./lakePromises";
import type { Lake, LakeUnlock } from "./lakeSchedule";

/** What the route was asked for: the next unseen lakes, or a revisit. */
export type LakeMomentRequest =
  | { readonly kind: "next" }
  | { readonly kind: "revisit"; readonly index: number }
  /** An `index` that names no lake. */
  | { readonly kind: "invalid" };

/** `?index=k`: a revisit of lake k (a positive whole number). */
export function parseLakeMomentRequest(index: string | null): LakeMomentRequest {
  if (index === null) return { kind: "next" };
  return /^[1-9]\d{0,5}$/.test(index) ? { kind: "revisit", index: Number(index) } : { kind: "invalid" };
}

export interface LakeMomentScreen {
  readonly view: LakeMomentView;
  /** A revisit from the trail: the stored reward, still, and nothing written. */
  readonly revisit: boolean;
  /** The screen's identity: its lakes' keys. */
  readonly key: string;
}

export type LakeMomentRoute =
  /** The lake state isn't known yet. */
  | { readonly kind: "wait" }
  /** Nothing to show: go Home. */
  | { readonly kind: "home" }
  | { readonly kind: "show"; readonly screen: LakeMomentScreen };

type MomentState = Pick<LakeStateResult, "mode" | "schedule" | "unseen" | "rewards">;

function screenOf(view: LakeMomentView | null, revisit: boolean): LakeMomentRoute {
  if (!view) return { kind: "home" };
  return { kind: "show", screen: { view, revisit, key: view.lakes.map((reward) => reward.key).join(" ") } };
}

/** Unseen lakes, less those this page has already shown. */
function remaining(state: MomentState, shown: ReadonlySet<string>): MomentState {
  return shown.size === 0 ? state : { ...state, unseen: state.unseen.filter((reward) => !shown.has(reward.key)) };
}

/**
 * The screen for the route.
 * - `flag`: the next build is on (off: Home).
 * - `lakes`: the course-gating evaluation's lake state; undefined while it
 *   runs, null when lakes don't apply. `failed`: the evaluation could not run.
 * - `shown`: lake keys this page has already shown (Continue moves past them).
 */
export function resolveLakeMoment(input: {
  readonly flag: boolean;
  readonly lakes: MomentState | null | undefined;
  readonly failed: boolean;
  readonly request: LakeMomentRequest;
  readonly deviceId: string;
  readonly shown?: ReadonlySet<string>;
}): LakeMomentRoute {
  if (!input.flag || input.failed || input.request.kind === "invalid") return { kind: "home" };
  if (input.lakes === undefined) return { kind: "wait" };
  const lakes = input.lakes;
  if (!lakes || lakes.mode !== "lakes") return { kind: "home" };
  if (input.request.kind === "revisit") return screenOf(revisitLakeMoment(lakes, input.request.index, input.deviceId), true);
  return screenOf(nextLakeMoment(remaining(lakes, input.shown ?? new Set()), input.deviceId), false);
}

/** After Continue on a screen: the next unseen batch, or null for Home. */
export function lakeMomentAfter(
  lakes: MomentState,
  screen: LakeMomentScreen,
  shown: ReadonlySet<string>,
  deviceId: string
): LakeMomentScreen | null {
  if (screen.revisit) return null;
  const past = new Set([...shown, ...screen.view.lakes.map((reward) => reward.key)]);
  const route = resolveLakeMoment({ flag: true, lakes, failed: false, request: { kind: "next" }, deviceId, shown: past });
  return route.kind === "show" ? route.screen : null;
}

/**
 * The lakes a screen marks seen when it first renders (§4): every lake on it.
 * A revisit writes nothing.
 */
export function lakeKeysToMarkSeen(screen: LakeMomentScreen): readonly { lang: string; lakeKey: string }[] {
  if (screen.revisit) return [];
  return screen.view.lakes.map((reward) => ({ lang: reward.event.lang, lakeKey: reward.key }));
}

// ── Copy ────────────────────────────────────────────────────────────────

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Numbers as the design sets them: "1,173". */
export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

/** "Lake 7", "Lakes 2–7", "Lakes 3 and 5", "Lakes 3, 5 and 8". */
export function lakesLabel(indices: readonly number[], capital = true): string {
  const sorted = [...indices].sort((a, b) => a - b);
  const word = capital ? "Checkpoint" : "checkpoint";
  if (sorted.length <= 1) return `${word} ${sorted[0] ?? ""}`.trim();
  const run = sorted.every((index, i) => i === 0 || index === sorted[i - 1] + 1);
  if (run) return `${word}s ${sorted[0]}–${sorted[sorted.length - 1]}`;
  return `${word}s ${listJoin(sorted.map(String))}`;
}

/** "a", "a and b", "a, b and c". */
export function listJoin(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const indicesOf = (view: LakeMomentView) => view.lakes.map((reward) => reward.event.lake_index);
const lastEvent = (view: LakeMomentView) => view.lakes[view.lakes.length - 1].event;

/**
 * The eyebrow: "Lake 1 · 5 lessons" (the lake's threshold, or its last lake's
 * for a batch: "Lakes 2–7 · 35 lessons"). A revisit: "Reached after 20
 * lessons", from the stored reach; its heading names the lake.
 */
export function eyebrowCopy(screen: LakeMomentScreen): string {
  const event = lastEvent(screen.view);
  if (screen.revisit) return `Reached after ${event.n} ${plural(event.n, "lesson", "lessons")}`;
  return `${lakesLabel(indicesOf(screen.view))} · ${event.at} ${plural(event.at, "lesson", "lessons")}`;
}

/** The greeting in the language being learned (placeholder-free UI copy). */
const GREAT: Readonly<Record<string, string>> = { fi: "Hienoa!", sv: "Toppen!" };

export type LakeHeading =
  /** The arrival: "Hienoa!" with "Checkpoint reached" beside it. */
  | { readonly kind: "great"; readonly native: string | null; readonly english: string }
  | { readonly kind: "plain"; readonly text: string };

export function headingCopy(screen: LakeMomentScreen, lang: string): LakeHeading {
  if (screen.revisit) return { kind: "plain", text: `Checkpoint ${lastEvent(screen.view).lake_index}` };
  if (screen.view.otherDevice) return { kind: "plain", text: `You reached ${lakesLabel(indicesOf(screen.view), false)} on another device` };
  return { kind: "great", native: GREAT[lang] ?? null, english: "Checkpoint reached" };
}

/**
 * "You’ve learned **N** words since the last lake · **T** in total". The
 * counts are separate so the screen can set them in bold and count them up.
 */
export interface WordsLine {
  readonly lead: string;
  /** Null when no words were learned since the last lake. */
  readonly words: number | null;
  readonly tail: string;
  readonly total: { readonly value: number; readonly tail: string } | null;
}

export function wordsLine(screen: LakeMomentScreen): WordsLine {
  const { view } = screen;
  const count = view.words.length;
  const unit = plural(count, "word", "words");
  const learned = screen.revisit || view.otherDevice ? "You learned " : "You’ve learned ";
  if (screen.revisit) {
    const total = view.firstLake ? null : { value: view.wordsTotal, tail: " in total by then" };
    if (count === 0) return { lead: "No new words on the way here", words: null, tail: "", total };
    return { lead: learned, words: count, tail: ` ${unit} on the way here${view.firstLake ? "." : ""}`, total };
  }
  if (view.firstLake) {
    if (count === 0) return { lead: "No new words yet.", words: null, tail: "", total: null };
    return { lead: view.otherDevice ? "You met " : "You’ve met ", words: count, tail: ` new ${unit} since you started.`, total: null };
  }
  const total = { value: view.wordsTotal, tail: " in total" };
  if (count === 0) return { lead: "No new words since the last checkpoint", words: null, tail: "", total };
  return { lead: learned, words: count, tail: ` ${unit} since the last checkpoint`, total };
}

/** A reward lake's one milestone, from its stored total. */
export function milestoneCopy(wordsTotal: number): string {
  return `Milestone · ${formatCount(wordsTotal)} ${plural(wordsTotal, "word", "words")} learned`;
}

/** What an unlock is called: a feature, or a pathway's label. */
export function unlockTitle(unlock: LakeUnlock | string, labels: ReadonlyMap<string, string>): string | null {
  if (unlock === "feature:grammar") return "Grammar";
  if (unlock === "feature:sentences") return "Sentences";
  if (unlock === "feature:reader") return "Reader";
  if (unlock.startsWith("pathway:")) return labels.get(unlock.slice("pathway:".length)) ?? null;
  return null;
}

/**
 * "Next lake in 5 lessons: Sentences". A reward lake ahead opens nothing new,
 * so it is only "Next lake in 10 lessons"; nor does an unlock with nothing to
 * open in this language. Null while that content is being read.
 */
export function nextLakeCopy(
  next: { readonly lake: Lake; readonly lessonsRemaining: number } | null,
  labels: ReadonlyMap<string, string>,
  content: LakeContent
): { readonly lead: string; readonly unlocks: string | null } | null {
  if (!next || next.lessonsRemaining <= 0) return null;
  const unlocks = promisedUnlocks(next.lake.unlocks, content);
  if (!unlocks) return null;
  const lead = `Next checkpoint in ${next.lessonsRemaining} ${plural(next.lessonsRemaining, "lesson", "lessons")}`;
  const names = unlocks.map((unlock) => unlockTitle(unlock, labels)).filter((name): name is string => name !== null);
  return names.length > 0 ? { lead: `${lead}:`, unlocks: listJoin(names) } : { lead, unlocks: null };
}

/** Grammar topics ready to start: unlocked, with lessons, not yet covered. */
export function grammarReadyCount(progress: readonly Pick<GrammarConceptProgressSummary, "unlocked" | "referenceOnly" | "covered">[]): number {
  return progress.filter((entry) => entry.unlocked && !entry.referenceOnly && !entry.covered).length;
}

/**
 * "1 topic is ready." / "3 topics are ready."; nothing when none is. The count
 * keeps its noun on its line (a no-break space), so a card never ends a line
 * on a lone "1".
 */
export function grammarReadyCopy(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? "1 topic is ready." : `${formatCount(count)} topics are ready.`;
}

/**
 * "Start ‘Saying who someone is’". A title with its own quotes takes double
 * quotes outside and curly singles inside: Start “Talking about yourself:
 * ‘minä’ and ‘olen’”.
 */
export function startLessonCopy(title: string): string {
  if (!/['‘’]/.test(title)) return `Start ‘${title}’`;
  const curled = title.replace(/(^|[\s(“])'/g, "$1‘").replace(/'/g, "’");
  return `Start “${curled}”`;
}

/**
 * An opened pathway's card text: "120 lessons, most useful first." The card's
 * title names the pathway.
 */
export function pathwayOpenCopy(lessons: number): string {
  if (lessons === 1) return "1 lesson.";
  return `${formatCount(lessons)} lessons, most useful first.`;
}

/**
 * A revisited pathway's progress: "15 of
 * 120 lessons done.", with its action ("Continue with lesson 16"). The card's
 * title names the pathway and the action the next lesson. `next` is the 1-based position of the next lesson, or
 * null when every lesson is done.
 */
export function pathwayProgressCopy(
  done: number,
  total: number,
  next: number | null
): { readonly text: string; readonly action: string | null } {
  if (next === null) return { text: `All ${formatCount(total)} lessons done.`, action: null };
  return {
    text: `${formatCount(done)} of ${formatCount(total)} lessons done.`,
    action: done === 0 ? `Start lesson ${next}` : `Continue with lesson ${next}`,
  };
}

// ── Words, grouped by pathway ─────────────────────────────────────────────

/**
 * Pathways open before the screen's first lake: Foundations, and every
 * pathway in Access that no lake on or after it opened. The words of a lake
 * were learned while exactly these were open.
 */
export function pathwaysOpenBefore(
  lakes: Pick<LakeStateResult, "access" | "rewards">,
  firstLakeIndex: number
): Set<string> {
  const later = new Set<string>();
  for (const [index, reward] of lakes.rewards) {
    if (index >= firstLakeIndex) for (const unlock of reward.event.unlocks) later.add(unlock);
  }
  const open = new Set<string>([FOUNDATIONS_PATHWAY]);
  for (const unlock of lakes.access) {
    if (unlock.startsWith("pathway:") && !later.has(unlock)) open.add(unlock.slice("pathway:".length));
  }
  return open;
}

export interface LakeWord {
  readonly card: string;
  /** The lesson the word is placed in (its meaning is read from it); null
   *  when no lesson teaches it any more. */
  readonly lessonId: string | null;
}

export interface LakeWordGroup {
  /** The pathway id; null for words no pathway walk teaches. */
  readonly pathwayId: string | null;
  readonly label: string;
  readonly words: readonly LakeWord[];
}

export const OTHER_WORDS_LABEL = "Other words";

/**
 * The words of a lake, grouped by pathway (§4 "See all words"). A card goes
 * to the pathway of its first lesson in walk order: the walks are P-sorted,
 * so taken together in P order (Foundations first on a tie) that is the
 * lesson where a learner following the lowest-P suggestion (§3.4) meets the
 * card first. Only pathways open before the lake count, since the words were
 * learned while they alone were open; a card none of them teaches (a word
 * added from search, say) goes to its first walk lesson anywhere, and a card
 * no walk teaches to "Other words".
 *
 * Groups: Foundations first, then pathways in `order` (the ladder), then any
 * others in gating order, then "Other words". Within a group, the words keep
 * their order (learning order).
 */
export function groupLakeWords(input: {
  readonly words: readonly string[];
  readonly pathways: readonly GatingPathway[];
  /** Every lesson's cards, in index order (path, bonus, supplemental). */
  readonly lessonCards: ReadonlyMap<string, readonly string[]>;
  readonly open: ReadonlySet<string>;
  /** Pathway ids in the order their groups are listed after Foundations. */
  readonly order?: readonly string[];
}): LakeWordGroup[] {
  const targets = new Set(input.words);
  const walkLessons = input.pathways
    .flatMap((pathway, rank) =>
      pathway.walk.map((lessonId, position) => ({
        pathwayId: pathway.id,
        lessonId,
        p: pathway.walk_p[position] ?? Infinity,
        foundations: pathway.id === FOUNDATIONS_PATHWAY ? 0 : 1,
        rank,
        position,
      }))
    )
    .sort((a, b) => a.p - b.p || a.foundations - b.foundations || a.rank - b.rank || a.position - b.position);
  const inOpen = new Map<string, { pathwayId: string; lessonId: string }>();
  const anywhere = new Map<string, { pathwayId: string; lessonId: string }>();
  for (const entry of walkLessons) {
    if (inOpen.size === targets.size) break;
    const cards = input.lessonCards.get(entry.lessonId);
    if (!cards) continue;
    const open = input.open.has(entry.pathwayId);
    for (const card of cards) {
      if (!targets.has(card)) continue;
      const place = { pathwayId: entry.pathwayId, lessonId: entry.lessonId };
      if (!anywhere.has(card)) anywhere.set(card, place);
      if (open && !inOpen.has(card)) inOpen.set(card, place);
    }
  }
  // A card no walk teaches still reads its meaning from the first lesson that
  // has it (a bonus or supplemental lesson): one pass, only when needed.
  const unplaced = new Set([...targets].filter((card) => !anywhere.has(card)));
  const firstLesson = new Map<string, string>();
  if (unplaced.size > 0) {
    for (const [lessonId, cards] of input.lessonCards) {
      for (const card of cards) if (unplaced.has(card) && !firstLesson.has(card)) firstLesson.set(card, lessonId);
      if (firstLesson.size === unplaced.size) break;
    }
  }

  const byPathway = new Map<string | null, LakeWord[]>();
  const seen = new Set<string>();
  for (const card of input.words) {
    if (seen.has(card)) continue;
    seen.add(card);
    const place = inOpen.get(card) ?? anywhere.get(card) ?? null;
    const key = place?.pathwayId ?? null;
    const list = byPathway.get(key) ?? [];
    list.push({ card, lessonId: place?.lessonId ?? firstLesson.get(card) ?? null });
    byPathway.set(key, list);
  }

  const labels = new Map(input.pathways.map((pathway) => [pathway.id, pathway.label ?? pathway.id]));
  const ordered = [
    FOUNDATIONS_PATHWAY,
    ...(input.order ?? []).filter((id) => id !== FOUNDATIONS_PATHWAY),
    ...input.pathways.map((pathway) => pathway.id),
  ];
  const groups: LakeWordGroup[] = [];
  for (const id of new Set(ordered)) {
    const words = byPathway.get(id);
    if (words?.length) groups.push({ pathwayId: id, label: labels.get(id) ?? id, words });
  }
  const other = byPathway.get(null);
  if (other?.length) groups.push({ pathwayId: null, label: OTHER_WORDS_LABEL, words: other });
  return groups;
}

export function openedCopy(titles: readonly string[]): string {
  return `Now open: ${listJoin(titles)}.`;
}
