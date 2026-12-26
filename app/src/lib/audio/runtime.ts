import {
  cachedContentIndex,
  findLessonMeta,
  type ContentIndex,
  type LessonMember,
} from "../content";
import {
  audioKey,
  cardLessonResolver,
  matchEntry,
  type CardLessonResolver,
} from "./cardLessons";
import {
  audioBaseUrl,
  audioBuildEnabled,
  RUNTIME_MARKER,
  type AudioEntry,
  type AudioPointer,
} from "./contract";
import { createAudioOffline } from "./offlineAccounting";
import { prefetchLesson } from "./prefetch";
import {
  createAudioStore,
  createLimiter,
  type AudioStore,
  type AudioStoreDeps,
} from "./store";

export interface AudioSession {
  lang: string;
  sessionId: string;
  generation: number;
}

export interface AudioSink {
  arm(generation: number, key: string, url: string, d: number): void;
  unarm(key: string): void;
  heldUrl(): string | null;
}

export interface AudioRuntimeDeps {
  store: AudioStore;
  index(lang: string): ContentIndex | undefined;
  idle(signal: AbortSignal): Promise<void>;
  createObjectURL(b: Blob): string;
  revokeObjectURL(u: string): void;
}

export interface AudioRuntime {
  start(s: AudioSession): void;
  stop(generation: number): void;
  cardShown(generation: number, member: LessonMember): void;
  cardHidden(generation: number, key: string): void;
  mediaFailed(key: string, url: string): void;
  released(url: string): void;
}

interface ShownCard {
  users: number;
  lastShown: number;
}

interface LiveSession extends AudioSession {
  controller: AbortController;
  resolver: CardLessonResolver | null;
  lessonId: string | null;
  shown: Map<string, ShownCard>;
  prefetchStarted: boolean;
}

interface ArmedClip {
  generation: number;
  key: string;
  url: string;
  d: number;
  lang: string;
  pointer: AudioPointer;
  entry: AudioEntry;
  lastShown: number;
}

