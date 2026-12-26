"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getClockOffsetDays, subscribeClockOffset } from "@/lib/clock";

export function ClockTestingBannerView({ offsetDays }: { offsetDays: number }) {
  if (offsetDays <= 0) return null;

  return (
    <Link
      href="/settings#testing"
      aria-label={`Testing clock is ${offsetDays} days ahead. Open Settings.`}
      className="sticky top-0 z-50 flex min-h-8 w-full items-center justify-center border-b border-(--color-cloudberry)/35 bg-(--color-surface-raised) px-3 py-1 text-center text-[11px] font-extrabold tracking-[0.12em] text-(--color-cloudberry) shadow-[0_2px_0_rgba(0,0,0,.14)]"
    >
      TESTING - clock +{offsetDays} {offsetDays === 1 ? "day" : "days"}
      <span aria-hidden className="ml-1.5 text-(--color-text-dim)">&rsaquo;</span>
    </Link>
  );
}

export function ClockTestingBanner() {
  const [offsetDays, setOffsetDays] = useState(0);

  useEffect(() => {
    const update = () => setOffsetDays(getClockOffsetDays());
    update();
    return subscribeClockOffset(update);
  }, []);

  return <ClockTestingBannerView offsetDays={offsetDays} />;
}
