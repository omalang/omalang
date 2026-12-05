"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { LEGAL_CONTACT_ADDRESS } from "@/lib/legal";
import { subscribeSyncStatus, type SyncState } from "@/lib/sync";

export function SyncErrorNotice() {
  const [state, setState] = useState<SyncState | null>(null);
  useEffect(() => subscribeSyncStatus(setState), []);
  if (!state || state.status !== "error") return null;

  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-2xl border p-3">
      <p>Progress sync is failing.</p>
      <Link href="/settings">Open Settings to retry sync</Link>
      <a href={"mailto:" + LEGAL_CONTACT_ADDRESS}>Contact support</a>
    </div>
  );
}
