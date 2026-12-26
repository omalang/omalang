import type { LearnCount, ReviewCount } from "@/lib/content";
import type { SyncState } from "@/lib/sync";

export const SETTINGS_COPY = {
  groups: { learning: "Learning", display: "Display & device", advanced: "Advanced settings" },
  rows: {
    language: "Course language",
    studyPlan: "Study plan",
    pace: "Pace and cards",
    alreadyKnew: "Already knew",
    takeBreak: "Pause typing",
    appearance: "Appearance",
    cards: "Cards and sound",
    offline: "Offline access",
    sync: "Sync and device",
    scheduler: "Scheduler",
  },
  counts: { learn: "New words per session", review: "Reviews per session" },
  customStyle: "Custom",
  quickReview: "Quick review",
  /** Without an account nothing leaves this device: said in place of the sync rows. */
  noAccount: "Your progress stays on this device",
} as const;

export const joinSummary = (...parts: (string | null | undefined | false)[]) =>
  parts.filter((p): p is string => typeof p === "string" && p.length > 0).join(" · ");

export function studyPlanSummary(modeLabel: string | null, learnCount: LearnCount, reviewCount: ReviewCount): string {
  return joinSummary(modeLabel, `${learnCount} new`, reviewCount === "all" ? "all reviews" : `${reviewCount} reviews`);
}

export const retentionSummary = (retention: number) => `${Math.round(retention * 100)}% retention`;

/** SyncStatusBadge's words, moved here unchanged. */
export function syncStatusLabel(state: SyncState): string {
  if (state.status === "paused") return state.detail ?? "";
  return state.status === "off" ? "Not configured"
    : state.status === "syncing" ? "Syncing…"
    : state.status === "error" ? "Error"
    : state.status === "offline" ? "Offline"
    : state.status === "needs-sign-in" ? "Sign in to sync"
    : state.lastSyncAt ? "Synced" : "Idle";
}

/** A Settings row id from location.hash, or null. Nothing else is trusted. */
export function settingsHashId(hash: string): string | null {
  const id = hash.startsWith("#") ? hash.slice(1) : hash;
  return /^[a-z][a-z-]{0,40}$/.test(id) ? id : null;
}

/** Open every Settings row around the element with this id, then scroll to it. */
export function revealSettingsTarget(id: string | null): void {
  const target = id ? document.getElementById(id) : null;
  if (!target) return;
  for (let row = target.closest("details"); row; row = row.parentElement?.closest("details") ?? null) row.open = true;
  target.scrollIntoView();
}
