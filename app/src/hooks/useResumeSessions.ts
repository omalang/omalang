"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { LanguageCode } from "@/lib/content";
import { getStoredLanguage } from "@/lib/content";
import { getActiveAccountId } from "@/lib/localNamespace";
import { subscribeDerivationRevision } from "@/lib/scheduler";
import { listResumeCandidates, type ResumeCandidate } from "@/lib/sessionResumeDiscovery";

export type DiscoveryKey = { language: string; owner: string; lessonId?: string };
export type DiscoveryState = { key: DiscoveryKey | null; generation: number;
  phase: "idle" | "reading" | "settled"; rows: ResumeCandidate[]; error: string | null; checked: boolean };
export type DiscoveryEvent =
  | { type: "key"; key: DiscoveryKey }
  | { type: "start"; generation: number }
  | { type: "success"; generation: number; key: DiscoveryKey; rows: ResumeCandidate[] }
  | { type: "failure"; generation: number; key: DiscoveryKey };

export const DISCOVERY_ERROR = "Saved sessions couldn’t be checked in this browser.";

export const INITIAL_DISCOVERY: DiscoveryState = { key: null, generation: 0, phase: "idle", rows: [], error: null, checked: false };

export function sameKey(a: DiscoveryKey | null, b: DiscoveryKey | null): boolean {
  if (!a || !b) return false;
  return a.language === b.language && a.owner === b.owner && (a.lessonId ?? null) === (b.lessonId ?? null);
}

export function discoveryReducer(s: DiscoveryState, e: DiscoveryEvent): DiscoveryState {
  switch (e.type) {
    case "key":
      if (sameKey(s.key, e.key)) return s;
      return { key: e.key, generation: s.generation, phase: "idle", rows: [], error: null, checked: false };
    case "start":
      return { ...s, generation: e.generation, phase: "reading" };
    case "success":
      if (e.generation !== s.generation || !sameKey(e.key, s.key)) return s;
      return { ...s, phase: "settled", rows: e.rows, error: null, checked: true };
    case "failure":
      if (e.generation !== s.generation || !sameKey(e.key, s.key)) return s;
      return { ...s, phase: "settled", rows: [], error: DISCOVERY_ERROR, checked: true };
  }
}

export function resumeView(s: DiscoveryState, current: DiscoveryKey): { rows: ResumeCandidate[]; error: string | null; checked: boolean } {
  if (!sameKey(s.key, current)) return { rows: [], error: null, checked: false };
  return { rows: s.rows, error: s.error, checked: s.checked };
}

/** Discovery retains headers only. The session runtime still decides compatibility. */
export function useResumeSessions(language: LanguageCode | null, lessonId?: string, refreshKey?: string) {
  const [state, dispatch] = useReducer(discoveryReducer, INITIAL_DISCOVERY);
  const [revision, setRevision] = useState(0);
  const request = useRef(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const owner = getActiveAccountId();
  useEffect(() => {
    if (!language) return;
    let cancelled = false;
    let pending = false;
    let again = false;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const generation = ++request.current;
    const key: DiscoveryKey = { language, owner, lessonId };
    dispatch({ type: "key", key });
    dispatch({ type: "start", generation });
    const current = () => !cancelled && request.current === generation && getActiveAccountId() === owner;
    const read = async () => {
      if (!current() || document.visibilityState === "hidden") return;
      if (pending) { again = true; return; }
      pending = true;
      try {
        if (getStoredLanguage() !== language) return;
        const rows = await listResumeCandidates(language);
        if (!current() || getStoredLanguage() !== language) return;
        const selected = lessonId ? rows.filter(row => row.lessonId === lessonId) : rows;
        dispatch({ type: "success", generation, key, rows: selected });
        if (expiry) clearTimeout(expiry);
        const next = Math.min(...selected.map(row => row.expiresAt));
        if (Number.isFinite(next)) expiry = setTimeout(() => void read(), Math.max(1, Math.min(next - Date.now() + 10, 2_147_483_647)));
      } catch {
        if (current()) dispatch({ type: "failure", generation, key });
      } finally {
        pending = false;
        if (again) { again = false; void read(); }
      }
    };
    const visibleRead = () => { void read(); };
    void read();
    const unsubscribe = subscribeDerivationRevision(visibleRead);
    window.addEventListener("focus", visibleRead);
    window.addEventListener("pageshow", visibleRead);
    document.addEventListener("visibilitychange", visibleRead);
    // Checkpoint-only changes do not emit scheduler revisions, including another tab's completion.
    const interval = setInterval(visibleRead, 10_000);
    return () => {
      cancelled = true;
      if (expiry) clearTimeout(expiry);
      clearInterval(interval);
      unsubscribe();
      window.removeEventListener("focus", visibleRead);
      window.removeEventListener("pageshow", visibleRead);
      document.removeEventListener("visibilitychange", visibleRead);
    };
  }, [language, lessonId, refreshKey, owner, revision]);
  const view = language ? resumeView(state, { language, owner, lessonId }) : { rows: [], error: null, checked: false };
  return {rows: view.rows, error: view.error, refresh, checked: view.checked};
}
