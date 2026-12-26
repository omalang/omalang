"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { clearContentCaches, type LanguageCode } from "@/lib/content";
import { closeEventStore, discardEventLogSnapshot } from "@/lib/events";
import { schedulingNow, getClockOffsetDays, subscribeClockOffset } from "@/lib/clock";
import {
  loadCourseStateSummary,
  clearCourseStateCache,
  type CourseStateSummary,
} from "@/lib/courseState";
import {
  getDerivationRevision,
  invalidate,
  subscribeDerivationRevision,
} from "@/lib/scheduler";

const MAX_TIMEOUT_MS = 2_147_483_647;

export interface CourseStateSummaryResult {
  summary: CourseStateSummary | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
  retry: () => void;
}

interface HookState {
  summary: CourseStateSummary | null;
  loading: boolean;
  error: string | null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function refreshOnReturn(
  visibilityState: string,
  discard: () => void,
  invalidate: () => void
): boolean {
  if (visibilityState !== "visible") return false;
  discard();
  invalidate();
  return true;
}

/**
 * Reactive bridge around the shared snapshot: scheduler events, due-time
 * boundaries, tab visibility, and language changes all trigger revalidation.
 */
export function useCourseStateSummary(
  language: LanguageCode | null
): CourseStateSummaryResult {
  const revision = useSyncExternalStore(
    subscribeDerivationRevision,
    getDerivationRevision,
    getDerivationRevision
  );
  const requestIdRef = useRef(0);
  const [state, setState] = useState<HookState>({
    summary: null,
    loading: language !== null,
    error: null,
  });

  const refresh = useCallback(() => {
    const requestId = ++requestIdRef.current;
    if (!language) {
      setState({ summary: null, loading: false, error: null });
      return;
    }

    setState((previous) => ({
      summary: previous.summary?.language === language ? previous.summary : null,
      loading: true,
      error: null,
    }));
    void loadCourseStateSummary(language)
      .then((summary) => {
        if (requestId !== requestIdRef.current) return;
        setState({ summary, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (requestId !== requestIdRef.current) return;
        setState((previous) => ({
          summary: previous.summary?.language === language ? previous.summary : null,
          loading: false,
          error: message(error),
        }));
      });
  }, [language]);

  useEffect(() => {
    void revision;
    refresh();
    return () => {
      requestIdRef.current++;
    };
  }, [refresh, revision]);

  const retry = useCallback(() => {
    requestIdRef.current++;
    // Detach a stalled open immediately; the next read gets a new handle.
    // Closing a superseded handle never changes the stored learning events.
    void closeEventStore().catch(() => {});
    clearContentCaches();
    clearCourseStateCache();
    invalidate();
    refresh();
  }, [refresh]);

  const activeSummary = state.summary?.language === language ? state.summary : null;

  useEffect(() => {
    if (!activeSummary || !Number.isFinite(activeSummary.expiresAt)) return;
    let timer: number | undefined;
    const arm = (delay: number) => {
      timer = window.setTimeout(() => {
        const remaining = activeSummary.expiresAt - schedulingNow();
        if (remaining > 0) arm(remaining);
        else refresh();
      }, Math.min(Math.max(0, delay), MAX_TIMEOUT_MS));
    };
    const rearm = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      arm(activeSummary.expiresAt - schedulingNow());
    };
    rearm();
    // A testing-clock change can keep the same cached summary yet move the boundary closer
    // in scheduling time; re-measure the delay so the boundary is not missed.
    const unsubscribe = subscribeClockOffset(rearm);
    return () => {
      unsubscribe();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeSummary, refresh]);

  useEffect(() => {
    const onVisibilityChange = () => {
      refreshOnReturn(document.visibilityState, discardEventLogSnapshot, invalidate);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  useEffect(() => {
    let offset = getClockOffsetDays();
    // The testing clock (Settings, maybe in another tab) moves "now"; only an
    // actual change refreshes, so unrelated storage events cost nothing.
    return subscribeClockOffset(() => {
      const next = getClockOffsetDays();
      if (next === offset) return;
      offset = next;
      refresh();
    });
  }, [refresh]);

  return {
    summary: activeSummary,
    loading: state.loading,
    error: state.error,
    refresh,
    retry,
  };
}
