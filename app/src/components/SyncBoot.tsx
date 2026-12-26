"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  clearSyncNotice,
  fullSync,
  releaseQuarantinedOnce,
  subscribeSyncStatus,
  syncBackendAvailable,
  type SyncState,
} from "@/lib/sync";
import { syncNoticeText } from "@/components/SyncErrorNotice";
import { healOutOfRangeEventTimestamps } from "@/lib/events";
import { ANONYMOUS_ACCOUNT_ID, getActiveAccountId } from "@/lib/localNamespace";
import { invalidate } from "@/lib/scheduler";
import { loadWithRetry, whenFirstInteractive } from "@/lib/offline/firstInteractive";

/**
 * Mounted once in layout.tsx. Runs fullSync() on first
 * mount, plus the reconnect triggers in syncReconnect.ts, loaded after first
 * interactive so they stay out of first load. While the app stays open in
 * front, syncReconnect.ts also runs a quiet fetch at 20 s, 1 min, then every
 * 5 min. The trigger debounces bursts and retries a failed sync with backoff.
 * Session-end sync is triggered separately, inline in
 * src/app/session/[lessonId]/SessionPageClient.tsx.
 *
 * Also renders the sync status indicator: a small fixed-corner dot/label,
 * visible while syncing, on error, when sync needs sign-in, or when there is
 * a notice (silent the rest of the time, including the common "sync off, no
 * env configured" case).
 */

export default function SyncBoot() {
  const [status, setStatus] = useState<SyncState>({
    status: "idle",
    backend: "github",
    accountEmail: null,
    lastSyncAt: null,
    lastError: null,
    detail: null,
    notice: null,
  });
  const [reloadFailed, setReloadFailed] = useState(false);
  useEffect(() => {
    const unsubscribe = subscribeSyncStatus(setStatus);
    const available = syncBackendAvailable();

    let stopLoading: (() => void) | undefined;
    let stopReconnect: (() => void) | undefined;
    const stopWaiting = available
      ? whenFirstInteractive(() => {
          stopLoading = loadWithRetry(
            () => import("@/lib/syncReconnect"),
            ({ startSyncReconnect }) => {
              stopReconnect = startSyncReconnect();
            },
          );
        }, undefined, getActiveAccountId() !== ANONYMOUS_ACCOUNT_ID)
      : undefined;

    // Repair locally poisoned timestamps BEFORE the first push, then sync.
    // Devices that studied under the old warping fast-forward clock hold
    // future-dated events the server permanently rejects; one of them was
    // enough to wedge the whole queue, and no in-app action could clear it
    // (Danger Zone reset only appends). This heals such a device on a plain
    // reload — see events.ts healOutOfRangeEventTimestamps.
    void (async () => {
      try {
        const healed = await healOutOfRangeEventTimestamps();
        if (healed.repaired > 0) invalidate();
      } catch {
        // A heal failure must never block sync: at worst the device stays in
        // the state it was already in, and the next boot retries.
      }
      // Retry events parked by a validation gap this build has since closed.
      // A deploy is exactly when that becomes possible, and nothing else ever
      // reconsiders a parked event — see releaseQuarantinedOnce.
      await releaseQuarantinedOnce();
      if (available) await fullSync();
    })();

    return () => {
      unsubscribe();
      stopWaiting?.();
      stopLoading?.();
      stopReconnect?.();
    };
  }, []);

  const pathname = usePathname();
  if (!syncBackendAvailable()) return null;
  const reloadApp = () => {
    setReloadFailed(false);
    try {
      if (typeof window === "undefined" || typeof window.location?.reload !== "function") {
        setReloadFailed(true);
        return;
      }
      window.location.reload();
    } catch {
      setReloadFailed(true);
    }
  };
  const isError = status.status === "error";
  const needsSignIn = !isError && status.status === "needs-sign-in";
  const isPaused = status.status === "paused";
  const isNotice = !isError && !needsSignIn && !isPaused && status.notice !== null;
  const isSyncing = !isError && !needsSignIn && !isNotice && status.status === "syncing";
  if (pathname === "/login" || pathname.startsWith("/login/") || pathname === "/signup") return null;
  if (status.updateRequired) {
    return (
      <section
        role="alert"
        aria-labelledby="sync-update-required-heading"
        className="fixed bottom-3 right-3 z-50 flex max-w-[min(28rem,calc(100vw-1.5rem))] flex-col gap-2 rounded-xl border-2 bg-(--color-surface-raised) px-4 py-3 text-sm shadow-[0_4px_16px_rgba(0,0,0,.35)]"
        style={{ color: "var(--color-text)", borderColor: "var(--color-grade-again)" }}
      >
        <h2
          id="sync-update-required-heading"
          className="text-base font-bold"
          style={{ color: "var(--color-grade-again)" }}
        >
          Update required
        </h2>
        <p style={{ color: "var(--color-text-dim)" }}>
          Report sync is paused so this device does not send or merge report data with an incompatible version.
        </p>
        {status.updateRequired === "server" ? (
          <p style={{ color: "var(--color-text-dim)" }}>
            A compatible server may also be needed if reloading does not help; an operator may need to update it.
          </p>
        ) : null}
        <button
          type="button"
          onClick={reloadApp}
          className="mt-1 inline-flex min-h-10 w-fit items-center rounded-md px-3 py-1.5 font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
          style={{ background: "var(--color-accent-pop)", color: "var(--color-text)" }}
        >
          Reload app
        </button>
        {reloadFailed ? (
          <p role="status" className="font-semibold" style={{ color: "var(--color-grade-again)" }}>
            Could not reload the app. Close and reopen it, then try again.
          </p>
        ) : null}
      </section>
    );
  }
  if (!isError && !needsSignIn && !isPaused && !isNotice && !isSyncing) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-3 right-3 z-50 flex max-w-[min(22rem,calc(100vw-1.5rem))] items-center gap-1.5 rounded-full bg-(--color-surface-raised) px-2.5 py-1 text-[11px] font-semibold shadow-[0_4px_16px_rgba(0,0,0,.35)] pointer-events-none"
      style={{ color: isError ? "var(--color-grade-again)" : needsSignIn || isPaused || isNotice ? "var(--color-cloudberry)" : "var(--color-text-dim)" }}
    >
      <span
        aria-hidden
        className={`h-[7px] w-[7px] shrink-0 rounded-full ${isError || needsSignIn || isPaused || isNotice ? "" : "animate-pulse"}`}
        style={{
          background: isError ? "var(--color-grade-again)" : needsSignIn || isPaused || isNotice ? "var(--color-cloudberry)" : "var(--color-accent-pop)",
        }}
      />
      <span className={isPaused ? "min-w-0 break-words" : "min-w-0 truncate"}>
        {isError ? (
          "Sync error"
        ) : needsSignIn ? (
          <a
            href="/login"
            className="pointer-events-auto inline-flex min-h-6 w-fit items-center underline font-bold rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
            style={{ color: "var(--color-cloudberry)" }}
          >
            Sign in to sync progress
          </a>
        ) : isPaused ? (
          status.detail
        ) : isNotice ? (
          status.notice && syncNoticeText(status.notice)
        ) : (
          status.detail ?? "Syncing…"
        )}
      </span>
      {isNotice ? (
        <button
          type="button"
          onClick={clearSyncNotice}
          aria-label="Dismiss sync notice"
          className="pointer-events-auto shrink-0 rounded-full px-1 text-(--color-text-dim)"
        >
          &times;
        </button>
      ) : null}
    </div>
  );
}
