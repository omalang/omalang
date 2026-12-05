"use client";

import { useEffect, useLayoutEffect } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";

const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Where a screen publishes a ground colour of its own (app/lakeland.css). */
export const PAGE_GROUND_PROPERTY = "--lk-page-ground";
/** Set while a screen shows the bare body: the app's ground under its film grain. */
export const PAGE_BARE_ATTRIBUTE = "data-lk-page-bare";
/** The ground of a screen that paints none of its own. */
export const BARE_GROUND = "bare";
/** Set while a screen shows the page surface (--lk-surface) on any route: a lake gate. */
export const PAGE_SURFACE_ATTRIBUTE = "data-lk-page-surface";
/** The ground of a screen on the page surface, whatever its route's own ground. */
export const SURFACE_GROUND = "surface";

interface GroundRoot {
  readonly style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty">;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Publish a screen's ground (a colour, BARE_GROUND or SURFACE_GROUND) on the root; returns the undo. */
export function publishPageGround(root: GroundRoot, ground: string): () => void {
  if (ground === BARE_GROUND) {
    root.setAttribute(PAGE_BARE_ATTRIBUTE, "");
    return () => root.removeAttribute(PAGE_BARE_ATTRIBUTE);
  }
  if (ground === SURFACE_GROUND) {
    root.setAttribute(PAGE_SURFACE_ATTRIBUTE, "");
    return () => root.removeAttribute(PAGE_SURFACE_ATTRIBUTE);
  }
  root.style.setProperty(PAGE_GROUND_PROPERTY, ground);
  return () => root.style.removeProperty(PAGE_GROUND_PROPERTY);
}

/**
 * For a screen whose ground is not the one its route implies: the Reader's
 * page colour, or a lake gate on the page surface. Under the next build the
 * Lakeland header and guest line take that ground too, so they meet the
 * screen with no seam (shellRoutes lakelandGround). Set before paint and
 * cleared when the screen goes; null publishes nothing. With the flag off
 * nothing is written.
 */
export function usePageGround(ground: string | null): void {
  const nextBuild = useNextBuild();
  useBrowserLayoutEffect(() => {
    if (!nextBuild || !ground) return;
    return publishPageGround(document.documentElement, ground);
  }, [nextBuild, ground]);
}
