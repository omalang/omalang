import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cap = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => true),
  getPlatform: vi.fn(() => "ios"),
  isPluginAvailable: vi.fn(() => true),
  call: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: cap,
  registerPlugin: vi.fn((_name: string) => ({ call: cap.call })),
}));

type Path = "up" | "down" | "unknown";
type PathReply = { v: 1; path: Path };

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const last = "2026-12-26T08:01:00.000Z";
const a = { account: id(1), device: id(2), generation: id(3) };
const owner = {
  phase: "connected", ...a, last, accountHint: "a…z@example.test", store: "system",
  step: null, code: null, expires: null, remainingMs: null, notice: null,
} as const;
const guest = {
  phase: "guest", generation: id(7), store: "system", account: null, device: null,
  last: null, step: null, code: null, expires: null, remainingMs: null,
  notice: null, accountHint: null,
} as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function documentStub(visibilityState = "visible") {
  return Object.assign(new EventTarget(), { visibilityState });
}

type FakeWindow = EventTarget & {
  location: URL;
  top: unknown;
  document: ReturnType<typeof documentStub>;
  __OMALANG_INSTALLED_V1__: boolean;
  __TAURI_INTERNALS__: { invoke: ReturnType<typeof vi.fn> };
  webkit: {
    messageHandlers: {
      omalangPath?: { postMessage: ReturnType<typeof vi.fn> };
      omalangInstalled?: { postMessage: ReturnType<typeof vi.fn> };
    };
  };
};

function fakeWindow(href: string) {
  const pathPost = vi.fn<(message: unknown) => unknown>();
  const installedPost = vi.fn<(message: unknown) => unknown>();
  const page = Object.assign(new EventTarget(), {
    location: new URL(href), top: null as unknown, document: documentStub(),
    __OMALANG_INSTALLED_V1__: true,
    __TAURI_INTERNALS__: { invoke: vi.fn() },
    webkit: {
      messageHandlers: {
        omalangPath: { postMessage: pathPost },
        omalangInstalled: { postMessage: installedPost },
      },
    },
  });
  page.top = page;
  return { page: page as FakeWindow, pathPost, installedPost };
}

const forbiddenIO = vi.fn(() => { throw Error("Unexpected I/O"); });
const navigatorRead = vi.fn(() => { throw Error("Unexpected navigator.onLine read"); });

let api: typeof import("./installedNetwork");
let win: FakeWindow;
let pathPost: ReturnType<typeof vi.fn>;
let installedPost: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  cap.isNativePlatform.mockReturnValue(true);
  cap.getPlatform.mockReturnValue("ios");
  cap.isPluginAvailable.mockReturnValue(true);
  cap.call.mockReset();
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_POLKU_STATIC_EXPORT", "1");
  vi.stubEnv("POLKU_PREVIEW", "0");
  const created = fakeWindow("capacitor://localhost/settings?product=lab&account=ignored");
  win = created.page;
  pathPost = created.pathPost;
  installedPost = created.installedPost;
  pathPost.mockResolvedValue({ v: 1, path: "up" });
  installedPost.mockResolvedValue({ ok: true, value: guest });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("navigator", { get onLine() { return navigatorRead(); } });
  vi.stubGlobal("fetch", forbiddenIO);
  vi.stubGlobal("localStorage", { getItem: forbiddenIO, setItem: forbiddenIO, removeItem: forbiddenIO });
  vi.stubGlobal("sessionStorage", globalThis.localStorage);
  for (const method of ["log", "warn", "error", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(forbiddenIO);
  }
  api = await import("./installedNetwork");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(forbiddenIO).not.toHaveBeenCalled();
  expect(navigatorRead).not.toHaveBeenCalled();
});

it("does the first read on the iOS path channel, notifies on change and never reads the browser flag", async () => {
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  expect(pathPost.mock.calls).toEqual([[{ v: 1 }]]);
  expect(installedPost).not.toHaveBeenCalled();
  await expect(api.readPath()).resolves.toBe("up");
  expect(pathPost).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([1]);
  await expect(api.readPath()).resolves.toBe("up");
  expect(pathPost).toHaveBeenCalledTimes(2);
  expect(seen).toEqual([1]);
  expect(pathPost.mock.calls).toEqual([[{ v: 1 }], [{ v: 1 }]]);
  stop();
  expect(navigatorRead).not.toHaveBeenCalled();
});

