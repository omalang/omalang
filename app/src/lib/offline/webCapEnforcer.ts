import { evictEntry } from "@/lib/audio/store";
import { SUPPORTED_LANGUAGES } from "@/lib/content";
import { getStoredOfflineCapShare, subscribeOfflineCapShare } from "@/lib/settings";
import { readMarker, type ShellCacheDeps } from "../../offline-sw/shellCache";
import { onAnyCapPressure, onAnyEstimateChange } from "./capGuard";
import { clozeOpen } from "./clozeLock";
import { getRecord, intent, listRecords, putRecord } from "./componentRecords";
import { listTargets } from "./downloadTargets";
import { offlineDb, type DownloadTarget } from "./offlineDb";
import type { ReleaseRef } from "./releaseDownloads";
import { getReleaseFiles, pinKey } from "./releaseStore";
import { enforceCap, listenCapPressure, type EvictionState } from "./storageManager";
import { createWebCachePort, createWebIdlePort, createWebQuotaPort } from "./webAdapters";
import { webReleaseDownloads } from "./webReleaseDownloads";

type PinState = EvictionState["pins"] extends ReadonlyMap<string, infer P> ? P : never;
type SentenceState = EvictionState["sentences"] extends ReadonlyMap<string, infer S> ? S : never;
type IdlePort = Parameters<typeof listenCapPressure>[0]["idle"];

let activeStop: (() => void) | null = null;

const SENTENCE_LAYERS: ReadonlySet<string> = new Set([
  "sentences",
  "sentence-foreground",
  "sentence-warm",
  "sentence-mirror",
]);
const ROOTS_TIMEOUT_MS = 10000;

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("roots-timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function summaryAudioRelease(summary: unknown): unknown {
  const components = (summary as { components?: { audio?: { audioRelease?: unknown } } } | null | undefined)?.components;
  return components?.audio?.audioRelease;
}

function pinValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

type OfflineDb = Awaited<ReturnType<typeof offlineDb>>;

const REPAIRABLE: ReadonlySet<string> = new Set([
  "done",
  "incomplete",
  "queued",
  "waiting-network",
  "downloading",
]);

/** True when a repair should run. A paused, refused or superseded record stays as it is. */
async function markForRepair(ref: ReleaseRef): Promise<boolean> {
  const record = await getRecord(ref.lang, ref.release, ref.component);
  if (!record || !REPAIRABLE.has(record.state)) return false;
  if (record.state === "done") {
    await putRecord({ ...record, state: "incomplete", updatedAt: Date.now() });
  }
  return true;
}

/**
 * The record is marked before this resolves; the refetch waits on the engine's
 * network gate. A download already running returns its own promise and may save
 * done over the mark, so the file is looked for once that has settled.
 */
async function repairDeletedFile(ref: ReleaseRef, url: string): Promise<void> {
  if (!(await markForRepair(ref))) return;
  const { engine } = webReleaseDownloads();
  void (async () => {
    await engine.resume(ref);
    if (await createWebCachePort().match(url)) return;
    if (await markForRepair(ref)) await engine.resume(ref);
  })().catch(() => {});
}

async function readPins(db: OfflineDb, lang: string): Promise<PinState> {
  const [retained, staging, discovered] = await Promise.all([
    db.get("pins", pinKey(lang, "retained")),
    db.get("pins", pinKey(lang, "staging")),
    db.get("pins", pinKey(lang, "discovered")),
  ]);

  return {
    retained: pinValue(retained),
    staging: pinValue(staging),
    discovered: pinValue(discovered),
    intent: await intent(lang),
  } as PinState;
}

