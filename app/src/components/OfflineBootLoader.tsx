"use client";

import { useEffect, useState, type ComponentType } from "react";
import { START_FRESH_MARKER_KEY, markerStorage, startFreshPending } from "@/lib/startFreshMarker";
import { listenEarlyMiss } from "@/lib/offline/earlyMiss";
import { loadWithRetry, whenFirstInteractive } from "@/lib/offline/firstInteractive";
import { getStoredOfflineEnabled, subscribeOfflineEnabled } from "@/lib/settings";
import {
  markLocalShutdownDone,
  trackOfflineShutdown,
} from "@/lib/offlineShutdownState";

/** The offline code's only place in first load: the rest loads after first interactive. */
export default function OfflineBootLoader() {
  const [Boot, setBoot] = useState<ComponentType | null>(null);

  useEffect(() => {
    if (startFreshPending(markerStorage())) return;
    const stopShutdownState = trackOfflineShutdown();
    if (!getStoredOfflineEnabled()) markLocalShutdownDone();

    let stopLoading: (() => void) | undefined;
    let isInteractive = false;
    let isLoading = false;
    let isLoaded = false;
    let startFreshBegun = false;

    const startLoading = (enabled = getStoredOfflineEnabled()) => {
      if (startFreshBegun || !isInteractive || !enabled || isLoading || isLoaded) return;
      isLoading = true;
      stopLoading = loadWithRetry(
        () => import("@/lib/offline/client/OfflineClient"),
        ({ default: loaded }) => {
          isLoaded = true;
          isLoading = false;
          setBoot(() => loaded);
        },
      );
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== START_FRESH_MARKER_KEY || event.newValue === null) return;
      startFreshBegun = true; // startLoading() returns early from now on
      stopLoading?.();
      stopLoading = undefined;
      isLoading = false;
      setBoot(null); // unmount OfflineClient; its effect cleanups run
    };
    const storageEvents = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
    storageEvents?.addEventListener("storage", onStorage);

    const stopListening = listenEarlyMiss();
    const stopWaiting = whenFirstInteractive(() => {
      isInteractive = true;
      startLoading();
    });
    const unsubscribe = subscribeOfflineEnabled((enabled) => {
      if (!enabled) {
        if (isLoading) {
          stopLoading?.();
          stopLoading = undefined;
          isLoading = false;
        }
        if (!isLoaded) markLocalShutdownDone();
        // Keep the client mounted if it has already loaded.
        return;
      }
      startLoading(enabled);
    });

    return () => {
      storageEvents?.removeEventListener("storage", onStorage);
      stopShutdownState();
      unsubscribe();
      stopWaiting();
      stopLoading?.();
      stopListening();
    };
  }, []);

  return Boot ? <Boot /> : null;
}
