import type { SnapshotFor } from "./exerciseCheckpoint";
import { isUsageNoteTarget } from "./hotkeys";

/**
 * A correct draft can pass without Enter. The answer stays until Continue except in Quick review.
 *
 * The moment the draft is correct, it is graded exactly as Check would grade
 * it — one submission, the same result — so the recorded attempt cannot tell
 * the two apart. A wrong draft is never graded while typing; only Check (or
 * Enter) submits a miss.
 */

type TypedSnapshot = SnapshotFor<"typed">;

/** Check's own verdict for a draft (lib/answerCheck's checkTypedAnswer,
 *  bound to the word, its synonyms and optional marker). */
export type TypedAnswerMatch = (value: string, caseInsensitive: boolean) => boolean;

/** Quiet time after the last matching keystroke before auto-accept (595). */
export const AUTO_ACCEPT_QUIET_MS = 100;

/** Callers show the mark when this grace ends, without another mark beat. */
export function createAutoAcceptGrace({
  quietMs,
  onAccept,
}: {
  quietMs: number;
  onAccept: (value: string) => void;
}): {
  input: (value: string, matches: boolean) => void;
  compositionStart: () => void;
  compositionEnd: (value: string, matches: boolean) => void;
  cancel: () => void;
  dispose: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let composing = false;
  let disposed = false;

  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const input = (value: string, matches: boolean): void => {
    cancel();
    if (disposed || composing || !matches) return;
    timer = setTimeout(() => {
      timer = null;
      onAccept(value);
    }, quietMs);
  };

  return {
    input,
    compositionStart(): void {
      composing = true;
      cancel();
    },
    compositionEnd(value: string, matches: boolean): void {
      composing = false;
      input(value, matches);
    },
    cancel,
    dispose(): void {
      disposed = true;
      cancel();
    },
  };
}

const MAX_TYPED_LENGTH = 4096;

function boundedResponseMs(ms: number): number {
  return Math.max(0, Math.min(600_000, ms));
}

/** Grade the snapshot as it stands. `submitted` counts one submission. */
function graded(
  draft: TypedSnapshot,
  correct: boolean,
  responseMs: () => number,
  submitted: boolean
): TypedSnapshot {
  const typedSubmissions = draft.typedSubmissions + (submitted ? 1 : 0);
  return {
    ...draft,
    typedSubmissions,
    result: {
      correct,
      hintUsed: draft.hintUsed,
      typedSubmissions,
      responseMs: boundedResponseMs(responseMs()),
    },
  };
}

/** Check or Enter: one submission, right or wrong. */
export function checkTypedSnapshot(
  previous: TypedSnapshot, matches: TypedAnswerMatch, responseMs: () => number, softMiss?: TypedAnswerMatch
): TypedSnapshot {
  if (previous.result) return previous;
  const correct = matches(previous.value, previous.caseInsensitive);
  const assisted = correct && softMiss?.(previous.value, previous.caseInsensitive) === true;
  return graded(assisted ? { ...previous, hintUsed: true } : previous, correct, responseMs, true);
}

/** A draft that now matches, submitted as Check would submit it; anything
 *  else stays a draft (never a miss while typing). */
function acceptIfMatching(
  draft: TypedSnapshot,
  matches: TypedAnswerMatch,
  responseMs: () => number
): TypedSnapshot {
  return matches(draft.value, draft.caseInsensitive)
    ? checkTypedSnapshot(draft, matches, responseMs)
    : draft;
}

/** A keystroke (or paste): the new draft, accepted the moment it matches. */
export function typeIntoSnapshot(
  previous: TypedSnapshot,
  value: string,
  matches: TypedAnswerMatch,
  responseMs: () => number
): TypedSnapshot {
  if (previous.result) return previous;
  return acceptIfMatching(
    { ...previous, value: value.slice(0, MAX_TYPED_LENGTH) },
    matches,
    responseMs
  );
}

export const MAX_HINT_LETTERS = 2;

/** Either letter carries the same assisted credit. Only an explicit reveal gives up. */
export function hintTypedSnapshot(
  previous: TypedSnapshot,
  lettersGiven: number,
  hintedValue: (value: string, caseInsensitive: boolean) => string,
  matches: TypedAnswerMatch,
  responseMs: () => number
): TypedSnapshot {
  if (previous.result || lettersGiven >= MAX_HINT_LETTERS) return previous;
  return acceptIfMatching(
    {
      ...previous,
      hintUsed: true,
      value: hintedValue(previous.value, previous.caseInsensitive).slice(0, MAX_TYPED_LENGTH),
    },
    matches,
    responseMs
  );
}

/**
 * The Enter or Space pressed with the last letter. It was meant as Check,
 * which the match already did; without this it would land on the Continue
 * that just took focus and skip the resting answer. Only Enter or Space
 * keydowns inside this short window after an auto-accept are held; after it,
 * Enter or Space continues as usual.
 */
export const AUTO_ACCEPT_ENTER_GRACE_MS = 300;

/** Enter or Space inside the short window after an auto-accept. */
export function isEnterWithinGrace(
  event: { key: string },
  acceptedAt: number,
  now: number
): boolean {
  return (event.key === "Enter" || event.key === " ") && now - acceptedAt >= 0 && now - acceptedAt < AUTO_ACCEPT_ENTER_GRACE_MS;
}

/**
 * Hold Enter or Space for the full grace window after an auto-accept.
 * The returned disposer does not end the guard early: calling it before the
 * deadline does nothing. The listener is removed only by its own
 * `setTimeout(…, AUTO_ACCEPT_ENTER_GRACE_MS)`. An advance before 300 ms (a
 * Space skip, a held Continue, Quick review's 250 ms) must not hand the
 * guarded keys to the next step. Two guards armed in a row each run to their
 * own deadline.
 */
export function holdEnterAfterAutoAccept(
  target: Pick<Window, "addEventListener" | "removeEventListener">,
  now: () => number = () => performance.now()
): () => void {
  const acceptedAt = now();
  const onKeyDown = (event: KeyboardEvent) => {
    if (isUsageNoteTarget(event.target) || !isEnterWithinGrace(event, acceptedAt, now())) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  target.addEventListener("keydown", onKeyDown, true);
  setTimeout(() => {
    target.removeEventListener("keydown", onKeyDown, true);
  }, AUTO_ACCEPT_ENTER_GRACE_MS);
  return () => {
    // Before the deadline this does nothing; the timer removes the listener.
  };
}

export function revealTypedSnapshot(previous: TypedSnapshot, responseMs: () => number): TypedSnapshot {
  if (previous.result || !previous.hintUsed) return previous;
  return graded(previous, false, responseMs, false);
}
