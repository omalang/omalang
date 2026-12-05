/**
 * Pure state-machine logic for the term-based Learn gauntlet. Kept separate from
 * the React component so the sequencing rules are unit-reasonable and don't
 * get tangled with rendering.
 *
 * Per new term in a Learn session, FIVE touch points, in this order:
 *  1. FLIP_FWD — target shown, tap to reveal English (full card anatomy).
 *  "Known" is available here only; taking it retires the term
 *  immediately with no gauntlet and no graduation event.
 *  2. FLIP_BACK — English shown, tap to reveal the target-side anatomy.
 *  3. MC_FWD — target shown, pick the English gloss among 4.
 *  4. MC_BACK — English shown, pick the target form among 4.
 *  5. TYPED — always LAST. English gloss shown, type the target.
 *  Passing graduates the term.
 * (The old single "intro" step became the two flip steps; the old
 * alternating `mcForward` flag is gone — direction is explicit in the kind.)
 *
 * INTERLEAVING: the next step shown is picked at
 * RANDOM from the live queue — not FIFO — but never the same term twice in a
 * row while more than one term is live (each term has exactly one live step
 * at a time, so "live terms" == queue entries). See `pickNextIndex`.
 *
 * A wrong MC or typed answer RE-QUEUES that step to run again later in the
 * session — the term is not graduated until typed eventually passes. This
 * module models that as one session-wide pool of `GauntletStep` entries
 * across all terms: resolving a step either (a) advances that term to its
 * next step (success) or (b) re-appends the SAME step (failure), and bumps
 * that term's miss counter. (With random selection the queue is really an
 * unordered pool; entries are still appended at the back for determinism in
 * tests, but position no longer implies "next".)
 *
 * Once a term's typed step succeeds, the term graduates: exactly one
 * evidence-only learning-step event should be appended (by the caller, via
 * events.ts/appendReview) with rating derived from `gradeForMisses` below.
 * It anchors the 8-hour first review but never initializes FSRS itself.
 * A hint used on the typed step counts as one miss toward that rating —
 * the CALLER adds it (see GauntletCard's typed wrapper), since hint state
 * lives per-appearance in the UI, not in this machine.
 */

export type GauntletStepKind =
  | "flip_fwd"
  | "flip_back"
  | "mc_fwd"
  | "mc_back"
  | "typed";

/** Canonical per-term step order — also drives the 5 progress dots. */
export const STEP_SEQUENCE: readonly GauntletStepKind[] = [
  "flip_fwd",
  "flip_back",
  "mc_fwd",
  "mc_back",
  "typed",
];

/** One canonical sequence, filtered only when a session is constructed. */
export function gauntletStepSequence(
  typingEnabled: boolean
): readonly GauntletStepKind[] {
  return typingEnabled
    ? STEP_SEQUENCE
    : STEP_SEQUENCE.filter((kind) => kind !== "typed");
}

export const GAUNTLET_STEP_LABELS: Readonly<
  Record<GauntletStepKind, string>
> = {
  flip_fwd: "See it",
  flip_back: "Recall it",
  mc_fwd: "Choose the meaning",
  mc_back: "Choose the word",
  typed: "Type it",
};

export function gauntletStepAnnouncement(
  kind: GauntletStepKind,
  sequence: readonly GauntletStepKind[] = STEP_SEQUENCE,
  labels: Readonly<Record<GauntletStepKind, string>> = GAUNTLET_STEP_LABELS
): string {
  const position = sequence.indexOf(kind) + 1;
  return `Step ${position} of ${sequence.length} · ${labels[kind]}`;
}

/** One entry in the session-wide step pool. */
export interface GauntletStep {
  /** Index into the session's term list. */
  termIndex: number;
  kind: GauntletStepKind;
}

/** Per-term gauntlet progress, tracked alongside the queue. */
export interface TermProgress {
  termIndex: number;
  /** Steps completed so far (for the progress dots — 5 per term). */
  completed: GauntletStepKind[];
  /** Total wrong answers across mc + typed attempts for this term. Drives
   *  the graduation rating (0 miss -> Easy, 1 -> Good, 2+ -> Hard). */
  misses: number;
  /** True once typed has passed and the graduation event has been fired. */
  graduated: boolean;
  /** True if the term was dismissed via "Known" on the flip_fwd step (skips
   *  the rest of the gauntlet entirely; not "graduated" in the FSRS sense —
   *  caller fires a mark_known event instead, same as the existing flow). */
  knownSkipped: boolean;
}

/**
 * The steps a term has behind it when a grammar bite's new-word screen
 * already showed its front, back and sound (grammar unification, VOCAB.md
 * r3 §3): the two flip steps. Such a term starts the session at the first
 * choice step. It is learned exactly as every term is: when its last step
 * passes. "Known" lives on flip_fwd only, so an introduced term does not
 * offer it here; the new-word screen is where the learner meets the card.
 */
export const INTRODUCED_STEPS: readonly GauntletStepKind[] = ["flip_fwd", "flip_back"];

