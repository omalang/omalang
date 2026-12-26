import type { LessonMember } from "../content";
import { afterArrival } from "../optimisticAdvance";
import { audioKey } from "./cardLessons";
import { audioBuildEnabled } from "./flags";
import { beginWordSound } from "./playing";
import {
  audioOffOnDevice,
  idle,
  type AudioRegistryDeps,
  type CardAudioElement,
  type CardAudioState,
} from "./armed";
import { createRetryGate } from "./retryGate";
import type { AudioRuntime, AudioSession, AudioSink } from "./runtime";

interface MountedCard {
  member: LessonMember;
  generation: number | null;
  key: string | null;
  reported: boolean;
}

interface ArmedClip {
  generation: number;
  url: string;
  d: number;
}

interface PlayAttempt {
  id: number;
  key: string;
  url: string;
  failed: boolean;
  endSound: () => void;
  cleanupSound: () => void;
}

/** Browser boundaries are injected so lifecycle and playback work in node tests. */
export function createAudioRegistry(deps: AudioRegistryDeps) {
  const listeners = new Set<() => void>();
  const mounted = new Set<MountedCard>();
  const armed = new Map<string, ArmedClip>();
  const answered = new Map<string, Map<symbol, boolean>>();
  let session: AudioSession | null = null;
  let generation = 0;
  let revision = 0;
  let runtime: AudioRuntime | null = null;
  const gate = createRetryGate();
  let loading: Promise<AudioRuntime | null> | null = null;
  let started: number | null = null;
  let element: CardAudioElement | null = null;
  let sequence = 0;
  let current: PlayAttempt | null = null;

  function notify(): void {
    revision += 1;
    for (const listener of listeners) listener();
  }

  function live(g: number): boolean {
    return session?.generation === g;
  }

  const sink: AudioSink = {
    arm(g: number, key: string, url: string, d: number): void {
      if (!live(g) || !deps.enabled()) return;
      armed.set(key, { generation: g, url, d });
      notify();
    },
    unarm(key: string): void {
      if (armed.delete(key)) notify();
    },
    heldUrl(): string | null {
      return element?.src || null;
    },
  };

  function ready(): Promise<AudioRuntime | null> {
    if (loading === null) {
      // After a failed import, wait out the backoff; a later mount or session asks again.
      if (!gate.open()) return Promise.resolve(null);
      const attempt: Promise<AudioRuntime | null> = Promise.resolve()
        .then(() => deps.afterArrival())
        .then(() => deps.idle())
        .then(async (): Promise<AudioRuntime | null> => {
          if (!deps.enabled()) {
            // Switched off during the waits: keep nothing, so a later mount can load.
            if (loading === attempt) loading = null;
            return null;
          }
          const createRuntime = await deps.loadRuntime();
          runtime = createRuntime(sink);
          gate.succeed();
          return runtime;
        })
        .catch((): AudioRuntime | null => {
          if (runtime !== null) return runtime;
          gate.fail();
          if (loading === attempt) loading = null;
          return null;
        });
      loading = attempt;
    }
    return loading;
  }

  function report(g: number): void {
    void ready()
      .then((loaded: AudioRuntime | null): void => {
        if (loaded === null || !live(g) || !deps.enabled()) return;
        const active = session;
        if (active === null) return;
        if (started !== g) {
          loaded.start(active);
          started = g;
        }
        for (const card of mounted) {
          if (card.generation !== g || card.reported) continue;
          card.reported = true;
          loaded.cardShown(g, card.member);
        }
      })
      .catch(() => {
        // Audio must not interrupt a card or produce an unhandled rejection.
      });
  }

  function unregister(active: AudioSession): void {
    if (session !== active) return;
    if (current !== null) finishAttemptSound(current);
    session = null;
    current = null;
    for (const card of mounted) {
      if (card.generation !== active.generation) continue;
      card.generation = null;
      card.key = null;
      card.reported = false;
    }
    if (started === active.generation) {
      started = null;
      runtime?.stop(active.generation);
    }
    for (const [key, clip] of armed) {
      if (clip.generation === active.generation) armed.delete(key);
    }
    notify();
  }

  function registerSession(
    input: Omit<AudioSession, "generation">,
  ): () => void {
    if (!deps.enabled()) return (): void => {};
    if (session !== null) unregister(session);
    const active: AudioSession = { ...input, generation: ++generation };
    session = active;
    for (const card of mounted) {
      card.generation = active.generation;
      card.key = audioKey(active.lang, card.member);
      card.reported = false;
    }
    notify();
    if (mounted.size > 0) report(active.generation);
    return (): void => unregister(active);
  }

  function mountCard(member: LessonMember): () => void {
    if (!deps.enabled()) return (): void => {};
    const active = session;
    const card: MountedCard = {
      member,
      generation: active?.generation ?? null,
      key: active === null ? null : audioKey(active.lang, member),
      reported: false,
    };
    mounted.add(card);
    if (active !== null) report(active.generation);

    return (): void => {
      if (!mounted.delete(card)) return;
      if (
        card.reported &&
        card.generation !== null &&
        card.key !== null &&
        live(card.generation)
      ) {
        runtime?.cardHidden(card.generation, card.key);
      }
    };
  }

  function publishAnswered(
    member: Pick<LessonMember, "nid">,
    value: boolean,
  ): () => void {
    const token = Symbol();
    let values = answered.get(member.nid);
    if (values === undefined) {
      values = new Map<symbol, boolean>();
      answered.set(member.nid, values);
    }
    values.set(token, value);
    notify();

    return (): void => {
      const currentValues = answered.get(member.nid);
      if (!currentValues?.delete(token)) return;
      if (currentValues.size === 0) answered.delete(member.nid);
      notify();
    };
  }

  function getCardState(member: LessonMember): CardAudioState {
    const key = session === null ? null : audioKey(session.lang, member);
    const clip = key === null ? undefined : armed.get(key);
    const values = answered.get(member.nid);
    return {
      key,
      armed: clip !== undefined && live(clip.generation),
      answered: values !== undefined && [...values.values()].some(Boolean),
    };
  }

  function failed(attempt: PlayAttempt, error: unknown): void {
    attempt.endSound();
    if (current !== attempt || attempt.failed) return;
    const name = (
      error !== null && typeof error === "object" && "name" in error
    ) ? error.name : null;
    if (name === "AbortError" || name === "NotAllowedError") return;
    attempt.failed = true;
    try {
      runtime?.mediaFailed(attempt.key, attempt.url);
    } catch {
      // Playback failure handling must remain silent.
    }
  }

  function finishAttemptSound(attempt: PlayAttempt): void {
    attempt.cleanupSound();
    attempt.endSound();
  }

  function playArmed(key: string): void {
    const clip = armed.get(key);
    if (clip === undefined || !live(clip.generation) || !deps.enabled()) return;
    if (current !== null) finishAttemptSound(current);
    const endSound = beginWordSound();
    let cleaned = false;
    let cleanedListeners = false;
    let pauseBound = false;
    const cleanupListeners = (): void => {
      if (cleanedListeners) return;
      cleanedListeners = true;
      const playback = element as unknown as {
        removeEventListener?: (type: string, listener: () => void) => void;
      } | null;
      playback?.removeEventListener?.("ended", onSoundEnd);
      playback?.removeEventListener?.("pause", onSoundEnd);
      playback?.removeEventListener?.("error", onSoundEnd);
    };
    const finishSound = (): void => {
      if (cleaned) return;
      cleaned = true;
      cleanupListeners();
      endSound();
    };
    const onSoundEnd = (): void => finishSound();
    const attempt: PlayAttempt = {
      id: ++sequence,
      key,
      url: clip.url,
      failed: false,
      endSound: finishSound,
      cleanupSound: cleanupListeners,
    };
    current = attempt;
    try {
      if (element === null) {
        element = deps.createAudio();
        element.preload = "auto";
        element.addEventListener("error", (): void => {
          const active = current;
          if (active !== null && element?.src === active.url) {
            failed(active, new Error("Media error"));
          }
        });
      }
      const playback = element as unknown as {
        addEventListener(type: string, listener: () => void): void;
        removeEventListener?: (type: string, listener: () => void) => void;
      };
      if (typeof playback.removeEventListener === "function") {
        playback.addEventListener("ended", onSoundEnd);
        playback.addEventListener("error", onSoundEnd);
      }
      element.pause();
      if (element.src !== clip.url) {
        const old = element.src;
        element.src = clip.url;
        if (old) runtime?.released(old);
      }
      element.currentTime = 0;
      element.playbackRate = 1;
      // Keep play inside the trusted click task; nothing above is awaited.
      // "pause" is bound only once playback has started, so the pause() call
      // above (or a queued pause event from an older clip) cannot end the sound.
      void element.play().then(
        (): void => {
          if (cleaned || current !== attempt || pauseBound) return;
          if (
            typeof playback.addEventListener === "function" &&
            typeof playback.removeEventListener === "function"
          ) {
            pauseBound = true;
            playback.addEventListener("pause", onSoundEnd);
          }
        },
        (error: unknown): void => failed(attempt, error),
      );
    } catch (error: unknown) {
      failed(attempt, error);
    }
  }

  return {
    sink,
    registerSession,
    mountCard,
    publishAnswered,
    getCardState,
    playArmed,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    getSnapshot(): number {
      return revision;
    },
  };
}

/** The session registry armed.ts loads lazily; the runtime keeps its own arrival and idle wait. */
export const registry = createAudioRegistry({
  enabled: (): boolean => audioBuildEnabled() && !audioOffOnDevice(),
  afterArrival,
  idle,
  loadRuntime: async (): Promise<(sink: AudioSink) => AudioRuntime> =>
    (await import("./runtime")).default,
  createAudio: (): CardAudioElement => new Audio(),
});
