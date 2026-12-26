"use client";
import { useLayoutEffect, useMemo } from "react";
import { useAccountLocalAccess } from "@/components/AccountLocalStateBoundary";
import { accountsConfigured } from "@/lib/account";
import { guestAccessEnabled } from "@/lib/guestAccess";
import { captureReader, observeDenials, stillCurrent } from "@/lib/reader/readerAccess";

export function useReaderSnapshot(pathname?: string) {
  const access = useAccountLocalAccess();
  const snapshot = useMemo(
    () => captureReader(access, { pathname, configured: accountsConfigured(), guest: guestAccessEnabled() }),
    [access, pathname],
  );
  useLayoutEffect(() => {
    // Strict Mode replays mount effects. An operation captures its own signal.
    if (snapshot.signal.aborted) {
      snapshot.controller = new AbortController();
      snapshot.signal = snapshot.controller.signal;
    }
    const hide = () => snapshot.controller.abort();
    const stop = observeDenials(() => {
      if (!stillCurrent(snapshot)) hide();
    });
    const unsubscribe = access.onInvalidate?.(hide);
    window.addEventListener("pagehide", hide);
    return () => {
      unsubscribe?.();
      stop();
      window.removeEventListener("pagehide", hide);
      hide();
    };
  }, [snapshot]);
  return snapshot;
}
