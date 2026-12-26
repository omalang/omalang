import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  plugin: null as unknown,
  systemBars: { setStyle: vi.fn(async () => undefined) },
  registerPlugin: vi.fn(),
  isNativePlatform: vi.fn(() => true),
  getPlatform: vi.fn(() => "android"),
  isPluginAvailable: vi.fn(() => true),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: holder.isNativePlatform,
    getPlatform: holder.getPlatform,
    isPluginAvailable: holder.isPluginAvailable,
  },
  registerPlugin: (name: string) => {
    holder.registerPlugin(name);
    return name === "SystemBars" ? holder.systemBars : holder.plugin;
  },
}));

import {
  ANDROID_UPDATE_MAX_CODE,
  ANDROID_UPDATE_MIN_CODE,
  ANDROID_UPDATE_STORAGE_KEY,
  ANDROID_UPDATE_TEXT,
  ANDROID_UPDATE_UI_TIMEOUT_MS,
  ANDROID_UPDATE_WEEK_MS,
  androidUpdateMessage,
  androidVersionName,
  attachAndroidUpdate,
  checkAndroidUpdates,
  dismissAndroidUpdate,
  getAndroidUpdateSnapshot,
  isValidAndroidCode,
  markAndroidUpdateOpened,
  openAndroidDownloadPage,
  resetAndroidUpdateForTests,
  setAndroidUpdateEnabled,
  setAndroidUpdateScreenActive,
} from "./androidUpdate";

const T0 = 1_700_000_000_000;
const DEFAULTS = '{"on":true,"opened":false,"lastAutoAt":null,"dismissedCode":null}';

function stored(over: Partial<{ on: boolean; opened: boolean; lastAutoAt: number | null; dismissedCode: number | null }> = {}) {
  return JSON.stringify({ on: true, opened: false, lastAutoAt: null, dismissedCode: null, ...over });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

interface EnvOptions {
  url?: string;
  top?: boolean;
  visibility?: "visible" | "hidden" | "prerender";
  onLine?: boolean | undefined;
  storage?: Record<string, string>;
  native?: boolean;
  platform?: string;
  pluginAvailable?: boolean;
}

function setupEnv(options: EnvOptions = {}) {
  const values = new Map(Object.entries(options.storage ?? {}));
  const state = {
    throwGet: false,
    throwSet: false,
    silentSet: false,
    writes: [] as string[],
    keysRead: [] as string[],
  };
  const storage = {
    getItem(key: string) {
      state.keysRead.push(key);
      if (state.throwGet) throw new Error("blocked");
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      state.writes.push(value);
      if (state.throwSet) throw new Error("full");
      if (state.silentSet) return;
      values.set(key, String(value));
    },
    removeItem(key: string) { values.delete(key); },
  };
  const parsed = new URL(options.url ?? "https://localhost/");
  const location = {
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port,
    username: parsed.username,
    password: parsed.password,
    href: parsed.href,
  };
  const target = new EventTarget();
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const win: Record<string, any> = {
    location,
    localStorage: storage,
    addEventListener(type: string, listener: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
      target.addEventListener(type, listener, opts);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject, opts?: EventListenerOptions) {
      listeners.get(type)?.delete(listener);
      target.removeEventListener(type, listener, opts);
    },
    dispatchEvent(event: Event) { return target.dispatchEvent(event); },
  };
  if (options.top === false) win.top = {};
  else win.top = win;
  const doc: Record<string, unknown> = {
    visibilityState: options.visibility ?? "visible",
    documentElement: {
      style: {},
      classList: { contains: () => false, toggle: () => {} },
      getAttribute: () => null,
      setAttribute: () => {},
      removeAttribute: () => {},
    },
    head: { querySelector: () => null },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  win.document = doc;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { onLine: Object.hasOwn(options, "onLine") ? options.onLine : true });
  const fetchSpy = vi.fn(() => { throw new Error("network denied"); });
  vi.stubGlobal("fetch", fetchSpy);
  holder.isNativePlatform.mockReturnValue(options.native ?? true);
  holder.getPlatform.mockReturnValue(options.platform ?? "android");
  holder.isPluginAvailable.mockReturnValue(options.pluginAvailable ?? true);
  return { win, doc, values, state, storage, fetchSpy, listeners, location };
}

function fakePlugin(overrides: {
  getInfo?: () => unknown;
  fetchLatest?: (options?: { cancel?: boolean }) => unknown;
  openDownloadPage?: () => unknown;
} = {}) {
  const getInfo = vi.fn(overrides.getInfo ?? (() => Promise.resolve({ configured: true, installedCode: 100200 })));
  const fetchLatest = vi.fn(overrides.fetchLatest ?? (() => Promise.resolve({ status: "checked", code: 100201 })));
  const openDownloadPage = vi.fn(overrides.openDownloadPage ?? (() => Promise.resolve({ ok: true })));
  return { plugin: { getInfo, fetchLatest, openDownloadPage }, getInfo, fetchLatest, openDownloadPage };
}

const cleanups: Array<() => void> = [];
function track(dispose: () => void): () => void {
  cleanups.push(dispose);
  return dispose;
}

async function configured(options: {
  storage?: Record<string, string>;
  env?: EnvOptions;
  plugin?: Parameters<typeof fakePlugin>[0];
  installedCode?: number;
  latest?: unknown | (() => unknown) | ((options?: { cancel?: boolean }) => unknown);
  open?: () => unknown;
  screen?: boolean;
} = {}) {
  const env = setupEnv({ ...options.env, ...(options.storage ? { storage: options.storage } : {}) });
  const installed = options.installedCode ?? 100200;
  const latest = options.latest;
  const fake = fakePlugin({
    getInfo: options.plugin?.getInfo ?? (() => Promise.resolve({ configured: true, installedCode: installed })),
    fetchLatest: options.plugin?.fetchLatest ?? (() => Promise.resolve(latest === undefined ? { status: "checked", code: 100201 } : latest)),
    openDownloadPage: options.plugin?.openDownloadPage ?? options.open ?? (() => Promise.resolve({ ok: true })),
  });
  holder.plugin = fake.plugin;
  if (options.screen !== false) setAndroidUpdateScreenActive("home", true);
  const dispose = track(attachAndroidUpdate());
  await settle();
  return { ...env, fake, dispose };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  holder.plugin = null;
  holder.registerPlugin.mockClear();
  holder.isNativePlatform.mockReset().mockReturnValue(true);
  holder.getPlatform.mockReset().mockReturnValue("android");
  holder.isPluginAvailable.mockReset().mockReturnValue(true);
  holder.systemBars.setStyle.mockClear();
  resetAndroidUpdateForTests();
});

