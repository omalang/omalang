/**
 * Enable Guided lessons in preview builds.
 *
 * On only in a build made with NEXT_PUBLIC_POLKU_GUIDED=1 that is also a
 * preview: the private dev channel (NEXT_PUBLIC_POLKU_PREVIEW_FEATURES, set by
 * next.config.ts from hosting-rules.mjs) or a local preview build
 * (previewBuild()). A public build never turns it on, whatever its
 * environment says. Both values are inlined at build time, so no URL, query or
 * stored value can turn it on. With it off nothing of the Guided slice runs.
 *
 * This is the one Guided switch: the concept page, the reference rules
 * and the lesson choice (`guidedLessons.ts`) all read it here.
 */
import { previewBuild } from "./previewBuild";

export function guidedBuildEnabled(): boolean {
  return (
    process.env.NEXT_PUBLIC_POLKU_GUIDED === "1" &&
    (process.env.NEXT_PUBLIC_POLKU_PREVIEW_FEATURES === "1" || previewBuild())
  );
}
