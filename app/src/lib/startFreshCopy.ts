export type StartFreshMode = "account" | "guest" | "device";

export const START_FRESH_ACCOUNT =
  "Clears everything this app keeps on this device (downloads, settings and saved sessions) and signs you out here. Progress saved to your account comes back when you sign in. Anything kept only on this device cannot be recovered. This also removes any unsaved Reader copies. The app then opens as it did the first time.";
export const START_FRESH_GUEST =
  "Clears everything this app keeps on this device: your progress, downloads, settings and saved sessions. Guest progress cannot be recovered. This also removes any unsaved Reader copies. The app then opens as it did the first time.";
export const START_FRESH_DEVICE =
  "Clears everything this app keeps on this device: your progress, downloads, settings and saved sessions. Your progress is kept only on this device, so it cannot be recovered. This also removes any unsaved Reader copies. The app then opens as it did the first time.";
export const START_FRESH_CHANGED_ERROR =
  "Progress on this device changed while this was open. Nothing was cleared. Close this and try again.";
export const START_FRESH_CHECKING =
  "Checking this device…";
export const START_FRESH_CHECK_FAILED =
  "Could not check what is on this device, so nothing was cleared. Close this and try again.";
export const START_FRESH_STORAGE_ERROR =
  "Start fresh could not begin because this browser's storage is unavailable. Nothing was cleared.";
export const START_FRESH_NOT_STARTED =
  "Start fresh did not run, and nothing was cleared. Close this and try again.";
export const START_FRESH_FINISHING =
  "Finishing Start fresh…";
export const START_FRESH_UNFINISHED_ERROR =
  "Start fresh is not finished. This app is still open in another tab or window. Close it, then select Try again.";
export const START_FRESH_TRY_AGAIN =
  "Try again";
export const START_FRESH_UNFINISHED_OTHER =
  "Start fresh is not finished. Something on this device could not be cleared. Select Try again.";

export function startFreshLossLine(n: number): string {
  return n === 1
    ? "1 item of progress on this device is not saved to any account and will be lost."
    : `${String(n)} items of progress on this device are not saved to any account and will be lost.`;
}
export function startFreshUnsyncedError(n: number): string {
  const head = n === 1
    ? "1 item of progress on this device has not reached your account yet."
    : `${String(n)} items of progress on this device have not reached your account yet.`;
  return `${head} Go online and let the app sync, then try again. If the app asks you to sign in, sign in first.`;
}
