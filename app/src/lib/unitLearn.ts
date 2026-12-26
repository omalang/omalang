/**
 * Event-derived pool construction for the virtual `unit:<n>:learn` session.
 * Nids stay identical to their tree-lesson identities, so Learn graduation
 * events feed the same per-(nid, lang) FSRS state as every other session.
 */

import { getEventLanguage, loadAll, type ReviewEvent } from "./events";
import { isReplayableEvent, progressEpoch } from "./scheduler";
import type { LessonMember } from "./content";

export interface UnitLearnSnapshot {
  epoch: string;
  reviewedNids: ReadonlySet<string>;
}

/** Exact "not new" rule: a same-language, post-epoch replayable review. */
export function replayableReviewedNids(
  events: readonly ReviewEvent[],
  language: string,
  epoch: string
): Set<string> {
  const reviewed = new Set<string>();
  for (const event of events) {
    if ((event.lang ?? null) !== language) continue;
    if (event.ts < epoch || !isReplayableEvent(event)) continue;
    reviewed.add(event.concept);
  }
  return reviewed;
}

/** Load one stable event snapshot for Path counts or session composition. */
export async function loadUnitLearnSnapshot(): Promise<UnitLearnSnapshot> {
  const language = getEventLanguage();
  const [events, epoch] = await Promise.all([loadAll(), progressEpoch(language)]);
  return { epoch, reviewedNids: replayableReviewedNids(events, language, epoch) };
}

/** New nids in source order, deduped without sorting. */
export function unitLearnNewNids(
  nids: readonly string[],
  reviewedNids: ReadonlySet<string>
): string[] {
  const seen = new Set<string>();
  const fresh: string[] = [];
  for (const nid of nids) {
    if (seen.has(nid)) continue;
    seen.add(nid);
    if (!reviewedNids.has(nid)) fresh.push(nid);
  }
  return fresh;
}

function seededRandom(seedText: string): () => number {
  let seed = 0x811c9dc5;
  for (let i = 0; i < seedText.length; i++) {
    seed ^= seedText.charCodeAt(i);
    seed = Math.imul(seed, 0x01000193) >>> 0;
  }
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let value = seed;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Stable random draw from every new member in the resolved unit. The seed is
 * supplied by the caller as unit-session id + progress epoch, so rerenders do
 * not reshuffle a live session while a reset naturally produces a fresh draw.
 */
export function buildUnitLearnPool(
  members: readonly LessonMember[],
  reviewedNids: ReadonlySet<string>,
  amount: number,
  seed: string
): LessonMember[] {
  const freshNids = new Set(
    unitLearnNewNids(
      members.map((member) => member.nid),
      reviewedNids
    )
  );
  const fresh = members.filter((member) => freshNids.delete(member.nid));
  const random = seededRandom(seed);
  const shuffled = fresh.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const cap = Number.isFinite(amount) ? Math.max(0, Math.floor(amount)) : 0;
  return shuffled.slice(0, Math.min(cap, shuffled.length));
}
