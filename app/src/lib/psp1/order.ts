import { instantMs } from "./eventSchema";
import type { Envelope } from "./envelope";

export type Partition = { identity: string; ctx: string };

export function partitionKey(p: Partition): string {
  return JSON.stringify([p.identity, p.ctx]);
}

export type Stored = { rec: Envelope; identity: string };

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function compareOrder(a: Stored, b: Stored): number {
  const aMs = instantMs(a.rec.ts);
  const bMs = instantMs(b.rec.ts);
  if (aMs === null || bMs === null) {
    const bad = aMs === null ? a.rec.id : b.rec.id;
    throw new TypeError(`Invalid ts on record ${bad}`);
  }
  if (aMs !== bMs) {
    return aMs < bMs ? -1 : 1;
  }
  return (
    compareStrings(a.rec.ts, b.rec.ts) ||
    compareStrings(a.rec.device, b.rec.device) ||
    compareStrings(a.rec.id, b.rec.id) ||
    compareStrings(a.rec.ch, b.rec.ch) ||
    compareStrings(a.rec.ctx, b.rec.ctx) ||
    compareStrings(a.identity, b.identity)
  );
}

function sortStored<T extends Stored>(items: readonly T[]): T[] {
  const sorted = [...items].sort((a, b) => compareOrder(a, b));
  for (let i = 1; i < sorted.length; i++) {
    if (compareOrder(sorted[i - 1], sorted[i]) === 0) {
      throw new TypeError(`Two records with equal order key: ${sorted[i].rec.id}`);
    }
  }
  return sorted;
}

export function sortOrder(items: readonly Stored[]): Stored[] {
  return sortStored(items);
}

export function samePartition(p: Partition, s: Stored): boolean {
  return s.identity === p.identity && s.rec.ctx === p.ctx;
}

export type LibraryEntry = {
  rec: Envelope;
  identity: string;
  state: string;
  text_id: string;
};

export function resolveLibrary(
  p: Partition,
  entries: readonly LibraryEntry[],
): Map<string, { kind: "put"; rec: Envelope } | { kind: "deleted" }> {
  const participating = entries.filter(
    (entry) =>
      entry.state === "validated_replay" &&
      entry.rec.ch === "texts" &&
      samePartition(p, entry) &&
      (entry.rec.kind === "text_put" || entry.rec.kind === "text_tombstone"),
  );
  const sorted = sortStored(participating);
  const library = new Map<
    string,
    { kind: "put"; rec: Envelope } | { kind: "deleted" }
  >();
  for (const entry of sorted) {
    if (entry.rec.kind === "text_put") {
      library.set(entry.text_id, { kind: "put", rec: entry.rec });
    } else {
      library.set(entry.text_id, { kind: "deleted" });
    }
  }
  return library;
}
