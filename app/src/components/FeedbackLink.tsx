import { feedbackMailto, type FeedbackLook, type FeedbackRoute } from "@/lib/feedback";
import { resolveFeedbackEmail } from "@/lib/product";
import styles from "./ForestSettings.module.css";
import lk from "./LakelandSettings.module.css";

export interface FeedbackLinkProps {
  /** PRODUCT.feedbackEmail. Absent or invalid: nothing renders. */
  readonly email: string | null | undefined;
  /** buildLabel(). */
  readonly build: string;
  readonly language: string | null;
  /** PRODUCT.languageAllowlist. */
  readonly languages: readonly string[];
  readonly look: FeedbackLook;
  readonly route: FeedbackRoute;
}

const NOTE =
  "The email starts with your build, course language, look and screen, so we can find the problem. You can delete those lines.";

/**
 * "Send feedback" (TB2): a mail link and the address as text, for a tester
 * without a mail app. Pure: every fact it adds comes from its props, and the
 * mail itself is built by feedbackMailto (lib/feedback.ts).
 */
export function FeedbackLink({ email, build, language, languages, look, route }: FeedbackLinkProps) {
  const address = resolveFeedbackEmail(email);
  const href = address ? feedbackMailto({ to: address, build, language, languages, look, route }) : null;
  if (!address || !href) return null;

  if (look === "lakeland") {
    return (
      <div className={`${lk.setting} ${lk.stacked}`} data-feedback-link="lakeland">
        <span className={lk.label}>Feedback</span>
        <a href={href} className={lk.textAction}>Send feedback</a>
        <p className={lk.note}>
          No mail app? Write to <span className={lk.code}>{address}</span>.
        </p>
        <p className={lk.note}>{NOTE}</p>
      </div>
    );
  }

  return (
    <div data-feedback-link="forest">
      <a href={href} className={styles.linkRow}>
        <span className="text-sm font-bold text-(--color-text)">Send feedback</span>
        <span aria-hidden className="text-(--color-text-faint)">▸</span>
      </a>
      <p className={styles.description}>
        No mail app? Write to <span className="font-bold text-(--color-text)">{address}</span>.
      </p>
      <p className={styles.description}>{NOTE}</p>
    </div>
  );
}