/** Protection as it stands now, before one delete. A failed read rejects, and the delete is skipped. */
async function readProtection(
  lang?: string,
): Promise<Pick<EvictionState, "pins" | "records" | "reservations" | "generations" | "targets">> {
  const db = await offlineDb();
  const [records, reservations] = await Promise.all([listRecords(), db.getAll("reservations")]);
  const pins = new Map<string, PinState>();
  let targets: DownloadTarget[] = [];
  if (lang !== undefined) {
    pins.set(lang, await readPins(db, lang));
    targets = await listTargets(lang);
  }

  let generations = { liveClients: [] as string[] } as EvictionState["generations"];
  if (lang === undefined) {
    const marker = await readMarker({
      caches: globalThis.caches,
      origin: location.origin,
    } as unknown as ShellCacheDeps);
    if (!marker) throw new Error("shell-marker-missing");
    const clients = await db.getAll("shellClients");
    generations = {
      active: marker.buildId,
      previous: marker.order[marker.order.indexOf(marker.buildId) - 1],
      liveClients: (clients as readonly { buildId?: unknown }[]).flatMap((client) =>
        isNonEmptyString(client?.buildId) ? [client.buildId] : [],
      ),
    } as EvictionState["generations"];
  }
  return { pins, records, reservations, generations, targets };
}

export async function readEvictionState(
  opts: { rootsTimeoutMs?: number } = {},
): Promise<EvictionState> {
  const db = await offlineDb();

  let [rows, records, reservations] = await Promise.all([
    db.getAll("ledger"),
    listRecords(),
    db.getAll("reservations"),
  ]);

  const languageSet = new Set<string>();
  for (const lang of SUPPORTED_LANGUAGES) {
    if (isNonEmptyString(lang)) languageSet.add(lang);
  }
  for (const row of rows as readonly { lang?: unknown }[]) {
    if (isNonEmptyString(row?.lang)) languageSet.add(row.lang);
  }
  for (const record of records as readonly { lang?: unknown }[]) {
    if (isNonEmptyString(record?.lang)) languageSet.add(record.lang);
  }
  const languages = Array.from(languageSet);

  const pins = new Map<string, PinState>();
  const targets: DownloadTarget[] = [];
  for (const lang of languages) {
    pins.set(lang, await readPins(db, lang));
    targets.push(...(await listTargets(lang)));
  }

  const audioReleases = new Map<string, { retained?: string; staging?: string }>();
  const audioUnknown = new Set<string>();
  for (const lang of languages) {
    const pin = pins.get(lang);
    const releases: { retained?: string; staging?: string } = {};

    for (const kind of ["retained", "staging"] as const) {
      const release = pin?.[kind];
      if (!isNonEmptyString(release)) continue;

      try {
        const summary = await getReleaseFiles(lang, release, "summary");
        if (summary === undefined) audioUnknown.add(lang);
        const audioRelease = summaryAudioRelease(summary);
        if (isNonEmptyString(audioRelease)) {
          releases[kind] = audioRelease;
        }
      } catch {
        audioUnknown.add(lang);
      }
    }

    audioReleases.set(lang, releases);
  }

  // A pinned release's audio can't be told apart from an orphan without its summary.
  rows = rows.filter((row) => !(row.layer === "audio" && audioUnknown.has(row.lang)));

  let generations = { liveClients: [] as string[] } as EvictionState["generations"];

  let marker: Awaited<ReturnType<typeof readMarker>> | undefined;
  try {
    // readMarker only uses caches and origin.
    marker = await readMarker({
      caches: globalThis.caches,
      origin: location.origin,
    } as unknown as ShellCacheDeps);
  } catch {
    marker = undefined;
  }

  if (!marker) {
    rows = rows.filter((row) => row.layer !== "shell");
  } else {
    const active = marker.buildId;
    const previous = marker.order[marker.order.indexOf(active) - 1];
    const liveClients: string[] = [];

    try {
      const clients = await db.getAll("shellClients");
      for (const client of clients as readonly { buildId?: unknown }[]) {
        if (isNonEmptyString(client?.buildId)) liveClients.push(client.buildId);
      }
      generations = { active, previous, liveClients } as EvictionState["generations"];
    } catch {
      rows = rows.filter((row) => row.layer !== "shell");
      generations = { active, previous, liveClients } as EvictionState["generations"];
    }
  }

  const { sentenceBridge } = await import("../sentenceBridge");
  const sentences = new Map<string, SentenceState>();

  // Asking for roots starts the sentence worker, so only ask where sentence data is on record.
  const sentenceLangs = new Set<string>();
  for (const row of rows) {
    if (SENTENCE_LAYERS.has(row.layer) && isNonEmptyString(row.lang)) sentenceLangs.add(row.lang);
  }
  for (const item of [...records, ...reservations] as readonly { lang?: unknown; key?: unknown }[]) {
    if (typeof item.key === "string" && item.key.startsWith("sentences:") && isNonEmptyString(item.lang)) {
      sentenceLangs.add(item.lang);
    }
  }

  for (const lang of sentenceLangs) {
    try {
      const roots = await within(sentenceBridge.roots(lang), opts.rootsTimeoutMs ?? ROOTS_TIMEOUT_MS);
      const activeRoot = roots.active;
      const cloze = await clozeOpen(lang);
      const locksAvailable =
        typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";

      sentences.set(
        lang,
        {
          activeRoot,
          clozeOpen: cloze,
          locksAvailable,
        } as SentenceState,
      );
    } catch {
      // Leave this language out so its sentence classes are skipped.
    }
  }

  return {
    rows,
    pins,
    records,
    reservations,
    generations,
    targets,
    audioReleases,
    sentences,
  };
}