afterEach(() => {
  while (cleanups.length) {
    try { cleanups.pop()!(); } catch { /* teardown is best effort */ }
  }
  resetAndroidUpdateForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Android update environment and plugin", () => {
  it("missing plugin gives zero UI, storage or traffic", async () => {
    const env = setupEnv({ pluginAvailable: false });
    const fake = fakePlugin();
    holder.plugin = fake.plugin;
    const dispose = track(attachAndroidUpdate());
    await settle();
    expect(holder.registerPlugin).not.toHaveBeenCalledWith("AndroidUpdate");
    expect(fake.getInfo).not.toHaveBeenCalled();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(env.values.size).toBe(0);
    expect(env.state.writes).toEqual([]);
    expect(env.fetchSpy).not.toHaveBeenCalled();
    expect(getAndroidUpdateSnapshot().available).toBe(false);
    dispose();
  });

  it.each([
    ["registerPlugin returns nothing", null],
    ["registerPlugin is incomplete", { getInfo: vi.fn() }],
  ])("%s: zero UI, storage or traffic", async (_name, returned) => {
    const env = setupEnv();
    holder.plugin = returned;
    const dispose = track(attachAndroidUpdate());
    await settle();
    expect(fakePlugin().getInfo).not.toHaveBeenCalled();
    expect(env.values.size).toBe(0);
    expect(env.state.writes).toEqual([]);
    expect(getAndroidUpdateSnapshot().available).toBe(false);
    dispose();
  });

  it.each([
    ["unconfigured", { configured: false, installedCode: 100200 }],
    ["missing configured", { installedCode: 100200 }],
    ["configured is not true", { configured: 1, installedCode: 100200 }],
    ["missing installedCode", { configured: true }],
    ["zero installedCode", { configured: true, installedCode: 0 }],
    ["too large installedCode", { configured: true, installedCode: 2_100_000_001 }],
    ["fractional installedCode", { configured: true, installedCode: 100200.5 }],
    ["string installedCode", { configured: true, installedCode: "100200" }],
    ["array reply", []],
    ["null reply", null],
  ])("getInfo %s: zero UI, storage or traffic", async (_name, reply) => {
    const env = setupEnv();
    const fake = fakePlugin({ getInfo: () => Promise.resolve(reply) });
    holder.plugin = fake.plugin;
    const dispose = track(attachAndroidUpdate());
    await settle();
    expect(fake.getInfo).toHaveBeenCalledOnce();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(fake.openDownloadPage).not.toHaveBeenCalled();
    expect(env.values.size).toBe(0);
    expect(env.state.writes).toEqual([]);
    expect(env.fetchSpy).not.toHaveBeenCalled();
    expect(getAndroidUpdateSnapshot().available).toBe(false);
    dispose();
  });

  it("getInfo rejection gives zero UI, storage or traffic", async () => {
    const env = setupEnv();
    const fake = fakePlugin({ getInfo: () => Promise.reject(new Error("bad")) });
    holder.plugin = fake.plugin;
    const dispose = track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(env.values.size).toBe(0);
    expect(getAndroidUpdateSnapshot().available).toBe(false);
    dispose();
  });

  it.each([
    ["website", { native: false }],
    ["iOS", { native: true, platform: "ios" }],
    ["desktop", { native: false, platform: "web" }],
    ["http", { url: "http://localhost/" }],
    ["other host", { url: "https://example.com/" }],
    ["port", { url: "https://localhost:8443/" }],
    ["username", { url: "https://user@localhost/" }],
    ["iframe", { top: false }],
  ])("%s gives zero UI, storage or traffic", async (_name, options) => {
    const env = setupEnv(options);
    const fake = fakePlugin();
    holder.plugin = fake.plugin;
    markAndroidUpdateOpened();
    const dispose = track(attachAndroidUpdate());
    await settle();
    expect(holder.registerPlugin).not.toHaveBeenCalledWith("AndroidUpdate");
    expect(fake.getInfo).not.toHaveBeenCalled();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(env.values.size).toBe(0);
    expect(env.state.writes).toEqual([]);
    expect(env.state.keysRead).toEqual([]);
    expect(env.fetchSpy).not.toHaveBeenCalled();
    expect(getAndroidUpdateSnapshot().available).toBe(false);
    dispose();
  });

  it("attaches once on Android, validates getInfo and disposes its listeners", async () => {
    const env = setupEnv();
    const fake = fakePlugin();
    holder.plugin = fake.plugin;
    const { installAndroidShell } = await import("./androidShell");
    holder.registerPlugin.mockClear();
    const disposeShell = installAndroidShell();
    const second = attachAndroidUpdate();
    await settle();
    expect(holder.registerPlugin.mock.calls.filter(([name]) => name === "AndroidUpdate")).toHaveLength(1);
    expect(fake.getInfo).toHaveBeenCalledOnce();
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe(DEFAULTS);
    expect(getAndroidUpdateSnapshot()).toMatchObject({ available: true, installedCode: 100200 });
    disposeShell?.();
    second();
    expect(getAndroidUpdateSnapshot().available).toBe(false);
    expect(env.listeners.get("omalang:native-resume")?.size ?? 0).toBe(0);
    expect(env.listeners.get("offline")?.size ?? 0).toBe(0);
    fake.fetchLatest.mockClear();
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
  });
});

