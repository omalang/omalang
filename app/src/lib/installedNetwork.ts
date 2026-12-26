import { Capacitor } from "@capacitor/core";
import { installedPlatform } from "./installedConnection";

type Path = "up" | "down" | "unknown";
type NativeWindow = Window & {
  webkit?: {
    messageHandlers?: {
      omalangPath?: { postMessage(message: unknown): unknown };
    };
  };
};
type WatchEntry = { fn: () => void };
type Batch = {
  win: Window | undefined;
  doc: Document | undefined;
  life: number;
  waiters: Array<(path: Path) => void>;
  running: boolean;
  cancelled: boolean;
};

const PATH_TIMEOUT_MS = 1000;

function nativeMobile(): "ios" | "android" | null {
  try {
    if (!Capacitor.isNativePlatform()) return null;
    const platform = Capacitor.getPlatform();
    return platform === "ios" || platform === "android" ? platform : null;
  } catch {
    return null;
  }
}

function readerPlatform(): "ios" | "android" | "linux" | "web" | "blocked" {
  const route = installedPlatform();
  if (route !== null) return route;
  return nativeMobile() !== null ? "blocked" : "web";
}

function parsePathReply(reply: unknown): Path {
  try {
    if (reply === null || typeof reply !== "object") return "unknown";
    if (Reflect.ownKeys(reply).length !== 2) return "unknown";
    const v = Object.getOwnPropertyDescriptor(reply, "v");
    const path = Object.getOwnPropertyDescriptor(reply, "path");
    if (!v || !path || !("value" in v) || !("value" in path)) return "unknown";
    if (v.value !== 1) return "unknown";
    const value = path.value;
    return value === "up" || value === "down" || value === "unknown" ? value : "unknown";
  } catch {
    return "unknown";
  }
}

function webPath(): Path {
  try {
    const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
    return nav?.onLine === true ? "up" : "down";
  } catch {
    return "unknown";
  }
}

const watchers = new Set<WatchEntry>();
let watchWin: Window | undefined;
let watchDoc: Document | undefined;
let onPathEvent: (() => void) | undefined;
let onVisibility: (() => void) | undefined;
let lifetime = 0;
let latest: Path = "unknown";
let activeBatch: Batch | null = null;
let activeCycle: number | null = null;
let activeAbort: (() => void) | null = null;
let cycleSeq = 0;
let repeat = false;

function setLatest(next: Path): boolean {
  if (latest === next) return false;
  latest = next;
  return true;
}

function notify() {
  for (const entry of [...watchers]) {
    if (watchers.has(entry)) entry.fn();
  }
}

function cancelBatch(batch: Batch) {
  if (batch.cancelled) return;
  batch.cancelled = true;
  if (activeBatch === batch) activeBatch = null;
  if (activeAbort) activeAbort();
}

function documentCurrent(batch: Batch): boolean {
  const win = typeof window !== "undefined" ? window : undefined;
  return win === batch.win && win?.document === batch.doc;
}

function nativeRead(): Promise<Path> {
  const win = typeof window !== "undefined" ? window : undefined;
  const doc = win?.document;
  if (activeBatch && (activeBatch.win !== win || activeBatch.doc !== doc)) {
    cancelBatch(activeBatch);
  }
  let batch = activeBatch;
  if (!batch) {
    batch = { win, doc, life: lifetime, waiters: [], running: false, cancelled: false };
    activeBatch = batch;
  }
  const target = batch;
  const promise = new Promise<Path>(resolve => target.waiters.push(resolve));
  if (!target.running) {
    target.running = true;
    void runBatch(target);
  }
  return promise;
}

async function runBatch(batch: Batch) {
  let result: Path = "unknown";
  let accepted = false;
  while (true) {
    repeat = false;
    const outcome = await oneRead(batch);
    if (batch.cancelled || batch.life !== lifetime || !documentCurrent(batch)) break;
    if (outcome.stale) break;
    if (repeat) continue;
    result = outcome.path;
    accepted = true;
    break;
  }
  const valid = accepted && !batch.cancelled && batch.life === lifetime && documentCurrent(batch);
  const changed = valid ? setLatest(result) : false;
  if (activeBatch === batch) activeBatch = null;
  for (const done of batch.waiters) done(valid ? result : "unknown");
  batch.waiters = [];
  if (changed) notify();
}

