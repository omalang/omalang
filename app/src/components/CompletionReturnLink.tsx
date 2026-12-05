"use client";

import Link from "next/link";
import { useEffect, useRef, type CSSProperties } from "react";

/**
 * The primary action on the completion screen returns to the session's origin. Enter
 * activates the action when available.
 */
export const COMPLETION_FOCUS_DELAY_MS = 1200;

export function focusCompletionCta(
  element: { focus: (options?: FocusOptions) => void } | null | undefined
): void {
  // preventScroll: the completion screen is already centred in the viewport.
  // Letting focus drive a scroll would yank the page just as the summary
  // appears, which reads as a glitch.
  element?.focus({ preventScroll: true });
}

export function CompletionReturnLink({
  href,
  label,
  className,
  style,
}: {
  href: string;
  label: string;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLAnchorElement>(null);

  // Mount only. NOT on every render: SessionCompletionActions resolves its
  // remaining-count asynchronously and re-renders with additional actions, and
  // re-focusing then would snatch focus back from a learner who had already
  // tabbed to "Continue reviewing". After the calm-pace delay, and only while
  // nothing else holds focus.
  useEffect(() => {
    const timer = setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body) focusCompletionCta(ref.current);
    }, COMPLETION_FOCUS_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <Link
      ref={ref}
      href={href}
      // Marks which action is the focus target, so tests can assert that the
      // RETURN action is chosen for every origin without matching on copy.
      data-completion-cta="true"
      className={className}
      style={style}
    >
      {label}
    </Link>
  );
}
