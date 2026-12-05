/**
 * Guided lessons require NEXT_PUBLIC_POLKU_GUIDED to be the literal "1".
 * They also require NEXT_PUBLIC_POLKU_PREVIEW_FEATURES to be the literal
 * "1" or previewBuild() to return true.
 */
import { previewBuild } from "./previewBuild";

export function guidedBuildEnabled(): boolean {
  return (
    process.env.NEXT_PUBLIC_POLKU_GUIDED === "1" &&
    (process.env.NEXT_PUBLIC_POLKU_PREVIEW_FEATURES === "1" || previewBuild())
  );
}
