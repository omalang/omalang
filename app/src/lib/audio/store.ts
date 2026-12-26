import {
  type AudioEntry,
  type AudioPointer,
  type LessonAudioManifest,
  clipUrl,
  manifestUrl,
  pointerUrl,
  validateManifest,
  validatePointer,
} from "./contract";
import { createRetryGate, type RetryGate } from "./retryGate";

export interface Limiter {
  run<T>(
    task: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
}

export interface AudioOfflineDeps {
  admitWrite(bytes: number): Promise<boolean>;
  noteWritten(url: string, bytes: number, lang: string, release: string): Promise<void>;
  protectedReleases(lang: string): Promise<ReadonlySet<string>>;
  dropRow(url: string): Promise<void>;
}

export interface AudioStoreDeps {
  baseUrl: string;
  fetch: typeof fetch;
  caches: CacheStorage | null;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  offline?: AudioOfflineDeps;
  limiter: Limiter;
}

export interface AudioStore {
  pointer(lang: string): Promise<AudioPointer | null>;
  manifest(
    lang: string,
    p: AudioPointer,
    lessonId: string,
    signal?: AbortSignal,
  ): Promise<LessonAudioManifest | null>;
  clip(
    lang: string,
    p: AudioPointer,
    e: AudioEntry,
    signal?: AbortSignal,
  ): Promise<Blob | null>;
  evictOtherReleases(lang: string, release: string): Promise<void>;
  dropClip(lang: string, p: AudioPointer, e: AudioEntry): Promise<void>;
}

function abortError(): DOMException {
  return new DOMException("Audio request aborted", "AbortError");
}

export function createLimiter(limit: number = 4): Limiter {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError("Audio concurrency must be a positive integer");
  }

  const queue: Array<() => void> = [];
  let running = 0;

  function pump(): void {
    while (running < limit && queue.length > 0) {
      queue.shift()?.();
    }
  }

  return {
    run<T>(
      task: (signal: AbortSignal) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      const taskSignal = signal ?? new AbortController().signal;
      if (taskSignal.aborted) return Promise.reject(abortError());

      return new Promise<T>((resolve, reject) => {
        function cancel(): void {
          const index = queue.indexOf(start);
          if (index === -1) return;
          queue.splice(index, 1);
          taskSignal.removeEventListener("abort", cancel);
          reject(abortError());
        }

        function start(): void {
          taskSignal.removeEventListener("abort", cancel);
          if (taskSignal.aborted) {
            reject(abortError());
            return;
          }
          running += 1;
          void Promise.resolve()
            .then(() => {
              if (taskSignal.aborted) throw abortError();
              return task(taskSignal);
            })
            .then(resolve, reject)
            .then(() => {
              running -= 1;
              pump();
            });
        }

        queue.push(start);
        taskSignal.addEventListener("abort", cancel, { once: true });
        pump();
      });
    },
  };
}

/** An audio request failed transiently or its retry window has not opened yet. */
class TransientAudioError extends Error {}

interface PointerRead {
  pointer: AudioPointer | null;
  transient: boolean;
}

interface SharedRequest<T> {
  controller: AbortController;
  promise: Promise<T | null>;
  users: number;
  settled: boolean;
}

/** Cancel the underlying work only when every waiting caller has cancelled. */
function shared<T>(
  requests: Map<string, SharedRequest<T>>,
  key: string,
  load: (signal: AbortSignal) => Promise<T | null>,
  signal?: AbortSignal,
): Promise<T | null> {
  if (signal?.aborted) return Promise.resolve(null);

  let request = requests.get(key);
  if (request?.controller.signal.aborted) {
    requests.delete(key);
    request = undefined;
  }
  if (request === undefined) {
    const pending: SharedRequest<T> = {
      controller: new AbortController(),
      promise: Promise.resolve(null),
      users: 0,
      settled: false,
    };
    let transient = false;
    pending.promise = Promise.resolve()
      .then(() => load(pending.controller.signal))
      .catch((error: unknown) => {
        transient = error instanceof TransientAudioError;
        return null;
      })
      .then((value) => {
        pending.settled = true;
        // An aborted or transient load (network failure, 5xx or closed gate) is not kept; the next caller asks again.
        if (pending.controller.signal.aborted || transient) {
          if (requests.get(key) === pending) requests.delete(key);
          return null;
        }
        return value;
      });
    requests.set(key, pending);
    request = pending;
  }

  const pending = request;
  pending.users += 1;
  return new Promise<T | null>((resolve) => {
    let finished = false;

    function finish(value: T | null): void {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", cancel);
      pending.users -= 1;
      if (pending.users === 0 && !pending.settled) {
        pending.controller.abort();
      }
      resolve(value);
    }

    function cancel(): void {
      finish(null);
    }

    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    void pending.promise.then(finish);
  });
}

