/**
 * Preview builds.
 *
 * next.config.ts inlines POLKU_PREVIEW as "1" (a local preview build) or "0"
 * (every other build), so every bundle reads it as a constant. A preview
 * build loads preview catalogues, has no account, and shows the
 * learning-mode toggle with no account (learningMode.ts). Only build settings
 * control these checks. No URL, query or tab flag opens anything.
 */

/** True only in a preview build. */
export function previewBuild(): boolean {
  return process.env.POLKU_PREVIEW === "1";
}

export function accountsConfigured(): boolean {
  // A preview build never writes to an account. Off here, the app
  // runs in its no-account mode: no sign-in, no sync, progress stays on this
  // device.
  if (previewBuild()) return false;
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
}
