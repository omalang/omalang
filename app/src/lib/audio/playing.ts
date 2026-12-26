/** Whether a word's own sound is playing (clip, Android voice or the browser's voice). */

const active = new Set<symbol>();

/** Marks one word sound as playing until the returned function is called. Tokens keep an older end from clearing a newer one. */
export function beginWordSound(): () => void {
  const token = Symbol();
  active.add(token);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    active.delete(token);
  };
}

export function wordSoundPlaying(): boolean {
  if (active.size > 0) return true;
  try {
    const synth = typeof window === "undefined" ? undefined : window.speechSynthesis;
    return synth !== undefined && (synth.speaking || synth.pending);
  } catch {
    return false;
  }
}

/** Tests only. */
export function resetWordSoundForTests(): void {
  active.clear();
}
