/**
 * The woven lesson view's moves: what the screen shows, and what each
 * tap asks of the Guided runtime (O1b, `guidedRuntime.ts`). No React; the
 * Learn session's play order (`PlayOrderSession.tsx`) holds one controller and draws `shown`.
 *
 * - A screen that asks nothing (a new-word screen, a fragment, an explanation
 *   card) moves on with `continue`, which saves first.
 * - A practice item or a cloze sentence hands its answer over with `answer`.
 *   The runtime moves its queue at once, but the screen keeps the answered
 *   item, with its feedback, until the learner taps Continue.
 * - A card step moves on as soon as its answer is saved (the step showed its
 *   own feedback before it reported the answer).
 * - "More" saves the session's place, notes the way back, and only then
 *   leaves for the reference. The way back (the session's address, for the
 *   reference page's "Back to the lesson") is noted for the runtime's owner
 *   only. A finished session (its summary, or its last answered item) leaves
 *   only when every progress record is written: until then the learner stays
 *   on the unsaved screen, with its Retry.
 * - Back to the screen "More" left: when the checkpoint has moved past that
 *   screen (an answered item, or the summary), the controller notes it in the
 *   tab, under a key of the learner's own (product and account), as pointers
 *   only: the session id, the item key, its verdict and the run; never
 *   progress figures. `resolveGuidedReturn` reads the note of the active
 *   learner and checks it against that learner's own checkpoint before
 *   anything is drawn. A session still running is resumed and its answered
 *   item restored; a finished session is drawn again from its own completed
 *   checkpoint (the answered item, then its summary), and no session is
 *   opened. Another learner's note is never read, and a note whose checkpoint
 *   does not match is dropped.
 * - The run of first-try answers is counted here, once per accepted answer,
 *   and moves on with Continue: `run` is always the run before the item on
 *   the screen, and the item's feedback adds its own answer to it.
 *
 * A failed save (`GuidedSaveError`) changes nothing: the move answers false,
 * the same screen stays, and nothing was recorded.
 */

import { conceptReferenceHref, writeLessonReturn } from "@/app/grammar/concepts/conceptAnchors";
import { FI964, SV_TARGET } from "./guidedGateOwners";
import { guidedRunAfter } from "./guidedItems";
import {
  GuidedSaveError,
  guidedCheckpointContext,
  parseGuidedCheckpointState,
  type GuidedAnswerInput,
  type GuidedCheckpointStateV1,
  type GuidedOpenInput,
  type GuidedRuntime,
} from "./guidedRuntime";
import type { GuidedItem } from "./guidedSession";

export interface GuidedReferenceTarget {
  conceptId: string;
  anchor: string;
}

/** The learner a note belongs to: the runtime's owner (product and account). */
export interface GuidedOwner {
  product: string;
  accountId: string;
}

type TabStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Session storage: the screen "More" left, one note per learner, under `<prefix>:<product>:<account>`. */
export const GUIDED_HELD_SCREEN_PREFIX = "polku-guided-held-screen-v2";

export function guidedHeldScreenKey(owner: GuidedOwner): string {
  return `${GUIDED_HELD_SCREEN_PREFIX}:${owner.product}:${owner.accountId}`;
}

/** Pointers to the screen left, never its figures. */
export type GuidedHeldScreen =
  | { owner: GuidedOwner; href: string; sessionId: string; kind: "answered"; itemKey: string; correct: boolean; run: number }
  | { owner: GuidedOwner; href: string; sessionId: string; kind: "summary" };

export function writeGuidedHeldScreen(store: TabStore | null, held: GuidedHeldScreen): void {
  try {
    store?.setItem(guidedHeldScreenKey(held.owner), JSON.stringify(held));
  } catch {
    // A tab that refuses the note: Back opens the session at its checkpoint.
  }
}

/** This learner's held screen for this session address, or null. Reading it removes it: it is used once. */
export function takeGuidedHeldScreen(store: TabStore | null, owner: GuidedOwner, href: string): GuidedHeldScreen | null {
  if (!store) return null;
  const key = guidedHeldScreenKey(owner);
  let raw: string | null;
  try {
    raw = store.getItem(key);
    if (raw !== null) store.removeItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const held = JSON.parse(raw) as Record<string, unknown> | null;
    const by = held?.owner as Record<string, unknown> | undefined;
    if (!held || held.href !== href || typeof held.sessionId !== "string") return null;
    if (by?.product !== owner.product || by?.accountId !== owner.accountId) return null;
    if (held.kind === "answered" && typeof held.itemKey === "string" && typeof held.correct === "boolean" && typeof held.run === "number") {
      return held as GuidedHeldScreen;
    }
    if (held.kind === "summary") return held as GuidedHeldScreen;
    return null;
  } catch {
    return null;
  }
}

