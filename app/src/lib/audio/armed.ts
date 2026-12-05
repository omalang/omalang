"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { LessonMember } from "../content";
import { afterArrival } from "../optimisticAdvance";
import { speechBuildEnabled, speechOffOnDevice } from "./browserSpeech";
import type { AudioRuntime, AudioSession, AudioSink } from "./runtime";

export interface CardAudioState {
  key: string | null;
  armed: boolean;
  answered: boolean;
}

export interface CardAudioElement {
  preload: string;
  src: string;
  currentTime: number;
  playbackRate: number;
  pause(): void;
  play(): Promise<void>;
  addEventListener(type: "error", listener: () => void): void;
}

export interface AudioRegistryDeps {
  enabled(): boolean;
  afterArrival(): Promise<void>;
  idle(): Promise<void>;
  loadRuntime(): Promise<(sink: AudioSink) => AudioRuntime>;
  createAudio(): CardAudioElement;
}

type AudioRegistry = typeof import("./registry").registry;

/** The lazily loaded button view: its render, click and voice code. */
export type CardAudioView = typeof import("../../components/CardAudioButtonView");

export function audioOffOnDevice(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return speechOffOnDevice(window.localStorage);
  } catch {
    // A blocked storage getter counts as not off, as in
    return false;
  }
}

export function idle(): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback((): void => resolve(), { timeout: 2_000 });
    } else {
      setTimeout(resolve, 300);
    }
  });
}

/*
 * First-load facade (A6d). The registry (registry.ts) and the button view load
 * together, once a card has mounted and arrived and the main thread is idle.
 * Until then calls are held in call order, and no button can show.
 */
const listeners = new Set<() => void>();
const held: ((loaded: AudioRegistry) => void)[] = [];
let revision = 0;
let registry: AudioRegistry | null = null;
let view: CardAudioView | null = null;
let loading: Promise<void> | null = null;

function notify(): void {
  revision += 1;
  for (const listener of listeners) listener();
}

/** Loads the lazy audio UI once; tests await it to render the loaded view. */
export function loadCardAudio(): Promise<void> {
  if (loading === null) {
    loading = afterArrival()
      .then(idle)
      .then(async (): Promise<void> => {
        // A kill switch that turned on during the waits loads nothing; a later mount retries.
        if (!speechBuildEnabled() || audioOffOnDevice()) {
          loading = null;
          return;
        }
        const [loaded, ui] = await Promise.all([
          import("./registry"),
          import("../../components/CardAudioButtonView"),
        ]);
        registry = loaded.registry;
        view = ui;
        for (const run of held.splice(0)) run(loaded.registry);
        loaded.registry.subscribe(notify);
        notify();
      })
      .catch((): void => {
        // Without its lazy code a card keeps only the hidden marker.
      });
  }
  return loading;
}

/** Applies a call now, or holds it until the load; a cleanup before then drops it. */
function defer(apply: (loaded: AudioRegistry) => () => void): () => void {
  if (registry !== null) return apply(registry);
  let cleanup: (() => void) | null = null;
  const run = (loaded: AudioRegistry): void => {
    cleanup = apply(loaded);
  };
  held.push(run);
  return (): void => {
    const index = held.indexOf(run);
    if (index === -1) cleanup?.();
    else held.splice(index, 1);
  };
}

export function cardAudioView(): CardAudioView | null {
  return view;
}

export function registerSession(
  input: Omit<AudioSession, "generation">,
): () => void {
  return defer((loaded: AudioRegistry): (() => void) => loaded.registerSession(input));
}

/** A mounted card is the only load trigger, never the session's loading screen. */
export function mountCard(member: LessonMember): () => void {
  if (speechBuildEnabled() && !audioOffOnDevice()) void loadCardAudio();
  return defer((loaded: AudioRegistry): (() => void) => loaded.mountCard(member));
}

export function publishAudioAnswered(
  member: Pick<LessonMember, "nid">,
  value: boolean,
): () => void {
  return defer(
    (loaded: AudioRegistry): (() => void) => loaded.publishAnswered(member, value),
  );
}

export function getCardAudioState(member: LessonMember): CardAudioState {
  return registry?.getCardState(member) ?? { key: null, armed: false, answered: false };
}

/** Never deferred: only a loaded view shows a button, so a press stays in its click task. */
export function playArmed(key: string): void {
  registry?.playArmed(key);
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

export function getAudioSnapshot(): number {
  return revision;
}

function serverSnapshot(): number {
  return 0;
}

export function useCardAudioState(member: LessonMember): CardAudioState {
  useSyncExternalStore(subscribe, getAudioSnapshot, serverSnapshot);
  return getCardAudioState(member);
}

export function useCardAudioSession(
  { lang, sessionId }: Omit<AudioSession, "generation">,
): void {
  useEffect(() => registerSession({ lang, sessionId }), [lang, sessionId]);
}

export function useAudioAnswered(member: LessonMember, value: boolean): void {
  useEffect(
    () => speechBuildEnabled() ? publishAudioAnswered(member, value) : undefined,
    [member.nid, value],
  );
}