it("reads fresh before an attempt and follows a change reported by a path event", async () => {
  pathPost.mockResolvedValueOnce({ v: 1, path: "up" })
    .mockResolvedValueOnce({ v: 1, path: "down" });
  await expect(api.readPath()).resolves.toBe("up");
  await expect(api.readPath()).resolves.toBe("down");
  expect(pathPost.mock.calls).toEqual([[{ v: 1 }], [{ v: 1 }]]);

  pathPost.mockResolvedValueOnce({ v: 1, path: "up" });
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  await expect(api.readPath()).resolves.toBe("up");
  expect(seen).toEqual([1]);
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  win.dispatchEvent(new Event("omalang:installed-path"));
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  expect(pathPost).toHaveBeenCalledTimes(4);
  expect(pathPost.mock.calls[3]).toEqual([{ v: 1 }]);
  stop();
});

it("coalesces concurrent reads, repeats after repeated wakes during a read and discards the earlier reply", async () => {
  const first = deferred<PathReply>();
  const second = deferred<PathReply>();
  pathPost.mockReset().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  expect(pathPost).toHaveBeenCalledTimes(1);
  const readings = [api.readPath(), api.readPath(), api.readPath()];
  expect(pathPost).toHaveBeenCalledTimes(1);
  win.dispatchEvent(new Event("omalang:installed-path"));
  win.dispatchEvent(new Event("omalang:installed-path"));
  win.dispatchEvent(new Event("omalang:installed-path"));
  expect(pathPost).toHaveBeenCalledTimes(1);
  first.resolve({ v: 1, path: "up" });
  await vi.waitFor(() => expect(pathPost).toHaveBeenCalledTimes(2));
  expect(seen).toEqual([]);
  second.resolve({ v: 1, path: "down" });
  await expect(Promise.all(readings)).resolves.toEqual(["down", "down", "down"]);
  expect(seen).toEqual([1]);
  stop();
});

it("turns a timeout into unknown after one second and ignores the delayed answer", async () => {
  vi.useFakeTimers();
  pathPost.mockResolvedValueOnce({ v: 1, path: "up" });
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  await expect(api.readPath()).resolves.toBe("up");
  expect(seen).toEqual([1]);

  const late = deferred<PathReply>();
  pathPost.mockReturnValueOnce(late.promise);
  const reading = api.readPath();
  expect(pathPost).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(999);
  let finished = false;
  void reading.then(() => { finished = true; });
  await Promise.resolve();
  expect(finished).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(reading).resolves.toBe("unknown");
  expect(seen).toEqual([1, 1]);

  late.resolve({ v: 1, path: "up" });
  await Promise.resolve();
  await Promise.resolve();
  expect(seen).toHaveLength(2);
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  await expect(api.readPath()).resolves.toBe("down");
  expect(seen).toHaveLength(3);
  stop();
});

it("removes listeners and clears timeouts on the last unsubscribe, ignoring late replies", async () => {
  vi.useFakeTimers();
  const pending = deferred<PathReply>();
  pathPost.mockReturnValueOnce(pending.promise);
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  const reading = api.readPath();
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  stop();
  stop();
  expect(vi.getTimerCount()).toBe(0);
  await expect(reading).resolves.toBe("unknown");
  pending.resolve({ v: 1, path: "up" });
  await Promise.resolve();
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(2000);
  expect(seen).toEqual([]);
  expect(pathPost).toHaveBeenCalledTimes(1);
  win.dispatchEvent(new Event("omalang:installed-path"));
  win.document.dispatchEvent(new Event("visibilitychange"));
  expect(pathPost).toHaveBeenCalledTimes(1);
});

