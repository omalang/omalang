"use client";

import { useEffect, useState } from "react";
import { accountsConfigured, onAuthStateChange } from "@/lib/account";
import { resolveReportIsAdmin } from "@/components/ReportError";

/**
 * True when the current viewer may see owner-only controls: the signed-in
 * account has profiles.is_admin, or accounts are not configured at all. Fails closed while
 * loading and on any error. The proxy enforces the owner-only routes; this only
 * decides what to render.
 */
export function useIsOwner(): boolean {
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => {
    if (!accountsConfigured()) {
      setIsOwner(true);
      return;
    }
    let active = true;
    const refresh = () => {
      void resolveReportIsAdmin().then((allowed) => {
        if (active) setIsOwner(allowed);
      });
    };
    refresh();
    const subscription = onAuthStateChange(refresh);
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);
  return isOwner;
}