describe("device storage record", () => {
  it("keeps the exact defaults JSON in device localStorage and uses no sync or network", async () => {
    const env = await configured();
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe(DEFAULTS);
    expect(env.values.size).toBe(1);
    expect(env.state.writes).toEqual([DEFAULTS]);
    expect(env.state.keysRead.every((key) => key === ANDROID_UPDATE_STORAGE_KEY)).toBe(true);
    expect(env.fetchSpy).not.toHaveBeenCalled();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      available: true, installedCode: 100200, on: true, opened: false,
      lastAutoAt: null, dismissedCode: null, offerCode: null,
    });
  });

  it("reads an existing valid record without rewriting it", async () => {
    const saved = stored({ on: false, opened: true, lastAutoAt: 123, dismissedCode: 100201 });
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: saved } });
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe(saved);
    expect(env.state.writes).toEqual([]);
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      on: false, opened: true, lastAutoAt: 123, dismissedCode: 100201,
    });
  });

  it.each([
    ["not JSON", "{broken"],
    ["missing field", '{"on":true,"opened":true,"lastAutoAt":null}'],
    ["extra field", '{"on":true,"opened":true,"lastAutoAt":null,"dismissedCode":null,"x":1}'],
    ["wrong on type", '{"on":"yes","opened":true,"lastAutoAt":null,"dismissedCode":null}'],
    ["wrong opened type", '{"on":true,"opened":1,"lastAutoAt":null,"dismissedCode":null}'],
    ["wrong lastAutoAt", '{"on":true,"opened":true,"lastAutoAt":"now","dismissedCode":null}'],
    ["out of range dismissedCode", '{"on":true,"opened":true,"lastAutoAt":null,"dismissedCode":0}'],
    ["array", "[]"],
  ])("corrupt storage (%s) blocks automation and is not overwritten", async (_name, raw) => {
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: raw } });
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe(raw);
    expect(getAndroidUpdateSnapshot().available).toBe(true);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
    markAndroidUpdateOpened();
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe(raw);
    expect(getAndroidUpdateSnapshot().opened).toBe(false);
  });

  it.each([
    ["throws", true, false],
    ["silently drops", false, true],
  ] as const)("unwritable storage (%s) blocks automatic checks and rolls back", async (_name, throwSet, silentSet) => {
    const saved = stored({ opened: true, lastAutoAt: 12345 });
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: saved } });
    env.state.throwSet = throwSet;
    env.state.silentSet = silentSet;
    const fake = fakePlugin();
    holder.plugin = fake.plugin;
    setAndroidUpdateScreenActive("home", true);
    track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe(saved);
    expect(getAndroidUpdateSnapshot().lastAutoAt).toBe(12345);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
  });

  it("unreadable localStorage blocks automation", async () => {
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) } });
    env.state.throwGet = true;
    const fake = fakePlugin();
    holder.plugin = fake.plugin;
    track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(getAndroidUpdateSnapshot()).toMatchObject({ available: true, opened: false });
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
  });
});

describe("marking a successful Learn as opened", () => {
  it("queues opening until configuration resolves, without triggering auto", async () => {
    const env = setupEnv();
    const info = deferred<unknown>();
    const fake = fakePlugin({ getInfo: () => info.promise });
    holder.plugin = fake.plugin;
    track(attachAndroidUpdate());
    markAndroidUpdateOpened();
    expect(env.values.size).toBe(0);
    expect(env.state.writes).toEqual([]);
    info.resolve({ configured: true, installedCode: 100200 });
    await settle();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!)).toEqual({
      on: true, opened: true, lastAutoAt: null, dismissedCode: null,
    });
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(getAndroidUpdateSnapshot().opened).toBe(true);
    setAndroidUpdateScreenActive("home", true);
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledOnce();
    expect(fake.fetchLatest).toHaveBeenCalledWith();
  });

  it("queues an opening that comes before the shell attaches", async () => {
    const env = setupEnv();
    markAndroidUpdateOpened();
    const fake = fakePlugin();
    holder.plugin = fake.plugin;
    track(attachAndroidUpdate());
    await settle();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).opened).toBe(true);
    expect(fake.fetchLatest).not.toHaveBeenCalled();
  });

  it("does not write a queued opening when the plugin is unconfigured", async () => {
    const env = setupEnv();
    const info = deferred<unknown>();
    const fake = fakePlugin({ getInfo: () => info.promise });
    holder.plugin = fake.plugin;
    track(attachAndroidUpdate());
    markAndroidUpdateOpened();
    info.resolve({ configured: false, installedCode: 100200 });
    await settle();
    expect(env.values.size).toBe(0);
    expect(env.state.writes).toEqual([]);
    expect(getAndroidUpdateSnapshot().available).toBe(false);
  });

  it("does not rewrite storage when already opened", async () => {
    const saved = stored({ opened: true, lastAutoAt: T0 });
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: saved } });
    markAndroidUpdateOpened();
    await settle();
    expect(env.state.writes).toEqual([]);
  });
});

