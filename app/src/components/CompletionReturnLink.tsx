"use client";

import Link from "next/link";
import { useEffect, useRef, type CSSProperties } from "react";

/**
 * Focus the return action so Enter works whatever the destination.
 *
 * FOCUS, NOT A KEY LISTENER. Focusing a real anchor gets Enter *and* Space,
 * screen-reader semantics, and a visible focus ring for free, all from the
 * browser. A document-level keydown handler would get none of that and would
 * fire while some other element held focus — including, mid-session, a cloze
 * answer input, which would submit the session out from under the learner.
 * That failure is structurally impossible here: this component only exists on
 * the completion screen, by which point the answer form is unmounted.
 *
 * NOT ON ARRIVAL: the Enter that cleared
 * the last card used to carry straight on through a focused Return, skipping
 * the summary. Nothing is focused when the screen arrives; the return action
 * takes focus after COMPLETION_FOCUS_DELAY_MS, and only if the learner has not
 * already moved focus themselves.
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
