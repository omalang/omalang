import type { AudioPointer } from "./contract";
import type { AudioStore } from "./store";

export async function prefetchLesson(
  store: AudioStore,
  lang: string,
  pointer: AudioPointer,
  lessonId: string,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;

  const manifest = await store.manifest(lang, pointer, lessonId, signal);
  if (signal.aborted || manifest === null) return;

  const seen = new Set<string>();
  const pending: Promise<Blob | null>[] = [];
  for (const entry of manifest.cards) {
    if (signal.aborted) break;
    if (seen.has(entry.c)) continue;
    seen.add(entry.c);
    // The store owns the shared limiter and cancels queued work on abort.
    pending.push(store.clip(lang, pointer, entry, signal));
  }
  await Promise.all(pending);
}
