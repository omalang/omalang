"use client";

import { useEffect, useState, type ComponentType } from "react";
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
    const stopShutdownState = trackOfflineShutdown();
    if (!getStoredOfflineEnabled()) markLocalShutdownDone();

    let stopLoading: (() => void) | undefined;
    let isInteractive = false;
    let isLoading = false;
    let isLoaded = false;

    const startLoading = (enabled = getStoredOfflineEnabled()) => {
      if (!isInteractive || !enabled || isLoading || isLoaded) return;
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
        // An already-loaded client stays mounted; its shutdown is atom C3f.
        return;
      }
      startLoading(enabled);
    });

    return () => {
      stopShutdownState();
      unsubscribe();
      stopWaiting();
      stopLoading?.();
      stopListening();
    };
  }, []);

  return Boot ? <Boot /> : null;
}
