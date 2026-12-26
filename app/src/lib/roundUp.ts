export interface RoundUpOffer {
  readonly standardSize: number;
  readonly roundUpTo: number;
  readonly remaining: 1 | 2;
  readonly groupLabel: "lesson" | "review group";
}

/**
 * Offer a slightly larger session only when the standard batch would strand
 * one or two cards. `groupSize` must already reflect the real boundary:
 * one lesson for learning, or the complete due set for review.
 */
export function getRoundUpOffer(
  standardSize: number,
  groupSize: number,
  groupLabel: RoundUpOffer["groupLabel"]
): RoundUpOffer | null {
  const remaining = groupSize - standardSize;
  if (remaining !== 1 && remaining !== 2) return null;
  return {
    standardSize,
    roundUpTo: groupSize,
    remaining,
    groupLabel,
  };
}
