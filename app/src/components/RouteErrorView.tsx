import Link from "next/link";
import styles from "./RouteError.module.css";

/**
 * Shared calm error surface for the route error boundary and not-found page
 * It says what happened, reassures that on-device
 * progress is untouched, and offers a retry and a way home.
 */
export function RouteErrorView({
  eyebrow,
  title,
  message,
  onRetry,
}: {
  eyebrow: string;
  title: string;
  /** A line under the title, when the title alone doesn't say it. */
  message?: string;
  onRetry?: () => void;
}) {
  return (
    // Column layout: the home link sits under the card. loginPage alone is a
    // row, which squeezed the card at 320px with 200% text.
    <main className={[styles.page, styles.loginPage].join(" ")} style={{ flexDirection: "column" }} data-settled="route-error">
      <section role="alert" className={[styles.accountCard, styles.form].join(" ")}>
        <div className={styles.loginHeader}>
          <p className={styles.eyebrow}>{eyebrow}</p>
          <h1 className={styles.pageTitle}>{title}</h1>
        </div>
        {message ? <p>{message}</p> : null}
        {onRetry ? (
          <button type="button" onClick={onRetry} className={styles.primaryButton}>
            Try again
          </button>
        ) : null}
      </section>
      <Link href="/" className={styles.guestContinue}>
        Go to Home
      </Link>
    </main>
  );
}