describe("automatic weekly check", () => {
  it("returning Home after the first Learn without resume leaves the timestamp untouched", async () => {
    const env = await configured({ screen: false });
    markAndroidUpdateOpened();
    setAndroidUpdateScreenActive("home", true);
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBeNull();
  });

  it("switching weekly checks on then navigating without resume leaves the timestamp untouched", async () => {
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true, on: false }) } });
    setAndroidUpdateEnabled(true);
    setAndroidUpdateScreenActive("home", false);
    setAndroidUpdateScreenActive("settings", true);
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBeNull();
  });

  it("a lesson resume is consumed once by Home even when the next screen opens a week later", async () => {
    const env = await configured({ screen: false });
    markAndroidUpdateOpened();
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
    setAndroidUpdateScreenActive("home", true);
    await settle();
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();
    vi.setSystemTime(T0 + ANDROID_UPDATE_WEEK_MS);
    setAndroidUpdateScreenActive("home", false);
    setAndroidUpdateScreenActive("settings", true);
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBe(T0);
  });

  it.each(["a Learn", "a review", "the welcome", "the intake"])(
    "coming back during %s starts no automatic look and uses no timestamp; Home makes it up",
    async (_screen) => {
      const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) } });
      const fake = fakePlugin();
      holder.plugin = fake.plugin;
      track(attachAndroidUpdate());
      await settle();
      expect(fake.fetchLatest).not.toHaveBeenCalled();
      expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBeNull();

      env.win.dispatchEvent(new Event("omalang:native-resume"));
      await settle();
      expect(fake.fetchLatest).not.toHaveBeenCalled();
      expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBeNull();

      setAndroidUpdateScreenActive("home", true);
      await settle();
      expect(fake.fetchLatest).toHaveBeenCalledOnce();
      expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBe(T0);
    },
  );

  it("runs at cold start only when opened, visible, online and on, persisting Date.now before fetchLatest", async () => {
    const writtenBeforeFetch: Array<string | undefined> = [];
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) } });
    const fake = fakePlugin({
      fetchLatest: () => {
        writtenBeforeFetch.push(env.values.get(ANDROID_UPDATE_STORAGE_KEY));
        return Promise.resolve({ status: "checked", code: 100201 });
      },
    });
    holder.plugin = fake.plugin;
    setAndroidUpdateScreenActive("home", true);
    track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledOnce();
    expect(fake.fetchLatest).toHaveBeenCalledWith();
    expect(JSON.parse(writtenBeforeFetch[0]!)).toMatchObject({ lastAutoAt: T0 });
    expect(getAndroidUpdateSnapshot()).toMatchObject({ lastAutoAt: T0, offerCode: 100201 });
    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["not opened", { opened: false }, {}],
    ["hidden", { opened: true }, { visibility: "hidden" as const }],
    ["offline false", { opened: true }, { onLine: false }],
    ["online not exactly true", { opened: true }, { onLine: undefined }],
    ["weekly check off", { opened: true, on: false }, {}],
  ])("cold start: skipped when %s", async (_name, state, envOptions) => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored(state) },
      env: envOptions,
    });
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
    // A queued/recorded opening never turns into an automatic check either.
    markAndroidUpdateOpened();
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
  });

  it("native resume checks only when opened, visible, online and on, and not on navigation, lesson, toggle or reconnect", async () => {
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) } });
    const { fake, win, doc } = env;
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    markAndroidUpdateOpened();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    doc.visibilityState = "visible";
    win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledTimes(1);
    fake.fetchLatest.mockClear();

    // After the attempt, none of these re-trigger: navigation, opening another lesson, toggle, reconnect.
    vi.setSystemTime(T0 + 1);
    doc.visibilityState = "visible";
    win.dispatchEvent(new Event("online"));
    win.dispatchEvent(new Event("popstate"));
    win.dispatchEvent(new Event("hashchange"));
    setAndroidUpdateEnabled(false);
    setAndroidUpdateEnabled(true);
    markAndroidUpdateOpened();
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
  });

  it("native resume skips hidden, offline, off and unopened states", async () => {
    const env = setupEnv({
      visibility: "hidden",
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) },
    });
    const fake = fakePlugin();
    holder.plugin = fake.plugin;
    setAndroidUpdateScreenActive("home", true);
    track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();

    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();

    env.doc.visibilityState = "visible";
    vi.stubGlobal("navigator", { onLine: false });
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();

    vi.stubGlobal("navigator", { onLine: true });
    setAndroidUpdateEnabled(false);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();

    setAndroidUpdateEnabled(true);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledOnce();
  });

  it("waits 604800000 ms between automatic attempts, exactly at the boundary", async () => {
    const saved = stored({ opened: true, lastAutoAt: T0 - (ANDROID_UPDATE_WEEK_MS - 1) });
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: saved } });
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();

    vi.setSystemTime(T0 + 1);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();
    expect(getAndroidUpdateSnapshot().lastAutoAt).toBe(T0 + 1);
  });

  it("allows a cold-start attempt exactly seven days after the last one", async () => {
    const saved = stored({ opened: true, lastAutoAt: T0 - ANDROID_UPDATE_WEEK_MS });
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: saved } });
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();
    expect(getAndroidUpdateSnapshot().lastAutoAt).toBe(T0);
  });

  it("records a failure and does not retry it before seven days", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) },
      latest: { status: "failed" },
    });
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      lastAutoAt: T0, offerCode: null, manualMessage: null, actionMessage: null,
    });
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toContain(`"lastAutoAt":${T0}`);

    vi.setSystemTime(T0 + ANDROID_UPDATE_WEEK_MS - 1);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();

    vi.setSystemTime(T0 + ANDROID_UPDATE_WEEK_MS);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(env.fake.fetchLatest).toHaveBeenCalledTimes(2);
  });

  it("keeps automatic offline, malformed, rejected and timeout errors silent after recording the attempt", async () => {
    for (const latest of [
      () => Promise.resolve({ status: "offline" }),
      () => Promise.resolve({ status: "checked", code: 0 }),
      () => Promise.reject(new Error("no")),
      () => new Promise(() => {}),
    ]) {
      resetAndroidUpdateForTests();
      cleanups.length = 0;
      vi.setSystemTime(T0);
      const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) } });
      const fake = fakePlugin({ fetchLatest: latest });
      holder.plugin = fake.plugin;
      setAndroidUpdateScreenActive("home", true);
      const dispose = attachAndroidUpdate();
      await settle();
      expect(fake.fetchLatest).toHaveBeenCalledOnce();
      if (latest.toString().includes("Promise(() => {}")) {
        await vi.advanceTimersByTimeAsync(ANDROID_UPDATE_UI_TIMEOUT_MS);
      }
      expect(getAndroidUpdateSnapshot()).toMatchObject({
        lastAutoAt: T0, offerCode: null, manualMessage: null, actionMessage: null,
      });
      expect(env.fetchSpy).not.toHaveBeenCalled();
      dispose();
    }
  });

  it("reads the stored record afresh before an automatic look: stored off, opened and timestamps count", async () => {
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) } });
    const fake = fakePlugin();
    holder.plugin = fake.plugin;
    track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();

    env.values.set(ANDROID_UPDATE_STORAGE_KEY, stored({ on: false, opened: true }));
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    setAndroidUpdateScreenActive("home", true);
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBeNull();
    expect(getAndroidUpdateSnapshot().on).toBe(false);

    const recent = T0 - (ANDROID_UPDATE_WEEK_MS - 1);
    env.values.set(ANDROID_UPDATE_STORAGE_KEY, stored({ on: true, opened: true, lastAutoAt: recent }));
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBe(recent);

    env.values.set(ANDROID_UPDATE_STORAGE_KEY, stored({ on: true, opened: false, lastAutoAt: null }));
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).lastAutoAt).toBeNull();
    expect(getAndroidUpdateSnapshot().opened).toBe(false);
  });

  it("reads the stored record afresh before each save and never overwrites a newer timestamp or stored off", async () => {
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) } });

    env.values.set(ANDROID_UPDATE_STORAGE_KEY, stored({ on: false, opened: true, lastAutoAt: 123456, dismissedCode: null }));
    dismissAndroidUpdate(100201);
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!)).toEqual({
      on: false, opened: true, lastAutoAt: 123456, dismissedCode: 100201,
    });
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      on: false, opened: true, lastAutoAt: 123456, dismissedCode: 100201,
    });

    env.values.set(ANDROID_UPDATE_STORAGE_KEY, stored({ on: false, opened: false, lastAutoAt: 777, dismissedCode: 99_999_999 }));
    markAndroidUpdateOpened();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!)).toEqual({
      on: false, opened: true, lastAutoAt: 777, dismissedCode: 99_999_999,
    });
    const writes = env.state.writes.length;
    markAndroidUpdateOpened();
    expect(env.state.writes.length).toBe(writes);

    env.values.set(ANDROID_UPDATE_STORAGE_KEY, stored({ on: false, opened: true, lastAutoAt: 888, dismissedCode: 555 }));
    setAndroidUpdateEnabled(true);
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!)).toEqual({
      on: true, opened: true, lastAutoAt: 888, dismissedCode: 555,
    });
  });

  it("a corrupted record found afresh blocks a save and stays untouched", async () => {
    const env = await configured({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) } });
    env.values.set(ANDROID_UPDATE_STORAGE_KEY, "{broken");
    setAndroidUpdateEnabled(false);
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe("{broken");
    expect(getAndroidUpdateSnapshot().actionMessage).toBe(ANDROID_UPDATE_TEXT.saveFailed);
    dismissAndroidUpdate(100201);
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe("{broken");
  });

  it("remounting keeps the stored attempt and forgets the in-memory offer", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) },
      latest: { status: "checked", code: 100201 },
    });
    expect(getAndroidUpdateSnapshot().offerCode).toBe(100201);
    cleanups.pop()?.();
    expect(getAndroidUpdateSnapshot().available).toBe(false);

    const second = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: env.values.get(ANDROID_UPDATE_STORAGE_KEY)! },
      latest: { status: "checked", code: 100202 },
    });
    expect(second.fake.fetchLatest).not.toHaveBeenCalled();
    expect(getAndroidUpdateSnapshot().offerCode).toBeNull();
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!)).toEqual({
      on: true, opened: true, lastAutoAt: T0, dismissedCode: null,
    });

    vi.setSystemTime(T0 + ANDROID_UPDATE_WEEK_MS);
    cleanups.pop()?.();
    const third = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: env.values.get(ANDROID_UPDATE_STORAGE_KEY)! },
      latest: { status: "checked", code: 100202 },
    });
    expect(third.fake.fetchLatest).toHaveBeenCalledOnce();
    expect(getAndroidUpdateSnapshot().offerCode).toBe(100202);
  });
});

