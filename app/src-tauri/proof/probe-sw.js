// Proof build only. An empty service worker: the probe registers it under
// /__proof/ to learn whether a service worker can register in the app window,
// and removes it again.
self.addEventListener("install", () => self.skipWaiting());
