import {
  appendLocalEvent,
  getDeviceId,
  loadAllRaw,
  type PedagogyJudgmentEvent,
} from "./events";
import { ulid } from "./ulid";

export type PedagogyJudgmentInput = Omit<
  PedagogyJudgmentEvent,
  "id" | "device" | "ts" | "type" | "synced"
>;

function validText(value: string, max = 256): boolean {
  return value.trim() !== "" && new TextEncoder().encode(value).byteLength <= max;
}

export function validatePedagogyJudgmentInput(
  input: PedagogyJudgmentInput
): void {
  const uniqueNids = new Set(input.nids);
  const skipped = input.skipped === true;
  const expectedSize = input.format === "pairwise-v1" ? 2 : 5;
  if (
    !validText(input.setId) ||
    !validText(input.seed) ||
    input.nids.length !== expectedSize ||
    uniqueNids.size !== expectedSize ||
    input.nids.some((nid) => !validText(nid)) ||
    (!skipped &&
      (!input.firstNid ||
        !input.lastNid ||
        input.firstNid === input.lastNid ||
        !uniqueNids.has(input.firstNid) ||
        !uniqueNids.has(input.lastNid))) ||
    (skipped &&
      ((input.firstNid !== undefined && !uniqueNids.has(input.firstNid)) ||
        (input.lastNid !== undefined && !uniqueNids.has(input.lastNid))))
  ) {
    throw new Error("Invalid pedagogy judgment");
  }
}

/** Append through the same versioned store and snapshot used by reviews and reports. */
export async function appendPedagogyJudgment(
  input: PedagogyJudgmentInput
): Promise<PedagogyJudgmentEvent> {
  validatePedagogyJudgmentInput(input);
  const event: PedagogyJudgmentEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: new Date().toISOString(),
    type: "pedagogy_judgment",
    ...input,
    synced: false,
  };
  await appendLocalEvent(event);
  return event;
}

export async function loadPedagogyJudgments(): Promise<PedagogyJudgmentEvent[]> {
  return (await loadAllRaw()).filter(
    (event): event is PedagogyJudgmentEvent =>
      event.type === "pedagogy_judgment"
  );
}

/**
 * Undo is an append-only tombstone. Keeping the original event and its
 * cancellation sync-safe avoids a race with the background push.
 */
export async function undoPedagogyJudgment(
  eventId: string
): Promise<boolean> {
  const original = (await loadPedagogyJudgments()).find(
    (event) => event.id === eventId && !event.skipped
  );
  if (!original) return false;
  await appendPedagogyJudgment({
    format: original.format,
    setId: original.setId,
    nids: original.nids,
    firstNid: original.firstNid,
    lastNid: original.lastNid,
    skipped: true,
    isRepeat: original.isRepeat,
    seed: original.seed,
  });
  return true;
}

/** Undo tombstones remove only the latest matching judgment. Deliberate repeat
 * judgments remain in clean exports because they measure rater reliability. */
export function effectivePedagogyJudgments(
  events: readonly PedagogyJudgmentEvent[]
): PedagogyJudgmentEvent[] {
  const effective: PedagogyJudgmentEvent[] = [];
  for (const event of events) {
    if (event.skipped) {
      if (event.firstNid && event.lastNid) {
        for (let index = effective.length - 1; index >= 0; index -= 1) {
          const candidate = effective[index];
          if (candidate.seed === event.seed && candidate.setId === event.setId) {
            effective.splice(index, 1);
            break;
          }
        }
      }
      continue;
    }
    if (event.firstNid && event.lastNid) effective.push(event);
  }
  return effective;
}
