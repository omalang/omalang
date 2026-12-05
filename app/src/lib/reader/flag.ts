/**
 * Reader feature gate.
 *
 *  ("we probably shouldn't use an environment variable
 * for this. just push it."): the Reader ships ON by default in both products.
 * The env var is retained only as a kill switch — set
 * `NEXT_PUBLIC_POLKU_READER=0` on a build to hide the tab and show the
 * unavailable state, e.g. if a beta problem surfaces. NEXT_PUBLIC_* vars are
 * inlined into client bundles at build time, so flipping the switch requires
 * a redeploy either way.
 */
export function isReaderEnabled(): boolean {
  const value = process.env.NEXT_PUBLIC_POLKU_READER;
  return value !== "0" && value !== "false";
}

/**
 * Finnish morphology recall extension. It ships on by default and remains a
 * build-time kill switch so Reader can fall back to exact course forms only.
 */
export function isVoikkoEnabled(): boolean {
  const value = process.env.NEXT_PUBLIC_POLKU_VOIKKO;
  return value !== "0" && value !== "false";
}
