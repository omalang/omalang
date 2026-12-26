export type PracticeMode = "review" | "learn";
/** Learn mixes about one new item per two reviews. */
export const LEARN_NEW_SHARE = { new: 1, per: 3 } as const;
/** Review serves only due sentences already practised. Learn introduces new sentences. */
export const REVIEW_DUE_ONLY = true;
export function parsePracticeMode(value: string | null | undefined): PracticeMode | undefined {
  return value === "review" || value === "learn" ? value : undefined;
}
/** Serve index i (0-based) is a new-item slot when the whole part of (i+1)·share grows. */
export function preferNewAt(i: number, share: { new: number; per: number } = LEARN_NEW_SHARE): boolean {
  return Math.floor(((i + 1) * share.new) / share.per) > Math.floor((i * share.new) / share.per);
}
/** `answered`: occurrences answered on this page visit. */
export function selectionFlags(mode: PracticeMode | undefined, answered: number): { preferNew: boolean; dueOnly: boolean } {
  if (mode === "learn") return { preferNew: preferNewAt(answered), dueOnly: false };
  if (mode === "review") return { preferNew: false, dueOnly: REVIEW_DUE_ONLY };
  return { preferNew: false, dueOnly: false };
}