function oneRead(batch: Batch): Promise<{ path: Path; stale: boolean }> {
  return new Promise(resolve => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seq = ++cycleSeq;
    const win = typeof window !== "undefined" ? window : undefined;
    const doc = win?.document;
    const finish = (path: Path, stale = false) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (activeCycle === seq) {
        activeCycle = null;
        activeAbort = null;
      }
      resolve({ path, stale });
    };
    activeCycle = seq;
    activeAbort = () => finish("unknown", true);
    if (batch.cancelled || batch.life !== lifetime || win !== batch.win || doc !== batch.doc) {
      finish("unknown", true);
      return;
    }
    if (readerPlatform() !== "ios") {
      finish("unknown", false);
      return;
    }
    let raw: unknown;
    try {
      const handler = (win as NativeWindow | undefined)?.webkit?.messageHandlers?.omalangPath;
      if (!handler || typeof handler.postMessage !== "function") {
        finish("unknown", false);
        return;
      }
      raw = handler.postMessage({ v: 1 });
    } catch {
      finish("unknown", false);
      return;
    }
    if (settled) return;
    if (batch.cancelled || batch.life !== lifetime || activeCycle !== seq) {
      finish("unknown", true);
      return;
    }
    const current = () => typeof window !== "undefined" ? window : undefined;
    const validReply = () => {
      const now = current();
      return !batch.cancelled && batch.life === lifetime && activeCycle === seq &&
        now === win && now?.document === doc && readerPlatform() === "ios";
    };
    timer = setTimeout(() => {
      timer = undefined;
      finish("unknown", false);
    }, PATH_TIMEOUT_MS);
    Promise.resolve(raw).then(reply => {
      if (settled) return;
      if (!validReply()) {
        finish("unknown", true);
        return;
      }
      finish(parsePathReply(reply), false);
    }, () => {
      if (settled) return;
      if (!validReply()) {
        finish("unknown", true);
        return;
      }
      finish("unknown", false);
    });
  });
}

function cue() {
  if (readerPlatform() !== "ios") return;
  const win = typeof window !== "undefined" ? window : undefined;
  const doc = win?.document;
  if (activeBatch && (activeBatch.win !== win || activeBatch.doc !== doc)) {
    cancelBatch(activeBatch);
  }
  if (activeBatch) {
    repeat = true;
    return;
  }
  void nativeRead().catch(() => undefined);
}

function attachWatchers(win: Window, doc: Document) {
  const onCue = () => { cue(); };
  const visibility = () => {
    if (doc.visibilityState === "visible") cue();
  };
  win.addEventListener("omalang:installed-path", onCue);
  win.addEventListener("omalang:native-resume", onCue);
  win.addEventListener("focus", onCue);
  doc.addEventListener("visibilitychange", visibility);
  watchWin = win;
  watchDoc = doc;
  onPathEvent = onCue;
  onVisibility = visibility;
}

function detachWatchers() {
  if (watchWin && onPathEvent) {
    watchWin.removeEventListener("omalang:installed-path", onPathEvent);
    watchWin.removeEventListener("omalang:native-resume", onPathEvent);
    watchWin.removeEventListener("focus", onPathEvent);
  }
  if (watchDoc && onVisibility) watchDoc.removeEventListener("visibilitychange", onVisibility);
  watchWin = undefined;
  watchDoc = undefined;
  onPathEvent = undefined;
  onVisibility = undefined;
}

function teardownNative() {
  detachWatchers();
  ++lifetime;
  repeat = false;
  if (activeBatch) cancelBatch(activeBatch);
  else if (activeAbort) activeAbort();
}

function watchNative(listener: () => void): () => void {
  const entry: WatchEntry = { fn: listener };
  const win = typeof window !== "undefined" ? window : undefined;
  const doc = win?.document;
  if (watchers.size === 0) {
    watchers.add(entry);
    if (win && doc) attachWatchers(win, doc);
    if (activeBatch && activeBatch.win === win && activeBatch.doc === doc) repeat = true;
    void nativeRead().catch(() => undefined);
  } else if (watchWin !== win || watchDoc !== doc) {
    if (activeBatch) cancelBatch(activeBatch);
    detachWatchers();
    ++lifetime;
    repeat = false;
    watchers.add(entry);
    if (win && doc) attachWatchers(win, doc);
    void nativeRead().catch(() => undefined);
  } else {
    watchers.add(entry);
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    watchers.delete(entry);
    if (watchers.size === 0) teardownNative();
  };
}

function watchWeb(listener: () => void): () => void {
  const win = typeof window !== "undefined" ? window : undefined;
  if (!win || typeof win.addEventListener !== "function") return () => {};
  const handler = () => { listener(); };
  win.addEventListener("online", handler);
  win.addEventListener("offline", handler);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    win.removeEventListener("online", handler);
    win.removeEventListener("offline", handler);
  };
}

export async function readPath(): Promise<"up" | "down" | "unknown"> {
  const platform = readerPlatform();
  if (platform === "android" || platform === "blocked") return "unknown";
  if (platform === "ios") return nativeRead();
  return webPath();
}

export function watchPath(listener: () => void): () => void {
  const platform = readerPlatform();
  if (platform === "ios") return watchNative(listener);
  if (platform === "android" || platform === "blocked") return () => {};
  return watchWeb(listener);
}
