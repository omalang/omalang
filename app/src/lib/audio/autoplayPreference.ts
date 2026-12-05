/** device preference for autoplaying card audio; off unless stored as "true". */
export const AUDIO_AUTOPLAY_STORAGE_KEY = "polku-audio-autoplay";

export function audioAutoplayEnabled(store: Pick<Storage, "getItem">): boolean {
  try { return store.getItem(AUDIO_AUTOPLAY_STORAGE_KEY) === "true"; } catch { return false; }
}
export function setAudioAutoplayEnabled(store: Pick<Storage, "setItem">, enabled: boolean): void {
  try { store.setItem(AUDIO_AUTOPLAY_STORAGE_KEY, String(enabled)); } catch { /* storage blocked */ }
}
export function getStoredAudioAutoplay(): boolean {
  if (typeof window === "undefined") return false;
  try { return audioAutoplayEnabled(window.localStorage); } catch { return false; }
}
export function setStoredAudioAutoplay(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try { setAudioAutoplayEnabled(window.localStorage, enabled); } catch { /* storage blocked */ }
}