it("keeps shared listeners until the last subscriber leaves and discards an earlier lifetime", async () => {
  pathPost.mockResolvedValueOnce({ v: 1, path: "up" });
  const first: number[] = [];
  const second: number[] = [];
  const stopFirst = api.watchPath(() => first.push(1));
  const stopSecond = api.watchPath(() => second.push(1));
  await expect(api.readPath()).resolves.toBe("up");
  expect(first).toEqual([1]);
  expect(second).toEqual([1]);
  first.length = 0;
  second.length = 0;
  stopFirst();
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  win.dispatchEvent(new Event("omalang:installed-path"));
  await vi.waitFor(() => expect(second).toEqual([1]));
  expect(first).toEqual([]);
  stopSecond();
  win.dispatchEvent(new Event("omalang:installed-path"));
  expect(pathPost).toHaveBeenCalledTimes(2);

  const old = deferred<PathReply>();
  pathPost.mockReset().mockReturnValueOnce(old.promise).mockResolvedValueOnce({ v: 1, path: "up" });
  const oldSeen: number[] = [];
  const newSeen: number[] = [];
  const stopOld = api.watchPath(() => oldSeen.push(1));
  stopOld();
  const stopNew = api.watchPath(() => newSeen.push(1));
  expect(pathPost).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(newSeen).toEqual([1]));
  old.resolve({ v: 1, path: "down" });
  await Promise.resolve();
  await Promise.resolve();
  expect(oldSeen).toEqual([]);
  expect(newSeen).toEqual([1]);
  stopNew();
});

it("ignores forged event data and treats every event as a fresh read cue", async () => {
  pathPost.mockResolvedValueOnce({ v: 1, path: "up" });
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  await expect(api.readPath()).resolves.toBe("up");
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  const event = new Event("omalang:installed-path");
  const readData = vi.fn(() => ({ v: 1, path: "up" }));
  Object.defineProperty(event, "data", { get: readData });
  win.dispatchEvent(event);
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  expect(readData).not.toHaveBeenCalled();
  expect(pathPost).toHaveBeenCalledTimes(2);
  expect(pathPost.mock.calls[1]).toEqual([{ v: 1 }]);
  stop();
});

it("reads fresh on foreground and hidden does not read", async () => {
  pathPost.mockResolvedValueOnce({ v: 1, path: "up" });
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  await expect(api.readPath()).resolves.toBe("up");
  win.document.visibilityState = "hidden";
  win.document.dispatchEvent(new Event("visibilitychange"));
  expect(pathPost).toHaveBeenCalledTimes(1);
  win.document.visibilityState = "visible";
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  win.document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  expect(pathPost).toHaveBeenCalledTimes(2);
  pathPost.mockResolvedValueOnce({ v: 1, path: "up" });
  await expect(api.readPath()).resolves.toBe("up");
  expect(pathPost).toHaveBeenCalledTimes(3);
  stop();
});

it("gives unknown for missing, rejected or malformed replies and never changes identity, transport or logs", async () => {
  const conn = await import("./installedConnection");
  installedPost.mockResolvedValueOnce({ ok: true, value: owner });
  await expect(conn.refresh()).resolves.toEqual(owner);
  expect(conn.bound()).toEqual(a);

  const missing = win.webkit.messageHandlers.omalangPath;
  delete win.webkit.messageHandlers.omalangPath;
  await expect(api.readPath()).resolves.toBe("unknown");
  win.webkit.messageHandlers.omalangPath = missing;

  pathPost.mockRejectedValueOnce(Error("private"));
  await expect(api.readPath()).resolves.toBe("unknown");
  for (const invalid of [
    null, undefined, [], {}, { v: 1 }, { v: 2, path: "up" }, { v: "1", path: "up" },
    { v: 1, path: "UP" }, { v: 1, path: "online" }, { v: 1, path: "up", extra: 1 },
    { v: 1, get path() { throw Error("private"); } },
  ]) {
    pathPost.mockResolvedValueOnce(invalid);
    await expect(api.readPath()).resolves.toBe("unknown");
  }

  expect(conn.snapshot()).toEqual(owner);
  expect(conn.bound()).toEqual(a);
  expect(conn.installedPlatform()).toBe("ios");
  for (const call of pathPost.mock.calls) expect(call).toEqual([{ v: 1 }]);
  const serialized = JSON.stringify(pathPost.mock.calls);
  for (const secret of [a.account, a.device, a.generation, owner.accountHint]) {
    expect(serialized).not.toContain(secret);
  }
});

