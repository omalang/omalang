/**
 * previewBuild() returns true only when POLKU_PREVIEW is the literal "1".
 */

/** True only in a preview build. */
export function previewBuild(): boolean {
  return process.env.POLKU_PREVIEW === "1";
}
