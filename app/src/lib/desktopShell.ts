export function isDesktopShell(): boolean {
  if (typeof window === "undefined" || !window.location) return false;
  // Custom schemes can have an opaque location.origin in WebKit.
  const { protocol, host } = window.location;
  return (
    (protocol === "polku:" && host === "localhost") ||
    (protocol === "https:" && host === "polku.localhost")
  );
}

export type DesktopMediaStatus = "ready" | "limited" | null;

export function desktopMediaStatus(): DesktopMediaStatus {
  if (typeof window === "undefined" || window.location?.protocol !== "polku:" ||
      window.location.host !== "localhost") return null;
  const ready = (window as Window & { __OMALANG_MEDIA_READY__?: unknown }).__OMALANG_MEDIA_READY__;
  return typeof ready === "boolean" ? (ready ? "ready" : "limited") : null;
}