describe("off, cancel, stale results and offers", () => {
  it("turning weekly checks off persists on:false, cancels only a running automatic fetch and ignores its late result", async () => {
    const pending = deferred<unknown>();
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true, lastAutoAt: T0 - ANDROID_UPDATE_WEEK_MS - 1 }) } });
    const fake = fakePlugin({
      getInfo: () => Promise.resolve({ configured: true, installedCode: 100200 }),
      fetchLatest: (options) => {
        if (options?.cancel) return Promise.resolve({ status: "failed" });
        return pending.promise;
      },
    });
    holder.plugin = fake.plugin;
    setAndroidUpdateScreenActive("home", true);
    track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledTimes(1);
    expect(fake.fetchLatest).toHaveBeenLastCalledWith();

    setAndroidUpdateEnabled(false);
    expect(fake.fetchLatest).toHaveBeenLastCalledWith({ cancel: true });
    expect(fake.fetchLatest).toHaveBeenCalledTimes(2);
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).on).toBe(false);
    pending.resolve({ status: "checked", code: 100201 });
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({ on: false, offerCode: null });

    setAndroidUpdateEnabled(true);
    expect(fake.fetchLatest).toHaveBeenCalledTimes(2);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledTimes(2);
  });

  it("going offline cancels a running automatic fetch and its late result is ignored", async () => {
    const pending = deferred<unknown>();
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) } });
    const fake = fakePlugin({
      fetchLatest: (options) => options?.cancel ? Promise.resolve({}) : pending.promise,
    });
    holder.plugin = fake.plugin;
    setAndroidUpdateScreenActive("home", true);
    track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledOnce();
    env.win.dispatchEvent(new Event("offline"));
    expect(fake.fetchLatest).toHaveBeenLastCalledWith({ cancel: true });
    pending.resolve({ status: "checked", code: 100201 });
    await settle();
    expect(getAndroidUpdateSnapshot().offerCode).toBeNull();
    vi.stubGlobal("navigator", { onLine: true });
    env.win.dispatchEvent(new Event("online"));
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledTimes(2);
  });

  it("teardown cancels a running automatic fetch and removes listeners; late results are ignored", async () => {
    const pending = deferred<unknown>();
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) } });
    const fake = fakePlugin({
      fetchLatest: (options) => options?.cancel ? Promise.resolve({}) : pending.promise,
    });
    holder.plugin = fake.plugin;
    setAndroidUpdateScreenActive("home", true);
    const dispose = attachAndroidUpdate();
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledOnce();
    dispose();
    expect(fake.fetchLatest).toHaveBeenLastCalledWith({ cancel: true });
    expect(env.listeners.get("omalang:native-resume")?.size ?? 0).toBe(0);
    expect(env.listeners.get("offline")?.size ?? 0).toBe(0);
    pending.resolve({ status: "checked", code: 100201 });
    await settle();
    expect(getAndroidUpdateSnapshot().available).toBe(false);
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(fake.fetchLatest).toHaveBeenCalledTimes(2);
  });

  it("a manual check cancels any running automatic fetch first and starts fresh; the automatic result is stale", async () => {
    const autoPending = deferred<unknown>();
    const manualPending = deferred<unknown>();
    const order: string[] = [];
    let normal = 0;
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: true }) } });
    const fake = fakePlugin({
      fetchLatest: (options) => {
        if (options?.cancel) { order.push("cancel"); return Promise.resolve({}); }
        normal += 1;
        order.push(`fetch:${normal}`);
        return normal === 1 ? autoPending.promise : manualPending.promise;
      },
    });
    holder.plugin = fake.plugin;
    setAndroidUpdateScreenActive("home", true);
    track(attachAndroidUpdate());
    await settle();
    expect(order).toEqual(["fetch:1"]);

    checkAndroidUpdates();
    expect(order.slice(0, 3)).toEqual(["fetch:1", "cancel", "fetch:2"]);
    expect(getAndroidUpdateSnapshot().manualBusy).toBe(true);
    manualPending.resolve({ status: "checked", code: 100202 });
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      manualBusy: false, manualCode: 100202, offerCode: 100202,
      manualMessage: "A newer version of Omalang is available.",
    });
    autoPending.resolve({ status: "checked", code: 100201 });
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      manualCode: 100202, offerCode: 100202, manualMessage: "A newer version of Omalang is available.",
    });
    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it("turning weekly checks off during a manual check does not cancel it", async () => {
    const manualPending = deferred<unknown>();
    const env = setupEnv({ storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ on: false, opened: false }) } });
    const fake = fakePlugin({ fetchLatest: () => manualPending.promise });
    holder.plugin = fake.plugin;
    track(attachAndroidUpdate());
    await settle();
    expect(fake.fetchLatest).not.toHaveBeenCalled();
    checkAndroidUpdates();
    expect(fake.fetchLatest).toHaveBeenCalledTimes(1);
    setAndroidUpdateEnabled(true);
    setAndroidUpdateEnabled(false);
    expect(fake.fetchLatest).toHaveBeenCalledTimes(1);
    manualPending.resolve({ status: "checked", code: 100201 });
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      on: false, manualBusy: false, manualCode: 100201, offerCode: 100201,
      manualMessage: "A newer version of Omalang is available.",
    });
    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it("a stale earlier manual check cannot cancel the newer manual check's timeout", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
    });
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    env.fake.fetchLatest
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    checkAndroidUpdates();
    checkAndroidUpdates();
    expect(env.fake.fetchLatest).toHaveBeenCalledTimes(2);
    first.resolve({ status: "checked", code: 100201 });
    await settle();
    expect(getAndroidUpdateSnapshot().manualBusy).toBe(true);
    await vi.advanceTimersByTimeAsync(ANDROID_UPDATE_UI_TIMEOUT_MS);
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      manualBusy: false, manualMessage: ANDROID_UPDATE_TEXT.checkFailed, offerCode: null,
    });
    second.resolve({ status: "checked", code: 100201 });
    await settle();
    expect(getAndroidUpdateSnapshot().manualMessage).toBe(ANDROID_UPDATE_TEXT.checkFailed);
  });

  it("an automatic equal or lower result clears both the Home offer and the Settings manual offer", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
    });
    env.fake.fetchLatest.mockResolvedValueOnce({ status: "checked", code: 100201 });
    checkAndroidUpdates();
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      offerCode: 100201, manualCode: 100201,
      manualMessage: "A newer version of Omalang is available.",
    });

    markAndroidUpdateOpened();
    env.fake.fetchLatest.mockResolvedValueOnce({ status: "checked", code: 100200 });
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      offerCode: null, manualCode: null, manualMessage: null,
      lastAutoAt: T0,
    });
  });

  it("an automatic higher result updates an existing Settings offer too", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
    });
    env.fake.fetchLatest.mockResolvedValueOnce({ status: "checked", code: 100201 });
    checkAndroidUpdates();
    await settle();
    markAndroidUpdateOpened();
    env.fake.fetchLatest.mockResolvedValueOnce({ status: "checked", code: 100300 });
    env.win.dispatchEvent(new Event("omalang:native-resume"));
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      offerCode: 100300, manualCode: 100300,
      manualMessage: "Omalang 0.1.3 is available.",
    });
  });

  it("clears an in-memory offer when a later successful check is equal or lower", async () => {
    let reply: unknown = { status: "checked", code: 100201 };
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
      latest: undefined,
    });
    env.fake.fetchLatest.mockImplementation(() => Promise.resolve(reply));
    checkAndroidUpdates();
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({ offerCode: 100201, manualCode: 100201 });
    reply = { status: "checked", code: 100200 };
    checkAndroidUpdates();
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      offerCode: null, manualCode: null, manualMessage: "Omalang is up to date.",
    });
    reply = { status: "checked", code: 99999 };
    checkAndroidUpdates();
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      offerCode: null, manualCode: null, manualMessage: "Omalang is up to date.",
    });
  });
});