it.each([
  ["frame", () => {
    win.top = {};
    return () => { win.top = win; };
  }],
  ["lookalike origin", () => {
    const previous = win.location;
    win.location = new URL("capacitor://localhost.test/");
    return () => { win.location = previous; };
  }],
  ["preview build", () => {
    vi.stubEnv("POLKU_PREVIEW", "1");
    return () => { vi.stubEnv("POLKU_PREVIEW", "0"); };
  }],
  ["missing omalangInstalled with omalangPath present", () => {
    const installed = win.webkit.messageHandlers.omalangInstalled;
    delete win.webkit.messageHandlers.omalangInstalled;
    return () => {
      if (installed) win.webkit.messageHandlers.omalangInstalled = installed;
    };
  }],
])("refuses the iOS path channel on %s with no messages, listeners or browser read", async (_name, setup) => {
  const cleanup = setup();
  const winListeners = vi.spyOn(win, "addEventListener");
  const docListeners = vi.spyOn(win.document, "addEventListener");
  try {
    await expect(api.readPath()).resolves.toBe("unknown");
    const seen: number[] = [];
    const stop = api.watchPath(() => seen.push(1));
    expect(pathPost).not.toHaveBeenCalled();
    expect(winListeners).not.toHaveBeenCalled();
    expect(docListeners).not.toHaveBeenCalled();
    win.dispatchEvent(new Event("omalang:installed-path"));
    win.document.dispatchEvent(new Event("visibilitychange"));
    expect(pathPost).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
    stop();
  } finally {
    winListeners.mockRestore();
    docListeners.mockRestore();
    cleanup();
  }
  expect(navigatorRead).not.toHaveBeenCalled();
});

it("discards a resolved reply when the document is replaced before acceptance", async () => {
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  await expect(api.readPath()).resolves.toBe("down");
  expect(seen).toEqual([1]);

  const pending = deferred<PathReply>();
  pathPost.mockReturnValueOnce(pending.promise);
  const reading = api.readPath();
  expect(pathPost).toHaveBeenCalledTimes(2);
  pending.resolve({ v: 1, path: "up" });
  await Promise.resolve();
  win.document = documentStub();
  vi.stubGlobal("document", win.document);
  await expect(reading).resolves.toBe("unknown");
  expect(seen).toEqual([1]);
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  await expect(api.readPath()).resolves.toBe("down");
  expect(seen).toEqual([1]);
  stop();
});

it("discards a timeout when the document is replaced before acceptance", async () => {
  vi.useFakeTimers();
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  await expect(api.readPath()).resolves.toBe("down");
  expect(seen).toEqual([1]);

  const lost = deferred<PathReply>();
  pathPost.mockReturnValueOnce(lost.promise);
  const reading = api.readPath();
  win.document = documentStub();
  vi.stubGlobal("document", win.document);
  await vi.advanceTimersByTimeAsync(1000);
  await expect(reading).resolves.toBe("unknown");
  expect(seen).toEqual([1]);
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  await expect(api.readPath()).resolves.toBe("down");
  expect(seen).toEqual([1]);
  stop();
});

it("follows an in-flight read with one fresh read for the first subscriber", async () => {
  const first = deferred<PathReply>();
  const second = deferred<PathReply>();
  pathPost.mockReset().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const reading = api.readPath();
  expect(pathPost).toHaveBeenCalledTimes(1);
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  expect(pathPost).toHaveBeenCalledTimes(1);
  first.resolve({ v: 1, path: "down" });
  for (let i = 0; i < 6; ++i) await Promise.resolve();
  expect(pathPost).toHaveBeenCalledTimes(2);
  expect(seen).toEqual([]);
  second.resolve({ v: 1, path: "up" });
  await expect(reading).resolves.toBe("up");
  expect(seen).toEqual([1]);
  expect(pathPost).toHaveBeenCalledTimes(2);
  stop();
});

