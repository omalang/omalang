"use client";

import dynamic from "next/dynamic";
import { nextBuildEnabled } from "@/lib/nextBuild";
import { useNextBuild } from "@/hooks/useNextBuild";
import type { TrailheadProps } from "./TrailheadDialog";

export {
  TrailheadDialog,
  type TrailheadClasses,
  type TrailheadProps,
  type TrailheadStatus,
} from "./TrailheadDialog";

/*
 * The next build draws the welcome in the Lakeland look (LakelandWelcome):
 * a chunk of its own, with its stylesheet and the lake ahead, so a return
 * visit (which never sees the welcome) loads none of it, and without the flag
 * it is never fetched. Home asks for it as soon as it knows the welcome is
 * due (preloadLakelandWelcome), alongside the Lakeland Home it opens over.
 */
const loadLakelandWelcome = () => import("./LakelandWelcome");
const LakelandWelcome = dynamic(() => loadLakelandWelcome().then((module) => module.LakelandWelcome), {
  loading: () => null,
});

const TodayTrailhead = dynamic(
  () => import("./TodayTrailhead")
    .then(module => module.TodayTrailhead),
  { loading: () => null }
);

/** Fetch the next build's welcome now, where the flag is on; a no-op otherwise. */
export function preloadLakelandWelcome(): void {
  if (nextBuildEnabled()) void loadLakelandWelcome().catch(() => undefined);
}

/**
 * The trailhead (elevate, first run): a welcome instead of a settings form.
 * One question (which language), one action (start the first words);
 * everything else keeps its default and stays in Settings, one tap away via
 * "Choose how you practise". It also covers the first load: the start button
 * says what it is waiting for instead of the page showing skeletons, and a
 * slow or failed download says so, with Retry.
 *
 * A native modal dialog, as the study preferences sheet: the page behind it
 * is inert and Tab stays inside (the same review: focus escaped to the page).
 * The next build draws the same dialog in the Lakeland look (redraw/session).
 */
export function Trailhead(props: TrailheadProps) {
  const nextBuild = useNextBuild();
  return nextBuild
    ? <LakelandWelcome {...props} />
    : <TodayTrailhead {...props} />;
}
