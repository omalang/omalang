import type { AnyEvent, ProgressResetEvent } from "./events";
import { PROGRESS_EPOCH_FLOOR, PROGRESS_EVENT_TYPES, resetEpochFor } from "./progressBoundary";

/**
 * A guest's records as the account gets them: what counts for the guest moves; what the guest's reset
 * doesn't count stays behind, and so does the reset, which in the account would also hide what came from
 * another device. Afterwards the records look as if the guest had started on the day of the reset and
 * never reset anything. `resets` are all the guest's resets; `events` may be only a part of the guest's log.
 */
export function eventsForAccount(events: readonly AnyEvent[], resets: readonly ProgressResetEvent[]): AnyEvent[] {
  const moved: AnyEvent[] = [];
  for (const event of events) {
    if (event.type === "progress_reset") continue;
    const lang = ("lang" in event ? event.lang : undefined) ?? "";
    const epoch = resetEpochFor(resets, lang);
    if (epoch === PROGRESS_EPOCH_FLOOR || PROGRESS_EVENT_TYPES[event.type] !== true) {
      moved.push(event);
      continue;
    }
    if (event.ts < epoch) continue;
    if (
      event.type !== "checkpoint_reached" && event.type !== "checkpoint_seen" &&
      event.type !== "checkpoint_words" && event.type !== "checkpoint_sentences"
    ) {
      moved.push(event);
      continue;
    }
    // A goal carries its reset's date; one of an older reset didn't count.
    const prefix = `${lang}|${epoch}|`;
    if (!event.lake_key.startsWith(prefix)) continue;
    const lake_key = `${lang}|${PROGRESS_EPOCH_FLOOR}|${event.lake_key.slice(prefix.length)}`;
    moved.push(event.type === "checkpoint_reached"
      ? { ...event, lake_key, reset_epoch: PROGRESS_EPOCH_FLOOR }
      : { ...event, lake_key });
  }
  return moved;
}