/** What Back opens: the session (with a mid-session answered item to restore), or a finished session drawn from its checkpoint. */
export type GuidedReturn =
  | { kind: "open"; held: Extract<GuidedHeldScreen, { kind: "answered" }> | null }
  | { kind: "closed"; held: GuidedHeldScreen; state: GuidedCheckpointStateV1; item: Extract<GuidedItem, { kind: "practice" | "cloze" }> | null; correct: boolean | null; run: number };

const OPEN: GuidedReturn = { kind: "open", held: null };

/**
 * Read the active learner's note for this address and check it against that
 * learner's own checkpoint of this lesson, before anything is drawn.
 */
export async function resolveGuidedReturn(
  store: TabStore | null,
  href: string,
  input: Pick<GuidedOpenInput, "pack" | "lesson" | "deps">
): Promise<GuidedReturn> {
  const held = takeGuidedHeldScreen(store, input.deps.owner(), href);
  if (!held) return OPEN;
  const slot = await input.deps.store.inspectSlot(guidedCheckpointContext(input));
  if (slot.kind !== "record" || slot.envelope.id !== held.sessionId) return OPEN;
  const stored = parseGuidedCheckpointState(slot.envelope.state);
  const recent = [stored?.session.played.at(-1), stored?.session.queue[0]];
  if (recent.some(i => i && "pointId" in i && i.pointId === SV_TARGET)) {
    const { boundLesson, svAccess } = await import("./sv955Gate");
    if (!boundLesson(input.pack, input.lesson, "target") || (await svAccess(input.pack)).block) return OPEN;
  }
  if (recent.some(i => i && "pointId" in i && i.pointId === FI964) && (await import("./alphaBinding")).privateGuided() &&
      await (await import("./guidedCheckedCard")).privateFiBlock(input.pack)) return OPEN;
  if (slot.envelope.status === "active") return { kind: "open", held: held.kind === "answered" ? held : null };
  if (slot.envelope.status !== "completed") return OPEN;
  const state = parseGuidedCheckpointState(slot.envelope.state);
  if (!state || state.lessonId !== input.lesson.foundationsLessonId) return OPEN;
  if (held.kind === "summary") return { kind: "closed", held, state, item: null, correct: null, run: 0 };
  const last = state.session.played[state.session.played.length - 1];
  if (!answeredOnScreen(last) || last.key !== held.itemKey) return OPEN;
  return { kind: "closed", held, state, item: last, correct: held.correct, run: held.run };
}

/**
 * "More" from a finished session drawn again from its checkpoint: nothing is
 * left to save (a completed checkpoint has no record waiting); the screen is
 * noted again for the next Back.
 */
export function leaveClosedForMore(
  reference: GuidedReferenceTarget,
  held: GuidedHeldScreen,
  onSummary: boolean,
  store: TabStore | null,
  navigate: (href: string) => void
): void {
  writeLessonReturn(store, held.owner, { href: held.href, conceptId: reference.conceptId });
  writeGuidedHeldScreen(store, onSummary ? { owner: held.owner, href: held.href, sessionId: held.sessionId, kind: "summary" } : held);
  navigate(conceptReferenceHref(reference.conceptId, reference.anchor));
}

const CONTINUES: ReadonlySet<GuidedItem["kind"]> = new Set(["new_word", "fragment", "explanation"]);

function answeredOnScreen(item: GuidedItem | null | undefined): item is Extract<GuidedItem, { kind: "practice" | "cloze" }> {
  return item?.kind === "practice" || item?.kind === "cloze";
}

function secondChanceOf(item: GuidedItem): boolean {
  return item.kind === "practice" && item.attempt > 1;
}

async function saved(move: () => Promise<unknown>): Promise<boolean> {
  try {
    await move();
    return true;
  } catch (error) {
    if (error instanceof GuidedSaveError) return false;
    throw error;
  }
}

export class GuidedLessonController {
  /** The item on the screen; null once the lesson is done (the summary). */
  shown: GuidedItem | null;
  /** The shown practice item or cloze sentence was answered: its verdict, until Continue. */
  answered: { correct: boolean } | null = null;
  /** The answered item came back from "More": the view draws its feedback without asking again. */
  restored = false;
  /** The run of first-try answers before the item on the screen. */
  run = 0;
  private runAfter: number | null = null;
  /** The Continue move being saved, while it is saved: a second tap waits for it. */
  private continuing: Promise<boolean> | null = null;