it("discards replies by document and window, and a new document reads afresh", async () => {
  pathPost.mockResolvedValueOnce({ v: 1, path: "up" });
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  await expect(api.readPath()).resolves.toBe("up");
  expect(seen).toEqual([1]);
  const stale = deferred<PathReply>();
  pathPost.mockReturnValueOnce(stale.promise);
  const reading = api.readPath();
  win.document = documentStub();
  vi.stubGlobal("document", win.document);
  stale.resolve({ v: 1, path: "down" });
  await expect(reading).resolves.toBe("unknown");
  expect(seen).toEqual([1]);
  pathPost.mockResolvedValueOnce({ v: 1, path: "down" });
  await expect(api.readPath()).resolves.toBe("down");
  expect(seen).toEqual([1, 1]);
  stop();

  const replacement = fakeWindow("capacitor://localhost/");
  replacement.pathPost.mockResolvedValueOnce({ v: 1, path: "up" });
  const oldWindow = deferred<PathReply>();
  pathPost.mockReset().mockReturnValueOnce(oldWindow.promise);
  const oldSeen: number[] = [];
  const stopOld = api.watchPath(() => oldSeen.push(1));
  const oldReading = api.readPath();
  vi.stubGlobal("window", replacement.page);
  vi.stubGlobal("document", replacement.page.document);
  oldWindow.resolve({ v: 1, path: "down" });
  await expect(oldReading).resolves.toBe("unknown");
  expect(oldSeen).toEqual([]);
  await expect(api.readPath()).resolves.toBe("up");
  expect(replacement.pathPost).toHaveBeenCalledTimes(1);
  expect(replacement.pathPost.mock.calls[0]).toEqual([{ v: 1 }]);
  stopOld();
});

it("Android returns unknown without reading the browser or calling a path handler", async () => {
  cap.getPlatform.mockReturnValue("android");
  win.location = new URL("https://localhost/");
  const seen: number[] = [];
  const stop = api.watchPath(() => seen.push(1));
  await expect(api.readPath()).resolves.toBe("unknown");
  expect(pathPost).not.toHaveBeenCalled();
  expect(installedPost).not.toHaveBeenCalled();
  win.dispatchEvent(new Event("omalang:installed-path"));
  win.dispatchEvent(new Event("online"));
  win.dispatchEvent(new Event("offline"));
  win.document.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  expect(seen).toEqual([]);
  stop();
  cap.isPluginAvailable.mockReturnValue(false);
  await expect(api.readPath()).resolves.toBe("unknown");
  expect(pathPost).not.toHaveBeenCalled();
  expect(navigatorRead).not.toHaveBeenCalled();
});

describe.each(["website", "linux"] as const)("%s keeps its existing signal and subscription", kind => {
  it("reads navigator.onLine and follows online/offline events", async () => {
    const nav = { onLine: true };
    vi.stubGlobal("navigator", nav);
    if (kind === "linux") {
      cap.isNativePlatform.mockReturnValue(false);
      cap.getPlatform.mockReturnValue("linux");
      const created = fakeWindow("polku://localhost/");
      win = created.page;
      pathPost = created.pathPost;
      installedPost = created.installedPost;
      vi.stubGlobal("window", win);
      vi.stubGlobal("document", win.document);
    } else {
      cap.isNativePlatform.mockReturnValue(false);
      win.location = new URL("https://example.test/");
    }
    await expect(api.readPath()).resolves.toBe("up");
    nav.onLine = false;
    await expect(api.readPath()).resolves.toBe("down");
    expect(pathPost).not.toHaveBeenCalled();

    const seen: number[] = [];
    const stop = api.watchPath(() => seen.push(1));
    expect(seen).toEqual([]);
    nav.onLine = true;
    win.dispatchEvent(new Event("online"));
    expect(seen).toEqual([1]);
    nav.onLine = false;
    win.dispatchEvent(new Event("offline"));
    expect(seen).toEqual([1, 1]);
    stop();
    stop();
    nav.onLine = true;
    win.dispatchEvent(new Event("online"));
    expect(seen).toEqual([1, 1]);
    expect(pathPost).not.toHaveBeenCalled();
    expect(navigatorRead).not.toHaveBeenCalled();
  });
});
