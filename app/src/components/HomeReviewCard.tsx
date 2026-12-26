import type { ReviewCount } from "@/lib/content";
import styles from "@/app/Home.module.css";
import { ReviewCountSelector, reviewSessionSize } from "./ReviewCountSelector";
import { reviewWhen } from "./CompletionTrail";

interface HomeReviewCardProps {
  totalDue: number;
  /** When the next review falls due (ms epoch), for the caught-up state. */
  nextReviewAt?: number | null;
  reviewCount: ReviewCount;
  onReview: () => void;
  onReviewCountChange: (next: ReviewCount) => void;
}

/** Home's always-visible, FSRS-respecting Review destination. */
export function HomeReviewCard({
  totalDue,
  nextReviewAt = null,
  reviewCount,
  onReview,
  onReviewCountChange,
}: HomeReviewCardProps) {
  const hasReviews = totalDue > 0;
  // Caught up (elevate): say so warmly and say when, instead of a disabled
  // button and a session-size picker for a session that cannot start.
  if (!hasReviews) {
    return (
      <section aria-labelledby="home-reviews-title" className={`nature-card ${styles.card} ${styles.reviewCard} ${styles.caughtUp}`}>
        <span aria-hidden className={styles.reviewIcon}>✓</span>
        <p id="home-reviews-title" className={`${styles.eyebrow} ${styles.reviewEyebrow}`}>Review</p>
        <h2 className={styles.reviewTitle}>All caught up</h2>
        <p className={styles.reviewDescription}>
          {nextReviewAt ? "Next review " + reviewWhen(nextReviewAt - Date.now()) + "." : "No reviews scheduled."}
        </p>
        <div className={styles.reviewControls}>
          <ReviewCountSelector value={reviewCount} onChange={onReviewCountChange} />
        </div>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="home-reviews-title"
      className={`nature-card ${styles.card} ${styles.reviewCard}`}
    >
      <span aria-hidden className={styles.reviewIcon}>↻</span>
      <p
        id="home-reviews-title"
        className={`${styles.eyebrow} ${styles.reviewEyebrow}`}
      >
        Review
      </p>
      <h2 className={styles.reviewTitle}>
        {hasReviews ? `${totalDue} reviews due` : "No reviews due"}
      </h2>
      <button
        type="button"
        aria-label="Start review"
        onClick={onReview}
        disabled={!hasReviews}
        className={styles.reviewAction}
      >
        {hasReviews ? `Review ${reviewSessionSize(reviewCount, totalDue)}` : "Review when due"}
      </button>
      <div className={styles.reviewControls}>
        <ReviewCountSelector
          value={reviewCount}
          onChange={onReviewCountChange}
        />
      </div>
    </section>
  );
}
