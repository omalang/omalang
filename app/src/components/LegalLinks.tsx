import Link from "next/link";

/**
 * The links to the privacy notice and the terms of use (AP-4): on /login in
 * every state (sign-in, sign-up, sign-up closed, sign-in not configured) and
 * at the foot of Settings. The placing component gives the look.
 */
export function LegalLinks({ className, linkClassName }: { className?: string; linkClassName?: string }) {
  return (
    <nav aria-label="Privacy and terms" data-legal-links="" className={className}>
      <Link href="/privacy" prefetch={false} className={linkClassName}>
        Privacy notice
      </Link>
      <Link href="/terms" prefetch={false} className={linkClassName}>
        Terms of use
      </Link>
    </nav>
  );
}