export function createAudioRuntime(
  sink: AudioSink,
  deps: AudioRuntimeDeps,
): AudioRuntime {
  const sessions = new Map<number, LiveSession>();
  const pointers = new Map<string, Promise<AudioPointer | null>>();
  const armed = new Map<string, ArmedClip>();
  const deferredRevocations = new Set<string>();
  const missing = new Set<string>();
  let shownSequence = 0;

  function pointerFor(lang: string): Promise<AudioPointer | null> {
    let pending = pointers.get(lang);
    if (pending === undefined) {
      const attempt: Promise<AudioPointer | null> = Promise.resolve()
        .then(() => deps.store.pointer(lang))
        .catch(() => null)
        .then((pointer: AudioPointer | null): AudioPointer | null => {
          // Never keep a null here; the store keeps definitive answers and backs off transient ones.
          if (pointer === null && pointers.get(lang) === attempt) pointers.delete(lang);
          return pointer;
        });
      pointers.set(lang, attempt);
      pending = attempt;
    }
    return pending;
  }

  function live(session: LiveSession): boolean {
    return (
      sessions.get(session.generation) === session &&
      !session.controller.signal.aborted
    );
  }

  function current(
    session: LiveSession,
    key: string,
    shown: ShownCard,
  ): boolean {
    return (
      live(session) &&
      session.shown.get(key) === shown &&
      shown.users > 0 &&
      !missing.has(key)
    );
  }

  function retire(url: string): void {
    if (sink.heldUrl() === url) {
      deferredRevocations.add(url);
    } else {
      deps.revokeObjectURL(url);
    }
  }

  function discard(clip: ArmedClip): void {
    armed.delete(clip.key);
    sink.unarm(clip.key);
    retire(clip.url);
  }

  function trimArmed(): void {
    while (armed.size > 6) {
      let oldest: ArmedClip | undefined;
      for (const clip of armed.values()) {
        if (oldest === undefined || clip.lastShown < oldest.lastShown) {
          oldest = clip;
        }
      }
      if (oldest === undefined) return;
      discard(oldest);
    }
  }

  function beginPrefetch(
    session: LiveSession,
    pointer: AudioPointer,
  ): void {
    const lessonId = session.lessonId;
    if (!live(session) || session.prefetchStarted || lessonId === null) {
      return;
    }
    session.prefetchStarted = true;
    void Promise.resolve()
      .then(() => {
        if (live(session)) return deps.idle(session.controller.signal);
      })
      .then(() => {
        if (!live(session)) return;
        return prefetchLesson(
          deps.store,
          session.lang,
          pointer,
          lessonId,
          session.controller.signal,
        );
      })
      .catch(() => {
        // Audio prefetch never blocks the lesson.
      });
  }

  async function loadShown(
    session: LiveSession,
    member: LessonMember,
    key: string,
    shown: ShownCard,
    lessonId: string,
  ): Promise<void> {
    const pointer = await pointerFor(session.lang);
    if (pointer === null || !current(session, key, shown)) return;

    try {
      const manifest = await deps.store.manifest(
        session.lang,
        pointer,
        lessonId,
        session.controller.signal,
      );
      if (manifest === null || !current(session, key, shown)) return;

      const entry = matchEntry(manifest, member, session.lang);
      if (entry === null) return;

      const blob = await deps.store.clip(
        session.lang,
        pointer,
        entry,
        session.controller.signal,
      );
      if (blob === null || !current(session, key, shown)) return;

      const clip: ArmedClip = {
        generation: session.generation,
        key,
        url: deps.createObjectURL(blob),
        d: entry.d,
        lang: session.lang,
        pointer,
        entry,
        lastShown: shown.lastShown,
      };
      armed.set(key, clip);
      trimArmed();
      if (armed.get(key) === clip && current(session, key, shown)) {
        sink.arm(session.generation, key, clip.url, clip.d);
      }
    } finally {
      // After the shown card settles, prefetch the session's own lesson,
      // including when the shown card was injected from another lesson.
      beginPrefetch(session, pointer);
    }
  }

  const runtime: AudioRuntime = {
    start(s: AudioSession): void {
      const previous = sessions.get(s.generation);
      if (
        previous?.lang === s.lang &&
        previous.sessionId === s.sessionId
      ) {
        return;
      }
      if (previous !== undefined) runtime.stop(s.generation);

      const index = deps.index(s.lang);
      const session: LiveSession = {
        ...s,
        controller: new AbortController(),
        resolver: index === undefined ? null : cardLessonResolver(index),
        lessonId: index === undefined
          ? null
          : findLessonMeta(index, s.sessionId)?.id ?? null,
        shown: new Map<string, ShownCard>(),
        prefetchStarted: false,
      };
      sessions.set(s.generation, session);
      void pointerFor(s.lang);
    },

    stop(generation: number): void {
      const session = sessions.get(generation);
      if (session === undefined) return;
      sessions.delete(generation);
      session.controller.abort();
      session.shown.clear();
      for (const clip of armed.values()) {
        if (clip.generation === generation) discard(clip);
      }
    },

    cardShown(generation: number, member: LessonMember): void {
      const session = sessions.get(generation);
      if (session === undefined || !live(session)) return;
      const key = audioKey(session.lang, member);
      if (missing.has(key)) return;
      const lessonId = session.resolver?.lessonFor(
        session.sessionId,
        member.nid,
      );
      if (lessonId === undefined || lessonId === null) {
        if (session.lessonId !== null) {
          void pointerFor(session.lang)
            .then((pointer: AudioPointer | null): void => {
              if (pointer !== null) beginPrefetch(session, pointer);
            })
            .catch(() => {
              // An unmapped card must not block lesson audio prefetch.
            });
        }
        return;
      }

      let shown = session.shown.get(key);
      if (shown === undefined) {
        shown = { users: 1, lastShown: ++shownSequence };
        session.shown.set(key, shown);
      } else {
        shown.users += 1;
        shown.lastShown = ++shownSequence;
      }

      const cached = armed.get(key);
      if (cached !== undefined) {
        cached.generation = generation;
        cached.lastShown = shown.lastShown;
        sink.arm(generation, key, cached.url, cached.d);
        beginPrefetch(session, cached.pointer);
        return;
      }
      if (shown.users > 1) return;

      void loadShown(session, member, key, shown, lessonId).catch(() => {
        // Missing, aborted or unavailable audio stays silent.
      });
    },

    cardHidden(generation: number, key: string): void {
      const session = sessions.get(generation);
      const shown = session?.shown.get(key);
      if (session === undefined || shown === undefined) return;
      shown.users -= 1;
      if (shown.users === 0) session.shown.delete(key);
      // Keep ready URLs in the bounded memory cache for replay.
    },

    mediaFailed(key: string, url: string): void {
      const clip = armed.get(key);
      if (clip === undefined || clip.url !== url) return;
      missing.add(key);
      discard(clip);
      void Promise.resolve()
        .then(() => deps.store.dropClip(clip.lang, clip.pointer, clip.entry))
        .catch(() => {
          // Losing persistence does not affect the card.
        });
    },

    released(url: string): void {
      if (!deferredRevocations.has(url) || sink.heldUrl() === url) return;
      deferredRevocations.delete(url);
      deps.revokeObjectURL(url);
    },
  };

  // Keep the measurement marker in the runtime's emitted chunk.
  return Object.assign(runtime, { marker: RUNTIME_MARKER });
}

function idle(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve: () => void): void => {
    let cancel: () => void = (): void => {};

    function finish(): void {
      signal.removeEventListener("abort", finish);
      cancel();
      resolve();
    }

    signal.addEventListener("abort", finish, { once: true });
    if (
      typeof requestIdleCallback === "function" &&
      typeof cancelIdleCallback === "function"
    ) {
      const id = requestIdleCallback(finish, { timeout: 2_000 });
      cancel = (): void => cancelIdleCallback(id);
    } else {
      const id = setTimeout(finish, 300);
      cancel = (): void => clearTimeout(id);
    }
    if (signal.aborted) finish();
  });
}

export default function createDefaultRuntime(sink: AudioSink): AudioRuntime {
  let cacheStorage: CacheStorage | null = null;
  let storage: AudioStoreDeps["storage"] = null;
  try {
    cacheStorage = typeof caches === "undefined" ? null : caches;
  } catch {
    // Browser persistence can be unavailable even when the API exists.
  }
  try {
    storage = typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Online audio still works without local storage.
  }

  return createAudioRuntime(sink, {
    store: createAudioStore({
      baseUrl: audioBuildEnabled() ? audioBaseUrl() ?? "" : "",
      fetch: (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => fetch(input, init),
      caches: cacheStorage,
      storage,
      offline: createAudioOffline(),
      limiter: createLimiter(4),
    }),
    index: cachedContentIndex,
    idle,
    createObjectURL: (blob: Blob): string => URL.createObjectURL(blob),
    revokeObjectURL: (url: string): void => URL.revokeObjectURL(url),
  });
}
