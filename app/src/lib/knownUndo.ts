import { focusPrompt } from "./announce";
import { appendMarkUnknown, type MarkKnownEvent } from "./events";
import { invalidate } from "./scheduler";

/** A durable session's own Undo of "Already knew": true when the session
 *  committed the compensating event, false once it has finished. */
export type CommitUndoKnown = (event: MarkKnownEvent) => Promise<boolean>;

/**
 * Undo appends a mark_unknown event. Inside a durable session the session's own transition
 * commits the event and brings the word back. Outside a session, or once it has finished, the event is
 * appended directly, in the marked event's language.
 */
export async function undoKnownMark(event: MarkKnownEvent, commitUndoKnown?: CommitUndoKnown): Promise<void> {
  try {
    if (commitUndoKnown) {
      try {
        if (await commitUndoKnown(event)) return;
      } catch {
        // The session already exposed Retry/Exit and holds the operation.
        return;
      }
    }
    await appendMarkUnknown({ concept: event.concept, lang: event.lang });
    invalidate();
  } finally {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(focusPrompt);
  }
}
