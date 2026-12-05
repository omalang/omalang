import { buildReviewEvent } from "./events";
import type { ReviewEvent } from "./events";

export function buildExitMissEvent(nid: string): ReviewEvent {
  return buildReviewEvent({ concept: nid, mode: "typed", rating: 1 });
}
