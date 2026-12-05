import type { CheckpointEnvelope } from "./checkpointIdentity";
import { CheckpointStoreError } from "./checkpointStore";

/**
 * Advancing a session before its write lands (perceived speed: the next card
 * comes up on the tap; the checkpoint write, the event-log reads and the
 * derived-state rebuild finish behind it).
 *
 * The runtimes stay the only writer. A tap is applied twice, from the same
 * pure builder: at once to a projection the learner sees, and later, in
 * order, by the queued write. The builder makes random choices (which card is
 * next), so the projection records its draws and the write replays them: the
 * card on screen is the card that is saved.
 */

/**
 * Resolves once what the tap brought has arrived: the next card has painted
 * and the animations it started (its entry, --lk-dur-step-in) have finished, a
 * frame later. The queued write of an advance waits here, so neither the
 * tap's task nor the arrival shares the main thread with the write's
 * synchronous part (the event-log read, the baselines rebuilt over it): a
 * task between the first frame and the next holds back the entry's start. A
 * hidden page draws no frames, so a timer caps the wait; with no frames at
 * all (tests, a worker) it resolves at once.
 */
export function afterArrival(capMs = 400): Promise<void> {
  if (typeof requestAnimationFrame !== "function" || typeof document === "undefined") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(cap);
      resolve();
    };
    const cap = setTimeout(finish, capMs);
    // After a frame, not in it: the frame's style has made the entry's animation.
    const afterFrame = (then: () => void) => requestAnimationFrame(() => setTimeout(then, 0));
    afterFrame(() => {
      const arriving = (document.getAnimations?.() ?? []).filter((animation) =>
        (animation.playState === "running" || animation.pending) &&
        Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)));
      void Promise.allSettled(arriving.map((animation) => animation.finished))
        .then(() => afterFrame(finish));
    });
  });
}

/** A random source that remembers what it returned. */
export function recordingRandom(): { random: () => number; draws: number[] } {
  const draws: number[] = [];
  return {
    draws,
    random: () => {
      const value = Math.random();
      draws.push(value);
      return value;
    },
  };
}

/** Replays recorded draws in order; anything beyond them is fresh. */
export function replayRandom(draws: readonly number[]): () => number {
  let next = 0;
  return () => (next < draws.length ? draws[next++] : Math.random());
}

/**
 * A write that was queued behind one that failed: it did not run. The failed
 * write owns the visible error and its Retry; this one only says the screen
 * has to go back to what is saved.
 */
export class QueuedBehindFailedWriteError extends CheckpointStoreError {
  constructor(current?: CheckpointEnvelope) {
    super(
      "identity-conflict",
      "A previous checkpoint write still needs Retry or Exit",
      current,
    );
    this.name = "QueuedBehindFailedWriteError";
  }
}

/** The result of asking a runtime to advance ahead of its write. */
export interface OptimisticAdvance<State, Result = State> {
  /**
   * What to show now, or null when the write has to land first (the session
   * ends with this step, something else is being written, or the projection
   * could not be built): then `committed` is the ordinary awaited write.
   */
  preview: State | null;
  /** Settles when the write has landed; rejects as the awaited write would. */
  committed: Promise<Result>;
}

/** The bookkeeping a runtime keeps for what the learner is ahead of the store. */
export class AheadTracker<State> {
  private projection: State | null = null;
  private ahead = 0;
  private structural = 0;

  /** The state the next tap builds on: what is shown, else what is saved. */
  base(saved: () => State): State {
    return this.projection ?? saved();
  }

  /** Projections are valid only while nothing but advances is in flight. */
  get canProject(): boolean {
    return this.structural === 0;
  }

  /** Writes advanced ahead of the store that have not landed. */
  get pending(): number {
    return this.ahead;
  }

  begin(projection: State): void {
    this.projection = projection;
    this.ahead += 1;
  }

  /** The write that began `begin` has settled (landed or failed). */
  end(failed: boolean): void {
    this.ahead = Math.max(0, this.ahead - 1);
    if (failed || this.ahead === 0) this.projection = null;
  }

  /** An ordinary awaited write (known, report, undo, the last step). */
  async structuralWrite<T>(run: () => Promise<T>): Promise<T> {
    this.structural += 1;
    try {
      return await run();
    } finally {
      this.structural -= 1;
    }
  }
}
