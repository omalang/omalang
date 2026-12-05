"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { subscribeModalityOverrides } from "./modalityOverride";
import {
  suspensionFor,
  TYPING_MODALITY,
  type SuspendableModality,
} from "./suspendableModalities";

/** How often a live suspension re-renders to update its remaining time. */
const TICK_MS = 30_000;

export interface LiveSuspension {
  readonly active: boolean;
  readonly remainingMs: number;
}

/**
 * Live suspension state for one modality.
 *
 * The store snapshot is the `until` NUMBER rather than the suspension object,
 * because useSyncExternalStore compares snapshots by identity and a fresh
 * object every call would loop forever.
 *
 * A ticker is needed on top of the subscription: a suspension lapses by the
 * passage of time, and nothing writes to storage at the expiry instant, so no
 * store event would ever fire to announce it. The ticker only runs while a
 * suspension is live, and stops by itself once `until` reads back as null.
 */
export function useModalitySuspension(
  modality: SuspendableModality
): LiveSuspension {
  const until = useSyncExternalStore(
    subscribeModalityOverrides,
    () => suspensionFor(modality)?.until ?? null,
    () => null
  );
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [until]);

  const remainingMs = until === null ? 0 : until - now;
  return { active: until !== null && remainingMs > 0, remainingMs };
}

/**
 * Whether typing is usable right now, re-rendering the caller when a
 * suspension starts, is cancelled, or lapses.
 *
 * `standingPreference` is passed in rather than read here so the caller keeps
 * control of WHEN the preference is sampled. Sessions deliberately freeze it
 * at plan time; a suspension is the only part that moves live.
 */
export function useTypingAvailable(standingPreference: boolean): boolean {
  const { active } = useModalitySuspension(TYPING_MODALITY);
  return standingPreference && !active;
}
