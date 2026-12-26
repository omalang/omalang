"use client";

import { useLayoutEffect, useState, type RefObject } from "react";
import { TOASTER_POSITION_CLASS } from "@/components/Toaster";

const TOASTER_SELECTOR =
  'div[role="status"]' +
  TOASTER_POSITION_CLASS.split(/\s+/)
    .filter((name) => /^[a-z0-9-]+$/.test(name))
    .map((name) => `.${name}`)
    .join("");

/** Classic cards identify their answer controls without moving their layout. */
export const CARD_CONTROLS_SELECTOR =
  "[data-numbered-choices], form, [data-lk-pause], [data-toast-controls]";

/**
 * The app-wide toast docks 12 px above the whole answer control region.
 * Viewport coordinates include sticky positioning and the keyboard inset.
 * A short screen may put the toast over the prompt; controls keep their place.
 */
export function ToastDock({ dock, actions, controls }: {
  dock: RefObject<HTMLElement | null>;
  actions: RefObject<HTMLElement | null>;
  /** When supplied, measure the control regions inside actions instead. */
  controls?: string;
}) {
  const [offset, setOffset] = useState<number | null>(null);
  useLayoutEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | null = null;
    const initialise = (): boolean => {
      if (cancelled) return true;
      // A child's layout effect can precede attachment of its parent's ref.
      const outer = dock.current;
      const inner = actions.current;
      if (!outer || !inner) return false;
      let frame: number | null = null;
      let observer: ResizeObserver | null = null;
      const observed = new Set<HTMLElement>();
      const observe = (region: HTMLElement): void => {
        if (!observer || observed.has(region)) return;
        observed.add(region);
        observer.observe(region);
      };
      const visible = (region: HTMLElement): boolean => {
        if (region.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
        for (let node: HTMLElement | null = region; node; node = node.parentElement) {
          const style = window.getComputedStyle(node);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.visibility === "collapse" ||
            style.opacity === "0"
          ) return false;
        }
        return true;
      };
      const measure = (): void => {
        if (cancelled) return;
        const regions = new Set<HTMLElement>(controls
          ? inner.querySelectorAll<HTMLElement>(controls)
          : [inner]);
        // Pinned Check/Continue/Known can sit above the supplied answer area.
        // Classic selectors deliberately omit the prompt and report button.
        for (const region of outer.querySelectorAll<HTMLElement>(
          controls ?? 'button, input:not([type="hidden"]), select, textarea, [role="button"], [data-toast-controls]',
        )) regions.add(region);
        // Classic Choose and Type it place Known beside the exercise root.
        if (controls) {
          for (const region of outer.parentElement?.querySelectorAll<HTMLElement>(
            ":scope > [data-toast-controls]",
          ) ?? []) regions.add(region);
        }
        const tops: number[] = [];
        for (const region of regions) {
          observe(region);
          if (!visible(region)) continue;
          const rect = region.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) tops.push(rect.top);
        }
        if (tops.length === 0) {
          setOffset(null);
          return;
        }
        const highestTop = Math.min(...tops);
        // The fixed Toaster ends at the viewport, not at the card or keyboard.
        // Never clamp this: even on a short screen the toast must clear controls.
        setOffset(Math.ceil(window.innerHeight - highestTop + 12));
      };
      const schedule = (): void => {
        if (cancelled || frame !== null) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          measure();
        });
      };
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(schedule);
        observe(outer);
        observe(inner);
      }
      measure();
      const mutations = typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(schedule);
      const mutationRoot = controls ? outer.parentElement ?? outer : outer;
      mutations?.observe(mutationRoot, { attributes: true, childList: true, subtree: true });
      if (inner !== mutationRoot) {
        mutations?.observe(inner, { attributes: true, childList: true, subtree: true });
      }
      const viewport = window.visualViewport;
      window.addEventListener("resize", schedule);
      window.addEventListener("scroll", schedule, true);
      window.addEventListener("animationend", schedule, true);
      viewport?.addEventListener("resize", schedule);
      viewport?.addEventListener("scroll", schedule);
      dispose = (): void => {
        if (frame !== null) cancelAnimationFrame(frame);
        observer?.disconnect();
        mutations?.disconnect();
        window.removeEventListener("resize", schedule);
        window.removeEventListener("scroll", schedule, true);
        window.removeEventListener("animationend", schedule, true);
        viewport?.removeEventListener("resize", schedule);
        viewport?.removeEventListener("scroll", schedule);
      };
      return true;
    };
    if (!initialise()) queueMicrotask(() => { initialise(); });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [dock, actions, controls]);
  if (offset === null) return null;
  return <style data-toast-dock="">{`${TOASTER_SELECTOR}{padding-bottom:${offset}px}`}</style>;
}
