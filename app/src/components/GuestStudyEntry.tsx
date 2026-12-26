"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { getStoredLanguage, type LanguageCode } from "@/lib/content";
import { getActiveAccountId } from "@/lib/localNamespace";
import { isAnonymousGuest } from "@/lib/guestAccess";
import { enterStudyLanguage, type StudyEntryResult } from "@/lib/guestLanguageLock";
import { useNextBuild } from "@/hooks/useNextBuild";
import { GuestSignInGate } from "./GuestSignInGate";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import { LakelandSessionLoading } from "./LakelandSessionViews";
import { SessionExitControl } from "./SessionExitControl";

export type StudyEntryDecision = { key: string; allowed: boolean };

export function studyEntryKey(entry: string, requested: LanguageCode | null, read = { account: getActiveAccountId, stored: getStoredLanguage }): string {
  return `${read.account()}|${entry}|${requested ?? read.stored()}`;
}

export function studyEntryDecision(entry: string, check: StudyEntryResult): StudyEntryDecision | null {
  if (!("namespace" in check)) return null;
  return { key: `${check.namespace}|${entry}|${check.language}`, allowed: check.allowed };
}

export function guestStudyEntryView(guest: boolean, key: string, decision: StudyEntryDecision | null, conflict = false): "children" | "wait" | "refused" {
  if (!guest) return "children";
  if (conflict) return "refused";
  if (decision === null || decision.key !== key) return "wait";
  return decision.allowed ? "children" : "refused";
}

/**
 * A study route's content mounts only under a decision for this exact
 * entry, namespace and language. A guest's entry in a language outside the
 * lock shows the sign-in gate before anything loads; an entry that follows the
 * stored language records it first, so the content reads the recorded one.
 * `exitTarget` is where the × of the wait leads, on a route without the app's
 * tabs (a session, Sentences); Grammar keeps its tabs and names none.
 */
export function GuestStudyEntry({ entry, requested, conflict = false, exitTarget, children }: {
  entry: string;
  requested: LanguageCode | null;
  conflict?: boolean;
  exitTarget?: SessionReturnTarget;
  children: ReactNode;
}) {
  const router = useRouter();
  const nextBuild = useNextBuild();
  const guest = isAnonymousGuest();
  const key = studyEntryKey(entry, requested);
  const [decision, setDecision] = useState<StudyEntryDecision | null>(null);
  useEffect(() => {
    if (!guest || conflict || decision?.key === key) return;
    let cancelled = false;
    void enterStudyLanguage(requested).then((check) => {
      const next = studyEntryDecision(entry, check);
      if (!cancelled && next !== null) setDecision(next);
    });
    return () => { cancelled = true; };
  }, [guest, key, decision, entry, requested, conflict]);
  const view = guestStudyEntryView(guest, key, decision, conflict);
  if (view === "wait") {
    if (nextBuild) return <LakelandSessionLoading text="Loading…" exit={exitTarget && <SessionExitControl target={exitTarget} variant="lakeland" />} />;
    return <p className="p-8 text-sm text-(--color-text-dim)">Loading…</p>;
  }
  if (view === "refused") return <GuestSignInGate nextBuild={nextBuild} onBack={() => router.replace("/")} />;
  return <>{children}</>;
}