describe("manual check, messages, Later and download page", () => {
  it("checks manually even when weekly checks are off and before any lesson", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ on: false, opened: false }) },
      installedCode: 100100,
      latest: { status: "checked", code: 100200 },
    });
    expect(env.fake.fetchLatest).not.toHaveBeenCalled();
    checkAndroidUpdates();
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();
    expect(env.fake.fetchLatest).toHaveBeenCalledWith();
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      manualMessage: "Omalang 0.1.2 is available.",
      manualCode: 100200, offerCode: 100200, manualBusy: false,
    });
  });

  it.each([
    [{ status: "offline" }, ANDROID_UPDATE_TEXT.checkFailed],
    [{ status: "failed" }, ANDROID_UPDATE_TEXT.checkFailed],
    [{ status: "checked", code: 0 }, ANDROID_UPDATE_TEXT.checkFailed],
    [{ status: "checked", code: 2_100_000_001 }, ANDROID_UPDATE_TEXT.checkFailed],
    [{ status: "checked", code: 100200.5 }, ANDROID_UPDATE_TEXT.checkFailed],
    [{ status: "checked", code: "100200" }, ANDROID_UPDATE_TEXT.checkFailed],
    [{}, ANDROID_UPDATE_TEXT.checkFailed],
    [null, ANDROID_UPDATE_TEXT.checkFailed],
  ])("manual failure %j says %s", async (reply, message) => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
      latest: reply,
    });
    checkAndroidUpdates();
    expect(getAndroidUpdateSnapshot().manualBusy).toBe(true);
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      manualBusy: false, manualMessage: message, manualCode: null,
    });
    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it("manual rejected and timed-out fetch says the failure after 6s; late result is ignored", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
    });
    const pending = deferred<unknown>();
    env.fake.fetchLatest.mockImplementationOnce(() => pending.promise);
    checkAndroidUpdates();
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(ANDROID_UPDATE_UI_TIMEOUT_MS - 1);
    expect(getAndroidUpdateSnapshot().manualBusy).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      manualBusy: false, manualMessage: ANDROID_UPDATE_TEXT.checkFailed, manualCode: null,
    });
    pending.resolve({ status: "checked", code: 100201 });
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      manualMessage: ANDROID_UPDATE_TEXT.checkFailed, offerCode: null,
    });

    env.fake.fetchLatest.mockImplementationOnce(() => Promise.reject(new Error("no")));
    checkAndroidUpdates();
    await settle();
    expect(getAndroidUpdateSnapshot().manualMessage).toBe(ANDROID_UPDATE_TEXT.checkFailed);
  });

  it("manual ignores dismissal while Home conditions still know the dismissed code", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false, dismissedCode: 100201 }) },
    });
    checkAndroidUpdates();
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      dismissedCode: 100201,
      manualMessage: "A newer version of Omalang is available.",
      manualCode: 100201, offerCode: 100201,
    });
    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it("Later stores that exact code, hides both notices, and a later manual check shows it again", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
      latest: { status: "checked", code: 100201 },
    });
    checkAndroidUpdates();
    await settle();
    expect(getAndroidUpdateSnapshot().manualCode).toBe(100201);
    dismissAndroidUpdate(100201);
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).dismissedCode).toBe(100201);
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      dismissedCode: 100201, offerCode: null, manualCode: null, manualMessage: null,
    });

    checkAndroidUpdates();
    await settle();
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      dismissedCode: 100201, manualMessage: "A newer version of Omalang is available.",
      manualCode: 100201, offerCode: 100201,
    });
  });

  it("failed persistence keeps the last confirmed state and says it could not save", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
      latest: { status: "checked", code: 100201 },
    });
    checkAndroidUpdates();
    await settle();
    const before = env.values.get(ANDROID_UPDATE_STORAGE_KEY)!;
    env.state.throwSet = true;

    setAndroidUpdateEnabled(false);
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      on: true, actionMessage: ANDROID_UPDATE_TEXT.saveFailed,
    });
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe(before);

    dismissAndroidUpdate(100201);
    expect(getAndroidUpdateSnapshot()).toMatchObject({
      dismissedCode: null, offerCode: 100201, manualCode: 100201,
      actionMessage: ANDROID_UPDATE_TEXT.saveFailed,
    });
    expect(env.values.get(ANDROID_UPDATE_STORAGE_KEY)).toBe(before);

    env.state.throwSet = false;
    setAndroidUpdateEnabled(false);
    expect(getAndroidUpdateSnapshot()).toMatchObject({ on: false, actionMessage: null });
    expect(JSON.parse(env.values.get(ANDROID_UPDATE_STORAGE_KEY)!).on).toBe(false);
  });

  it("Open download page calls the plugin only on the action and reports anything but {ok:true}", async () => {
    const env = await configured({
      storage: { [ANDROID_UPDATE_STORAGE_KEY]: stored({ opened: false }) },
      latest: { status: "checked", code: 100201 },
      open: () => Promise.resolve({ ok: true }),
    });
    checkAndroidUpdates();
    await settle();
    expect(env.fake.openDownloadPage).not.toHaveBeenCalled();

    await openAndroidDownloadPage();
    expect(env.fake.openDownloadPage).toHaveBeenCalledOnce();
    expect(env.fake.openDownloadPage).toHaveBeenCalledWith();
    expect(getAndroidUpdateSnapshot().actionMessage).toBeNull();

    env.fake.openDownloadPage.mockImplementationOnce(() => Promise.resolve({ ok: false }));
    await openAndroidDownloadPage();
    expect(getAndroidUpdateSnapshot().actionMessage).toBe("Couldn’t open the download page.");

    env.fake.openDownloadPage.mockImplementationOnce(() => Promise.resolve({}));
    await openAndroidDownloadPage();
    expect(getAndroidUpdateSnapshot().actionMessage).toBe("Couldn’t open the download page.");

    env.fake.openDownloadPage.mockImplementationOnce(() => Promise.reject(new Error("no")));
    await openAndroidDownloadPage();
    expect(getAndroidUpdateSnapshot().actionMessage).toBe("Couldn’t open the download page.");

    env.fake.openDownloadPage.mockImplementationOnce(() => Promise.resolve({ ok: true }));
    await openAndroidDownloadPage();
    expect(getAndroidUpdateSnapshot().actionMessage).toBeNull();
    expect(env.fake.fetchLatest).toHaveBeenCalledOnce();
  });

  it("formats version codes and messages for the allowed range", () => {
    expect(isValidAndroidCode(ANDROID_UPDATE_MIN_CODE)).toBe(true);
    expect(isValidAndroidCode(ANDROID_UPDATE_MAX_CODE)).toBe(true);
    for (const bad of [0, -1, 2_100_000_001, 1.5, NaN, Infinity, "100200", null]) {
      expect(isValidAndroidCode(bad)).toBe(false);
    }
    expect(androidVersionName(100200)).toBe("0.1.2");
    expect(androidVersionName(100201)).toBe("0.1.2");
    expect(androidVersionName(99999999)).toBe("0.999.999");
    expect(androidVersionName(2_100_000_000)).toBe("21.0.0");
    expect(androidVersionName(100100)).toBe("0.1.1");
    expect(androidUpdateMessage(100200, 100200)).toBe("Omalang is up to date.");
    expect(androidUpdateMessage(100200, 100100)).toBe("Omalang is up to date.");
    expect(androidUpdateMessage(100200, 100201)).toBe("A newer version of Omalang is available.");
    expect(androidUpdateMessage(100100, 100200)).toBe("Omalang 0.1.2 is available.");
    expect(androidUpdateMessage(100200, 100300)).toBe("Omalang 0.1.3 is available.");
  });
});
