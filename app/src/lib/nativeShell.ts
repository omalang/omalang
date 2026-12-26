/** On <html> in the dev channel when the page runs in a native app (lib/appearance/boot.ts); globals.css reads it. */
export const NATIVE_SHELL_ATTRIBUTE = "data-native-shell";

/**
 * Whether this page runs in one of the native apps: the Android or iPhone app (that app's bridge together
 * with the address it serves) or the desktop app (the addresses lib/desktopShell.ts knows).
 *
 * The first-paint script carries this function's source text, so it uses nothing from outside itself.
 */
export function isNativeShell(): boolean {
  try {
    const page = window as unknown as {
      androidBridge?: unknown;
      webkit?: { messageHandlers?: { bridge?: unknown } };
      location: { protocol: string; host: string };
    };
    const { protocol, host } = page.location;
    // capacitor.config.ts: hostname localhost, androidScheme https. iPhone keeps Capacitor's capacitor scheme.
    if (page.androidBridge && protocol === "https:" && host === "localhost") return true;
    if (page.webkit?.messageHandlers?.bridge && protocol === "capacitor:" && host === "localhost") return true;
    return (protocol === "polku:" && host === "localhost") || (protocol === "https:" && host === "polku.localhost");
  } catch {
    return false;
  }
}
