"use client";

/**
 * The next build is always on. This stays a hook-shaped compatibility export
 * for unchanged callers, with no storage, environment, event or DOM effects,
 * so server and client renders agree without a hydration flip.
 *
 * Styling needs no hook: CSS under [data-next-build] is present before paint.
 */
export function useNextBuild(): boolean {
  return true;
}
