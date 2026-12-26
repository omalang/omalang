export const REVIEW_RATING_EXPLAINER_KEY =
  "polku-review-rating-explainer-dismissed-v1";

export interface LocalPreferenceStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): unknown;
}

export function reviewRatingExplainerDismissed(
  store: LocalPreferenceStore
): boolean {
  try {
    return store.getItem(REVIEW_RATING_EXPLAINER_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissReviewRatingExplainer(
  store: LocalPreferenceStore
): void {
  try {
    store.setItem(REVIEW_RATING_EXPLAINER_KEY, "1");
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
  }
}