function parseJson(text: string): unknown {
  try {
    const json: unknown = JSON.parse(text);
    return json;
  } catch {
    return null;
  }
}

function decodeJson(bytes: ArrayBuffer, cap: number): unknown {
  if (bytes.byteLength > cap) return null;
  try {
    return parseJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

async function responseJson(response: Response, cap: number): Promise<unknown> {
  return decodeJson(await response.arrayBuffer(), cap);
}

export function cacheName(lang: string, release: string): string {
  return `polku-audio-v1-${lang}-${release}`;
}

export async function evictEntry(
  url: string,
  storage?: CacheStorage | null,
): Promise<boolean> {
  try {
    const target =
      storage === undefined
        ? typeof caches === "undefined"
          ? null
          : caches
        : storage;
    if (target === null) return false;
    let deleted = false;
    const names = await target.keys();
    for (const name of names) {
      if (!name.startsWith("polku-audio-v1-")) continue;
      try {
        const cache = await target.open(name);
        if (await cache.delete(url)) deleted = true;
      } catch {
        return false;
      }
    }
    return deleted;
  } catch {
    return false;
  }
}

export function createAudioStore(deps: AudioStoreDeps): AudioStore {
  const pointers = new Map<string, Promise<AudioPointer | null>>();
  const manifests = new Map<string, SharedRequest<LessonAudioManifest>>();
  const clips = new Map<string, SharedRequest<Blob>>();
  const opened = new Map<string, Promise<Cache | null>>();
  let cacheAvailable = deps.caches !== null;
  let storageAvailable = deps.storage !== null;

  const gates = new Map<string, RetryGate>();
  const deadPointers = new Set<string>();

  function failed(url: string): void {
    let gate = gates.get(url);
    if (gate === undefined) {
      gate = createRetryGate();
      gates.set(url, gate);
    }
    gate.fail();
  }

  function isClosed(url: string): boolean {
    const gate = gates.get(url);
    return gate !== undefined && !gate.open();
  }

  /**
   * Every audio network request goes through here, body included, so a network
   * failure at any point (fetch, 5xx, mid-body TypeError) closes that URL's gate.
   * Returns null for a definitive non-accepted answer (4xx, a non-200 clip).
   */
  async function fetchBytes(
    url: string,
    init: RequestInit,
    accept: (response: Response) => boolean,
  ): Promise<ArrayBuffer | null> {
    if (isClosed(url)) throw new TransientAudioError(url);
    try {
      const response = await deps.fetch(url, init);
      if (response.status >= 500 && response.status <= 599) {
        failed(url);
        throw new TransientAudioError(url);
      }
      if (!accept(response)) {
        gates.delete(url);
        return null;
      }
      const bytes = await response.arrayBuffer();
      gates.delete(url);
      return bytes;
    } catch (error: unknown) {
      if (error instanceof TransientAudioError) throw error;
      if (!(error instanceof TypeError)) throw error; // AbortError and others: unchanged
      failed(url);
      throw new TransientAudioError(url);
    }
  }

  function readStorage(key: string): string | null {
    if (!storageAvailable || deps.storage === null) return null;
    try {
      return deps.storage.getItem(key);
    } catch {
      storageAvailable = false;
      return null;
    }
  }

  function writeStorage(key: string, value: string): void {
    if (!storageAvailable || deps.storage === null) return;
    try {
      deps.storage.setItem(key, value);
    } catch {
      storageAvailable = false;
    }
  }

  function removeStorage(key: string): void {
    if (!storageAvailable || deps.storage === null) return;
    try {
      deps.storage.removeItem(key);
    } catch {
      storageAvailable = false;
    }
  }

  function storedPointer(key: string, lang: string): AudioPointer | null {
    const text = readStorage(key);
    if (text === null) return null;
    if (new TextEncoder().encode(text).byteLength <= 4_096) {
      const checked = validatePointer(parseJson(text), lang);
      if (checked.ok) return checked.value;
    }
    removeStorage(key);
    return null;
  }

  async function readPointer(
    lang: string,
    which: "latest" | "preview",
  ): Promise<PointerRead> {
    const url = pointerUrl(lang, which, deps.baseUrl);
    if (url === null || deadPointers.has(url)) return { pointer: null, transient: false };
    // Keep preview copies isolated from the public pointer's offline fallback.
    const key = `polku-audio-pointer-v1:${lang}${which === "preview" ? ":preview" : ""}`;
    try {
      const bytes = await fetchBytes(
        url,
        { cache: "no-cache", mode: "cors", credentials: "omit" },
        (response) => response.ok,
      );
      if (bytes !== null) {
        const checked = validatePointer(decodeJson(bytes, 4_096), lang);
        if (checked.ok) {
          writeStorage(key, JSON.stringify(checked.value));
          return { pointer: checked.value, transient: false };
        }
      }
    } catch (error: unknown) {
      if (error instanceof TransientAudioError || error instanceof TypeError) {
        const stored = storedPointer(key, lang);
        return { pointer: stored, transient: stored === null };
      }
    }
    removeStorage(key);
    // Retrying the other pointer must not re-fetch a definitive miss.
    deadPointers.add(url);
    return { pointer: null, transient: false };
  }

  async function openCache(lang: string, release: string): Promise<Cache | null> {
    if (!cacheAvailable || deps.caches === null) return null;
    const name = cacheName(lang, release);
    let promise = opened.get(name);
    if (promise === undefined) {
      const storage = deps.caches;
      promise = Promise.resolve()
        .then(() => storage.open(name))
        .catch(() => {
          cacheAvailable = false;
          return null;
        });
      opened.set(name, promise);
    }
    const cache = await promise;
    return cacheAvailable ? cache : null;
  }

  async function cacheCall<T>(
    cache: Cache | null,
    action: (cache: Cache) => Promise<T>,
  ): Promise<T | null> {
    if (!cacheAvailable || cache === null) return null;
    try {
      return await action(cache);
    } catch {
      cacheAvailable = false;
      return null;
    }
  }

  async function writeCacheEntry(
    cache: Cache | null,
    url: string,
    body: Response,
    bytes: number,
    lang: string,
    release: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (!cacheAvailable || cache === null) return;
    if (deps.offline !== undefined) {
      let admitted = false;
      try {
        admitted = await deps.offline.admitWrite(bytes);
      } catch {
        admitted = false;
      }
      if (!admitted) return;
      if (signal.aborted) return;
    }
    const stored = await cacheCall(cache, async (value) => {
      await value.put(url, body);
      return true;
    });
    if (stored === true && deps.offline !== undefined) {
      try {
        await deps.offline.noteWritten(url, bytes, lang, release);
      } catch {
        // Best-effort ledger accounting.
      }
    }
  }

  async function dropRowBestEffort(url: string): Promise<void> {
    if (deps.offline === undefined) return;
    try {
      await deps.offline.dropRow(url);
    } catch {
      // Best-effort ledger cleanup.
    }
  }

  async function evictOtherReleases(lang: string, release: string): Promise<void> {
    if (!cacheAvailable || deps.caches === null) return;
    let protectedNames: ReadonlySet<string> | null = null;
    if (deps.offline !== undefined) {
      try {
        protectedNames = await deps.offline.protectedReleases(lang);
      } catch {
        return;
      }
    }
    const prefix = `polku-audio-v1-${lang}-`;
    const keep = cacheName(lang, release);
    try {
      const names = await deps.caches.keys();
      for (const name of names) {
        if (name.startsWith(prefix) && name !== keep) {
          if (protectedNames?.has(name.slice(prefix.length)) === true) continue;
          await deps.caches.delete(name);
          opened.delete(name);
        }
      }
    } catch {
      cacheAvailable = false;
    }
  }

  async function readLanguage(lang: string): Promise<PointerRead> {
    let previewTransient = false;
    if (readStorage("polku-audio-preview") === "1") {
      const preview = await readPointer(lang, "preview");
      if (preview.pointer !== null) {
        await evictOtherReleases(lang, preview.pointer.release);
        return preview;
      }
      previewTransient = preview.transient;
    }
    const latest = await readPointer(lang, "latest");
    if (latest.pointer !== null) {
      await evictOtherReleases(lang, latest.pointer.release);
      return latest;
    }
    return { pointer: null, transient: previewTransient || latest.transient };
  }

  async function loadManifest(
    lang: string,
    p: AudioPointer,
    lessonId: string,
    url: string,
    signal: AbortSignal,
  ): Promise<LessonAudioManifest | null> {
    const cache = await openCache(lang, p.release);
    if (signal.aborted) return null;
    const cached = await cacheCall(cache, (value) => value.match(url));
    if (signal.aborted) return null;
    if (cached) {
      try {
        const checked = validateManifest(
          cached.status === 200 ? await responseJson(cached, 65_536) : null,
          lang,
          lessonId,
          p,
        );
        if (signal.aborted) return null;
        if (checked.ok) return checked.value;
        await cacheCall(cache, (value) => value.delete(url));
        await dropRowBestEffort(url);
        return null;
      } catch {
        cacheAvailable = false;
      }
    }

    if (isClosed(url)) throw new TransientAudioError(url);
    const manifest = await deps.limiter.run(async (taskSignal) => {
      const bytes = await fetchBytes(
        url,
        { mode: "cors", credentials: "omit", signal: taskSignal },
        (response) => response.ok,
      );
      if (bytes === null) return null;
      const checked = validateManifest(decodeJson(bytes, 65_536), lang, lessonId, p);
      return taskSignal.aborted || !checked.ok ? null : checked.value;
    }, signal);
    if (signal.aborted || manifest === null) return null;
    const body = JSON.stringify(manifest);
    await writeCacheEntry(
      cache,
      url,
      new Response(body, {
        headers: { "Content-Type": "application/json" },
      }),
      new TextEncoder().encode(body).byteLength,
      lang,
      p.release,
      signal,
    );
    return signal.aborted ? null : manifest;
  }

  async function loadClip(
    lang: string,
    p: AudioPointer,
    e: AudioEntry,
    url: string,
    signal: AbortSignal,
  ): Promise<Blob | null> {
    const cache = await openCache(lang, p.release);
    if (signal.aborted) return null;
    const cached = await cacheCall(cache, (value) => value.match(url));
    if (signal.aborted) return null;
    if (cached) {
      try {
        const bytes = cached.status === 200 ? await cached.arrayBuffer() : null;
        if (signal.aborted) return null;
        if (bytes !== null && bytes.byteLength === e.b) {
          return new Blob([bytes], { type: p.format.mime });
        }
        await cacheCall(cache, (value) => value.delete(url));
        await dropRowBestEffort(url);
      } catch {
        cacheAvailable = false;
      }
    }

    if (isClosed(url)) throw new TransientAudioError(url);
    const blob = await deps.limiter.run(async (taskSignal) => {
      const bytes = await fetchBytes(
        url,
        { mode: "cors", credentials: "omit", signal: taskSignal },
        (response) => response.status === 200,
      );
      if (bytes === null || taskSignal.aborted || bytes.byteLength !== e.b) return null;
      return new Blob([bytes], { type: p.format.mime });
    }, signal);
    if (signal.aborted || blob === null) return null;
    await writeCacheEntry(
      cache,
      url,
      new Response(blob),
      blob.size,
      lang,
      p.release,
      signal,
    );
    return signal.aborted ? null : blob;
  }

  return {
    pointer(lang: string): Promise<AudioPointer | null> {
      const cached = pointers.get(lang);
      if (cached !== undefined) return cached;
      const attempt: Promise<AudioPointer | null> = readLanguage(lang).then(
        (read: PointerRead): AudioPointer | null => {
          // Keep definitive answers; forget a transient null so a later card asks again.
          if (read.transient && pointers.get(lang) === attempt) pointers.delete(lang);
          return read.pointer;
        },
        // Any other rejection stays a cached null, as today (not transient).
        (): null => null,
      );
      pointers.set(lang, attempt);
      return attempt;
    },

    manifest(
      lang: string,
      p: AudioPointer,
      lessonId: string,
      signal?: AbortSignal,
    ): Promise<LessonAudioManifest | null> {
      const url = manifestUrl(lang, p, lessonId, deps.baseUrl);
      if (url === null) return Promise.resolve(null);
      const key = JSON.stringify([url, p.profile, p.format.ext, p.format.mime]);
      return shared(
        manifests,
        key,
        (requestSignal) => loadManifest(lang, p, lessonId, url, requestSignal),
        signal,
      );
    },

    async clip(
      lang: string,
      p: AudioPointer,
      e: AudioEntry,
      signal?: AbortSignal,
    ): Promise<Blob | null> {
      const url = clipUrl(lang, p, e, deps.baseUrl);
      if (url === null) return null;
      const key = `${cacheName(lang, p.release)}\u0000${url}`;
      const blob = await shared(
        clips,
        key,
        (requestSignal) => loadClip(lang, p, e, url, requestSignal),
        signal,
      );
      return blob !== null && blob.size === e.b ? blob : null;
    },

    evictOtherReleases,

    async dropClip(lang: string, p: AudioPointer, e: AudioEntry): Promise<void> {
      const url = clipUrl(lang, p, e, deps.baseUrl);
      if (url === null) return;
      const key = `${cacheName(lang, p.release)}\u0000${url}`;
      const pending = clips.get(key);
      clips.delete(key);
      pending?.controller.abort();
      const cache = await openCache(lang, p.release);
      await cacheCall(cache, (value) => value.delete(url));
      await dropRowBestEffort(url);
    },
  };
}
