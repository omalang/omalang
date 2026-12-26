"use client";

import dynamic from "next/dynamic";
import { sceneSetFor } from "@/lib/appearance/skins";
import { endFirstStart, firstStartMarked } from "@/lib/bootWelcome";
import { nextBuildEnabled } from "@/lib/nextBuild";
import { PRODUCT } from "@/lib/product";
import { loadSceneSet } from "./scene/sceneSets";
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
const loadLakelandWelcome = async () => {
  // Over the page's still welcome the real one opens with its drawing, not with an empty frame.
  const drawing = firstStartMarked() ? sceneSetFor(PRODUCT.defaultLanguage, "retro") : null;
  try {
    const [welcome] = await Promise.all([import("./LakelandWelcome"), drawing ? loadSceneSet(drawing) : null]);
    return welcome;
  } catch (error) {
    if (drawing) endFirstStart(); // Never a still picture in front of the page's own error screen.
    throw error;
  }
};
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
 * One question (which language), the practice choice (typing or multiple
 * choice), one action (start the first words); everything else keeps its
 * default and stays in Settings. It also covers the first load: the start
 * button says what it is waiting for instead of the page showing skeletons, and a
 * slow or failed download offers Retry.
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