export async function runWebCapEnforcer(): Promise<Awaited<ReturnType<typeof enforceCap>>> {
  const { sentenceBridge } = await import("../sentenceBridge");

  const result = await enforceCap({
    quota: createWebQuotaPort(),
    capShare: async () => getStoredOfflineCapShare(),
    readState: readEvictionState,
    cache: createWebCachePort(),
    audioEvict: (url) => evictEntry(url),
    mirror: sentenceBridge,
    recheck: {
      protection: readProtection,
      row: async (key) => (await offlineDb()).get("ledger", key),
      repair: (ref, url) => repairDeletedFile(ref as ReleaseRef, url),
    },
  });

  try {
    await webReleaseDownloads().guard.refreshEstimate();
  } catch {
    // Estimate refresh is best-effort.
  }

  return result;
}

export function startWebCapEnforcer(opts: { idle?: IdlePort } = {}): () => void {
  if (activeStop) return activeStop;

  const idle = opts.idle ?? createWebIdlePort();
  let disposed = false;
  let pending: number | undefined;
  let running: Promise<void> | null = null;
  let rerun = false;

  // enforceCap joins a pass already in flight, which holds the old cap and plan, so
  // a trigger arriving during a pass gets a pass of its own afterwards.
  const runSerial = (): Promise<void> => {
    if (running) {
      rerun = true;
      return running;
    }
    running = (async () => {
      do {
        rerun = false;
        await runWebCapEnforcer().catch(() => {});
      } while (rerun && !disposed);
      running = null;
    })();
    return running;
  };

  const scheduleRun = () => {
    if (disposed || pending !== undefined) return;

    pending = idle.request(
      () => {
        pending = undefined;
        if (disposed) return;
        void runSerial();
      },
      { timeoutMs: 5000 },
    );
  };

  const offListen = listenCapPressure({
    target:
      typeof navigator !== "undefined" && navigator.serviceWorker
        ? navigator.serviceWorker
        : undefined,
    guard: { onCapPressure: onAnyCapPressure },
    idle,
    run: runSerial,
  });

  const offEstimate = onAnyEstimateChange(() => {
    scheduleRun();
  });

  let lastCapShare = getStoredOfflineCapShare();
  const offCapShare = subscribeOfflineCapShare((next) => {
    const previous = lastCapShare;
    lastCapShare = next;
    if (next < previous) scheduleRun();
  });

  scheduleRun();

  const stop = () => {
    if (disposed) return;
    disposed = true;

    if (pending !== undefined) {
      idle.cancel(pending);
      pending = undefined;
    }

    offListen();
    offEstimate();
    offCapShare();

    if (activeStop === stop) activeStop = null;
  };

  activeStop = stop;
  return stop;
}