  private readonly runtime: GuidedRuntime;
  constructor(
    runtime: GuidedRuntime,
    held: GuidedHeldScreen | null = null
  ) {
    this.runtime = runtime;
    this.shown = runtime.item;
    if (held?.kind !== "answered" || held.sessionId !== runtime.sessionId) return;
    // Back from "More" on an answered item: it is the session's last played item, and nothing has moved since.
    const played = runtime.state.session.played;
    const last = played[played.length - 1];
    if (!answeredOnScreen(last) || last.key !== held.itemKey) return;
    this.shown = last;
    this.answered = { correct: held.correct };
    this.restored = true;
    this.run = held.run;
    this.runAfter = guidedRunAfter(held.run, held.correct, secondChanceOf(last));
  }

  get done(): boolean {
    return this.shown === null && this.runtime.done;
  }

  /**
   * Continue: from a screen that asks nothing, save the move; after an
   * answered item, show the session's next item. False when the save failed.
   * One move per screen: a second tap while the move is saving gets the same
   * answer and moves nothing; the screen takes taps again once the move has
   * succeeded or failed.
   */
  async continue(): Promise<boolean> {
    if (this.continuing) return this.continuing;
    const move = (this.continuing = this.moveOn());
    try {
      return await move;
    } finally {
      this.continuing = null;
    }
  }

  private async moveOn(): Promise<boolean> {
    const shown = this.shown;
    if (shown && CONTINUES.has(shown.kind) && this.runtime.item?.key === shown.key) {
      if (!(await saved(() => this.runtime.continue()))) return false;
    }
    this.shown = this.runtime.item;
    if (this.runAfter !== null) this.run = this.runAfter;
    this.runAfter = null;
    this.answered = null;
    this.restored = false;
    return true;
  }

  /** A practice item's or a cloze sentence's answer. False when the save failed and nothing was recorded. */
  async answer(input: GuidedAnswerInput): Promise<boolean> {
    const shown = this.shown;
    if (!(await saved(() => this.runtime.answer(input)))) return false;
    if (answeredOnScreen(shown)) {
      this.answered = { correct: input.correct };
      this.runAfter = guidedRunAfter(this.run, input.correct, secondChanceOf(shown));
    }
    return true;
  }

  /** A card step's answer: saved, then the next item at once. */
  async answerCardStep(correct: boolean): Promise<boolean> {
    if (!(await saved(() => this.runtime.answer({ correct })))) return false;
    this.shown = this.runtime.item;
    return true;
  }

  async showCheckedFeedback(itemKey: string, option: number): Promise<boolean> {
    return saved(() => this.runtime.showCheckedFeedback(itemKey, option));
  }

  async finishCheckedCard(itemKey: string): Promise<boolean> {
    if (!(await saved(() => this.runtime.finishCheckedCard(itemKey)))) return false;
    this.shown = this.runtime.item;
    return true;
  }

  /** A card step's card left the session ("I already know this word", or a report): saved, then the next item at once. */
  async skipCard(): Promise<boolean> {
    if (!(await saved(() => this.runtime.skipCard()))) return false;
    this.shown = this.runtime.item;
    return true;
  }

  /** "I know this" on an explanation card: the point's practice items come next. */
  async knowThis(): Promise<boolean> {
    if (!(await saved(() => this.runtime.knowThis()))) return false;
    this.shown = this.runtime.item;
    return true;
  }

  /**
   * "More": save the place, note the way back (and the screen, when the
   * checkpoint has moved past it), then go to the reference. False, and no
   * navigation, when the save failed, or when the session is finished and a
   * progress record still waits: the learner stays on the unsaved screen.
   */
  async leaveForMore(
    reference: GuidedReferenceTarget,
    sessionHref: string,
    store: TabStore | null,
    navigate: (href: string) => void,
    owner: GuidedOwner
  ): Promise<boolean> {
    // On a point's first explanation card this also records the point as met, so the Grammar route's gate opens.
    // Only for the card on the screen: after a point's last answer the queue is already on the next point's card, which the learner has not seen.
    const onCard = this.shown !== null && this.shown.key === this.runtime.item?.key;
    if (!(await saved(() => (onCard ? this.runtime.saveForMore() : this.runtime.saveBeforeLeaving())))) return false;
    if (this.runtime.done && this.runtime.pendingWrites.length > 0) return false;
    writeLessonReturn(store, owner, { href: sessionHref, conceptId: reference.conceptId });
    const at = { owner, href: sessionHref, sessionId: this.runtime.sessionId };
    if (this.shown === null) {
      writeGuidedHeldScreen(store, { ...at, kind: "summary" });
    } else if (this.answered) {
      writeGuidedHeldScreen(store, { ...at, kind: "answered", itemKey: this.shown.key, correct: this.answered.correct, run: this.run });
    }
    navigate(conceptReferenceHref(reference.conceptId, reference.anchor));
    return true;
  }
}
