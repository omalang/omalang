"use client";

import { CHECK_DOWNLOADS } from "@/lib/learnerTerms";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { takeEarlyMiss, type OfflineMissReason } from "@/lib/offline/earlyMiss";

export type { OfflineMissReason };

export function useOfflineMiss(): OfflineMissReason | null {
  const [reason, setReason] = useState<OfflineMissReason | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    const sw = globalThis.navigator?.serviceWorker;
    if (!sw) return;

    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      const next = data?.reason;
      if (
        data?.type === "polku-offline-miss" &&
        (next === "not-cached" || next === "release-mismatch")
      ) {
        setReason(next);
      }
    };

    sw.addEventListener("message", onMessage);
    return () => sw.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    setReason(takeEarlyMiss());
  }, [pathname]);

  return reason;
}

export default function OfflineMissNotice({ reason }: { reason: OfflineMissReason }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span>Not available offline.</span>
      {reason === "not-cached" ? (
        <a
          href="/settings#offline"
          className="inline-flex min-h-6 items-center underline font-bold"
        >
          {CHECK_DOWNLOADS}
        </a>
      ) : (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex min-h-6 items-center underline font-bold"
        >
          Reload
        </button>
      )}
    </span>
  );
}
