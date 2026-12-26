"use client";

import { createContext, useContext, useEffect, useState, type ComponentType } from "react";
import Link from "next/link";
import { PRODUCT } from "@/lib/product";
import { subscribeSyncStatus, type SyncState } from "@/lib/sync";

export const SyncRecoveryInstructions = createContext<ComponentType | null>(null);

export const SYNC_FAILED =
  "Syncing didn’t work. Your progress is saved on this device. Try “Sync now” again later.";

/**
 * What Home and Settings say when syncing failed; null when there is nothing to say. `raw` is the error's own text,
 * only in Lab. A sign-in that ran out leaves its raw text in `lastError` too, but its status says
 * "Sign in to sync" already, and "update the app" keeps its own words.
 */
export function syncFailureText(
  state: Pick<SyncState, "status" | "lastError" | "updateRequired">,
): { text: string; raw: string | null } | null {
  if (state.updateRequired) return state.lastError ? { text: state.lastError, raw: null } : null;
  if (state.status !== "error" && !(state.status === "offline" && state.lastError)) return null;
  return { text: SYNC_FAILED, raw: PRODUCT.id === "lab" ? state.lastError : null };
}

/** What Settings says when the server refused records: `notice` ends in the server's own text, which only Lab shows. */
export const syncNoticeText = (notice: string): string =>
  PRODUCT.id === "lab" ? notice : "1 or more events could not be synced and were set aside.";

/** The server's own text about one refused record: only in Lab, on a line under it. */
export function SetAsideReason({ reason, className }: { reason: string | undefined; className?: string }) {
  if (PRODUCT.id !== "lab") return null;
  return <><br /><span className={className}>{reason ?? "no reason recorded"}</span></>;
}

/** The failure in Settings, under the sync status. */
export function SyncFailureLines({ state, className }: { state: SyncState; className: string }) {
  const failure = syncFailureText(state);
  return failure && (
    <>
      <p className={className}>{failure.text}</p>
      {failure.raw && <p className={className}>{failure.raw}</p>}
    </>
  );
}

export function SyncErrorNotice() {
  const [state, setState] = useState<SyncState | null>(null);
  const RecoveryInstructions = useContext(SyncRecoveryInstructions);

  useEffect(() => subscribeSyncStatus(setState), []);

  const failure = state?.status === "error" ? syncFailureText(state) : null;
  if (!failure) return null;

  return (
    <div className="flex flex-col gap-1.5 rounded-2xl border border-(--color-grade-again)/40 bg-(--color-grade-again-bg) px-4 py-3">
      <p className="text-sm font-extrabold text-(--color-grade-again)">
        {failure.text}
      </p>
      {RecoveryInstructions && <RecoveryInstructions />}
      {failure.raw && (
        <p className="break-words text-xs font-medium text-(--color-text)">
          {failure.raw}
        </p>
      )}
      <Link
        href="/settings"
        className="text-xs font-bold text-(--color-text) underline"
      >
        Open Settings → Sync now
      </Link>
    </div>
  );
}
