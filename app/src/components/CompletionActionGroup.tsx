"use client";

import { useCallback, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { isOpenModalTarget } from "@/lib/hotkeys";
import { isKeyboardNavigationMounted } from "@/lib/keyboardNavigation";

const ACTION_SELECTOR = "a[href], button";

/**
 * Completion actions keep their native tab order. Arrow keys are a small
 * supplement for a one-handed keyboard user, so the candidate list is built
 * from the actions that are currently present and usable on every key press.
 */
export function isCompletionActionEligible(element: HTMLElement): boolean {
  if (
    element.hidden ||
    element.getAttribute("aria-hidden") === "true" ||
    element.getAttribute("aria-disabled") === "true" ||
    element.getAttribute("disabled") !== null ||
    (element as HTMLButtonElement).disabled ||
    element.tabIndex < 0
  ) {
    return false;
  }

  if (element.closest("[hidden], [aria-hidden='true']")) return false;

  if (typeof window !== "undefined") {
    const style = window.getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }

    // The layout check covers display:none/visibility:hidden in browsers
    // without checkVisibility, while leaving ordinary action links usable.
    if (element.getClientRects().length === 0 && element.offsetParent === null) {
      return false;
    }
  }

  return true;
}

export function focusAdjacentCompletionAction(
  current: HTMLElement,
  actions: readonly HTMLElement[],
  delta: -1 | 1,
): boolean {
  const eligible = actions.filter(isCompletionActionEligible);
  const currentIndex = eligible.indexOf(current);
  if (currentIndex < 0 || eligible.length === 0) return false;

  const nextIndex = (currentIndex + delta + eligible.length) % eligible.length;
  // Let the browser keep the newly focused action visible when the completion
  // group is taller than the viewport or text has been enlarged.
  eligible[nextIndex].focus({ preventScroll: false });
  return true;
}

export function CompletionActionGroup({
  children,
  className,
  ariaLabel = "Session completion actions",
}: {
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
}) {
  const groupRef = useRef<HTMLElement>(null);

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (isKeyboardNavigationMounted()) return;
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      isOpenModalTarget(event.nativeEvent)
    ) {
      return;
    }

    const delta =
      event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : event.key === "ArrowRight" || event.key === "ArrowDown"
          ? 1
          : null;
    if (delta === null) return;

    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const action = target.closest<HTMLElement>(ACTION_SELECTOR);
    const group = groupRef.current;
    if (!action || !group || !group.contains(action)) return;

    const actions = Array.from(
      group.querySelectorAll<HTMLElement>(ACTION_SELECTOR),
    );
    if (!focusAdjacentCompletionAction(action, actions, delta)) return;
    event.preventDefault();
  }, []);

  return (
    <nav
      ref={groupRef}
      aria-label={ariaLabel}
      className={className}
      onKeyDown={handleKeyDown}
    >
      {children}
    </nav>
  );
}
