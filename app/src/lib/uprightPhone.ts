/**
 * An installed app on a phone stays upright. Tablets and browser
 * tabs turn as before; the web manifest can't tell a tablet from a phone, so the app asks when it starts.
 * Android's browsers take the request; one without it, or one that refuses, goes on as it is.
 */
const PHONE_BELOW_PX = 600;
let asked = false;

export function keepPhoneUpright(): void {
  if (asked) return;
  try {
    if (!window.matchMedia("(display-mode: standalone)").matches) return;
    if (Math.min(screen.width, screen.height) >= PHONE_BELOW_PX) return;
    // Not in every browser, whatever the types say.
    const orientation = screen.orientation as { lock?: (way: "portrait") => Promise<void> } | undefined;
    if (!orientation?.lock) return;
    asked = true;
    void orientation.lock("portrait").catch(() => undefined);
  } catch {
    // Refused at once: the app turns as before.
  }
}
