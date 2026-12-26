"use client";

import { useEffect, useSyncExternalStore, type CSSProperties } from "react";
import { useCourseLanguage, useSceneryOn, useShownLookFamily } from "@/hooks/useAppearance";
import { sceneSetFor } from "@/lib/appearance/skins";
import type { LanguageCode } from "@/lib/content";
import { PRODUCT } from "@/lib/product";
import { loadSceneSet, loadedSceneSet, subscribeSceneSets, type SceneForm, type SceneSet } from "./sceneSets";

/** The places for scenery, including the Appearance preview in Settings and the notice card. */
export type ScenePlace = "home" | "trail" | "session-end" | "reader" | "lookup" | "preview" | "notice";

const none = () => null;

/**
 * The drawings of the course language in the manner of the look family that
 * shows. `wanted` false loads nothing. `empty` is true where the language has
 * no drawing in this manner.
 */
function useSceneSet(wanted: boolean, course?: LanguageCode): { set: SceneSet | null; empty: boolean } {
  const family = useShownLookFamily();
  const stored = useCourseLanguage();
  const setId = family ? sceneSetFor(course ?? stored ?? PRODUCT.defaultLanguage, family) : null;
  const set = useSyncExternalStore(subscribeSceneSets, () => loadedSceneSet(setId), none);

  useEffect(() => {
    if (setId && wanted) void loadSceneSet(setId);
  }, [setId, wanted]);

  return { set: wanted ? set : null, empty: family !== null && setId === null };
}

/**
 * Scenery: one drawing of the course language's place, inlined so that it
 * takes its colours from the page (the 16 scene tokens, --sc-*, and nothing
 * else). It is decoration: hidden from assistive technology, with no text on
 * it and nothing to focus in it.
 *
 * The course language picks the place; the look family picks the manner
 * (pixel in Retro, the Storybook manner otherwise); `form` picks the drawing
 * (the wide scene, a small motif, the session-end picture).
 *
 * The frame keeps the drawing's shape from the first paint, so the screen
 * does not jump when the drawing arrives (app/appearance/look-*.css,
 * [data-scene-slot]). Where the language has no drawing in this manner there
 * is no frame: the slot takes no room.
 *
 * With scenery turned off (Settings) no slot takes room
 * (app/appearance/look-storybook.css, html[data-scenery="off"]) and no drawing
 * is fetched.
 */
export function Scene({
  place,
  course,
  form = "scene",
  className,
  style,
}: {
  place: ScenePlace;
  course?: LanguageCode;
  form?: SceneForm;
  className?: string;
  /** Where the screen puts the slot (the Trail places its motifs along the path). */
  style?: CSSProperties;
}) {
  const { set, empty } = useSceneSet(useSceneryOn() !== false, course);
  return (
    <div
      aria-hidden="true"
      data-scene-slot={place}
      data-scene-form={form}
      data-scene-empty={empty ? "" : undefined}
      className={className}
      style={style}
      // The text of a file in app/src/art: static, checked by sceneArt.test.ts.
      dangerouslySetInnerHTML={{ __html: set ? set[form] : "" }}
    />
  );
}

/**
 * A small sample of the course language's drawing, for a control that names
 * the language's look (Settings, "Language theme"). It is a sample and not a
 * scenery place, so the scenery switch does not hide it. Decoration.
 */
export function SceneSample({ form = "motif-1", className }: { form?: SceneForm; className?: string }) {
  const { set } = useSceneSet(true);
  return (
    <span
      aria-hidden="true"
      data-scene-sample={form}
      className={className}
      // The text of a file in app/src/art: static, checked by sceneArt.test.ts.
      dangerouslySetInnerHTML={{ __html: set ? set[form] : "" }}
    />
  );
}