export function initTermProgress(termIndex: number, introduced = false): TermProgress {
  return {
    termIndex,
    completed: introduced ? [...INTRODUCED_STEPS] : [],
    misses: 0,
    graduated: false,
    knownSkipped: false,
  };
}

/** Build the initial session-wide step queue: one step per term, 'flip_fwd',
 *  or 'mc_fwd' for a term in `introduced` (see INTRODUCED_STEPS).
 *  Later steps are enqueued as each term advances (see `advance`), not
 *  upfront — "re-queue later in the session" stays "push into this same
 *  pool", and each term always has exactly one live entry. */
export function initQueue(
  termCount: number,
  introduced: ReadonlySet<number> = new Set()
): GauntletStep[] {
  const queue: GauntletStep[] = [];
  for (let i = 0; i < termCount; i++) {
    queue.push({ termIndex: i, kind: introduced.has(i) ? "mc_fwd" : "flip_fwd" });
  }
  return queue;
}

/** The step kind that follows `kind` in the per-term sequence, or null after
 *  typed (graduation). */
function nextKind(
  kind: GauntletStepKind,
  sequence: readonly GauntletStepKind[]
): GauntletStepKind | null {
  const i = sequence.indexOf(kind);
  return i >= 0 && i + 1 < sequence.length ? sequence[i + 1] : null;
}

/** FSRS rating to seed on graduation, from total misses across the gauntlet
 *  (owner's spec: 0 miss -> Easy(4), 1 miss -> Good(3), 2+ misses -> Hard(2);
 *  a typed-step hint counts as one miss, added by the caller). Note "Again"
 *  is never produced by graduation — a term that can't pass typed simply
 *  keeps re-queuing, it doesn't graduate with a failing grade. */
export function gradeForMisses(misses: number): 2 | 3 | 4 {
  if (misses <= 0) return 4;
  if (misses === 1) return 3;
  return 2;
}

/**
 * Pick which queue entry runs next. Uniform random over the live pool, except the term that
 * just ran (`lastTermIndex`) is excluded whenever at least one OTHER term is
 * live — never the same term twice in a row unless it's the only one left.
 * Returns -1 on an empty queue.
 */
export function pickNextIndex(
  queue: GauntletStep[],
  lastTermIndex: number | null,
  random: () => number = Math.random
): number {
  if (queue.length === 0) return -1;
  const eligible: number[] = [];
  for (let i = 0; i < queue.length; i++) {
    if (lastTermIndex === null || queue[i].termIndex !== lastTermIndex) {
      eligible.push(i);
    }
  }
  const pool = eligible.length > 0 ? eligible : queue.map((_, i) => i);
  return pool[Math.floor(random() * pool.length)];
}

/**
 * Advance the gauntlet after resolving the step at `index`. Returns the
 * updated queue (with the just-processed entry removed, and — on success —
 * the term's next step appended if there is one) and the updated
 * TermProgress for the affected term.
 *
 * Sequencing on success: flip_fwd -> flip_back -> mc_fwd -> mc_back ->
 * typed -> (graduate). Flip steps have no pass/fail (`correct` is ignored;
 * they always advance and log nothing). On mc/typed failure the SAME step
 * kind is re-appended (it'll come up later at random) and `misses`
 * increments.
 */
export function advance(
  queue: GauntletStep[],
  index: number,
  progress: TermProgress,
  correct: boolean,
  sequence: readonly GauntletStepKind[] = STEP_SEQUENCE
): { queue: GauntletStep[]; progress: TermProgress } {
  const step = queue[index];
  const rest = queue.filter((_, i) => i !== index);

  const isFlip = step.kind === "flip_fwd" || step.kind === "flip_back";
  if (!isFlip && !correct) {
    const nextProgress: TermProgress = { ...progress, misses: progress.misses + 1 };
    // Re-queue the exact same step kind (direction is explicit
    // in the kind now, so a retried mc_fwd stays mc_fwd — the retry lands at
    // a random later point via pickNextIndex, not immediately).
    const nextQueue = [...rest, { termIndex: step.termIndex, kind: step.kind }];
    return { queue: nextQueue, progress: nextProgress };
  }

  // Flip (always advances) or correct mc/typed.
  const nextProgress: TermProgress = {
    ...progress,
    completed: [...progress.completed, step.kind],
  };
  const following = nextKind(step.kind, sequence);
  if (following === null) {
    // typed passed -> graduate, nothing more enqueued for this term.
    return { queue: rest, progress: { ...nextProgress, graduated: true } };
  }
  const nextQueue = [...rest, { termIndex: step.termIndex, kind: following }];
  return { queue: nextQueue, progress: nextProgress };
}

/** Mark a term known from its flip_fwd step (or retire it after an error
 *  report from ANY step): removes that term's live entry at `index` — each
 *  term only ever has one live entry — and flags it knownSkipped. */
export function markKnown(
  queue: GauntletStep[],
  index: number,
  progress: TermProgress
): { queue: GauntletStep[]; progress: TermProgress } {
  const rest = queue.filter((_, i) => i !== index);
  return {
    queue: rest,
    progress: { ...progress, knownSkipped: true },
  };
}
