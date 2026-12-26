"use client";

import { useEffect } from "react";

/** The one always-mounted polite live region (AppShell renders it). Screen
 *  readers ignore live regions that are inserted already filled, so feedback
 *  is written here instead of into a freshly mounted region. */
export const ANNOUNCER_ID = "polku-announcer";

export const ANNOUNCE_DELAY_MS = 60;

export function announce(message: string): void {
  if (typeof document === "undefined") return;
  const region = document.getElementById(ANNOUNCER_ID);
  if (!region) return;
  const text = message.replace(/\s+/g, " ").trim();
  // Clear first so an identical message is announced again.
  region.textContent = "";
  window.setTimeout(() => {
    region.textContent = text;
  }, ANNOUNCE_DELAY_MS);
}

/** Focus the card's prompt heading, only when focus has fallen to the page. */
export function focusPrompt(): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (active && active !== document.body) return;
  const prompt = document.querySelector<HTMLElement>("main h2");
  if (!prompt) return;
  if (!prompt.hasAttribute("tabindex")) prompt.setAttribute("tabindex", "-1");
  prompt.focus({ preventScroll: true });
}

/**
 * When a new exercise mounts and focus has fallen back to the page (after
 * Continue, a flip or an auto-advance), move it to the new prompt so keyboard
 * and screen-reader users land on the card. A control that took focus itself
 * (the typing input) keeps it.
 */
export function useFocusPromptOnMount(): void {
  useEffect(() => {
    const frame = window.requestAnimationFrame(focusPrompt);
    return () => window.cancelAnimationFrame(frame);
  }, []);
}
