"use client";

import { OFFLINE_CHIP } from "@/lib/learnerTerms";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { createWebNetworkPort } from "@/lib/offline/webAdapters";
import OfflineMissNotice, { useOfflineMiss } from "./OfflineMissNotice";

export type ChipUpdater = {
  onUpdateReady(cb: () => void): () => void;
  applyUpdate(): void;
};

export default function OfflineChip({ updater }: { updater: ChipUpdater | null }) {
  const [offline, setOffline] = useState(false);
  const [updateReady, setUpdateReady] = useState(false);
  const pathname = usePathname();
  const miss = useOfflineMiss();

  useEffect(() => {
    const network = createWebNetworkPort();
    setOffline(!network.online());
    return network.subscribe((online) => setOffline(!online));
  }, []);

  useEffect(() => {
    if (!updater) return;
    return updater.onUpdateReady(() => setUpdateReady(true));
  }, [updater]);

  if (pathname === "/login" || pathname.startsWith("/login/") || pathname === "/signup") {
    return null;
  }

  // needs-sign-in is shown by SyncBoot in shared chrome (r9 A.2 item 1).
  if (!(offline && pathname !== "/") && !updateReady && !miss) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="offline-chip"
      className="pointer-events-none fixed bottom-3 left-3 z-50 flex max-w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-1 rounded-lg [&_a]:pointer-events-auto [&_button]:pointer-events-auto bg-(--color-surface-raised) px-2.5 py-1 text-[11px] font-semibold shadow-[0_4px_16px_rgba(0,0,0,.35)]"
      style={{ color: "var(--color-text-dim)" }}
    >
      {offline && pathname !== "/" ? <span>{OFFLINE_CHIP}</span> : null}
      {miss ? <OfflineMissNotice reason={miss} /> : null}
      {updateReady ? (
        <span className="flex flex-wrap items-center gap-1">
          <span>Update ready</span>
          <button
            type="button"
            onClick={() => updater?.applyUpdate()}
            className="inline-flex min-h-6 items-center underline font-bold rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
          >
            Reload
          </button>
        </span>
      ) : null}
    </div>
  );
}
