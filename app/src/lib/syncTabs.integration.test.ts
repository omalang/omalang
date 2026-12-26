import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({ configured: false, rpc: vi.fn() }));
const owner = "settings-test";
vi.mock("./account", () => ({
  accountsConfigured: () => backend.configured,
  getSession: async () => ({ user: { id: owner } }),
  getAccountClient: async () => ({ rpc: backend.rpc }),
}));

const messages: (() => void)[] = [];
const channels = new Set<TestChannel>();
class TestChannel {
  onmessage?: ({ data }: MessageEvent) => void;

  private readonly name: string;
  constructor(name: string) {
    this.name = name;
    channels.add(this);
  }

  postMessage(data: unknown) {
    for (const other of channels) {
      if (other !== this && other.name === this.name) {
        messages.push(() => other.onmessage?.({ data } as MessageEvent));
      }
    }
  }

  close() {
    channels.delete(this);
  }
}

const windows: EventTarget[] = [];
const values = new Map<string, string>();
function sharedStorage(source: EventTarget) {
  function signal(key: string, newValue: string | null) {
    if (!key.startsWith("polku-settings-updated:")) return;
    for (const target of windows) {
      if (target === source) continue;
      const event = Object.assign(new Event("storage"), { key, newValue });
      messages.push(() => target.dispatchEvent(event));
    }
  }

  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (values.get(key) === value) return;
      values.set(key, value);
      signal(key, value);
    },
    removeItem(key: string) {
      if (values.delete(key)) signal(key, null);
    },
  };
}

async function makeTab(useBroadcast = true, protocol = "https:") {
  vi.resetModules();
  const target = new EventTarget();
  const localStorage = sharedStorage(target);
  const window = Object.assign(target, {
    localStorage,
    location: { protocol, hostname: "test.invalid" },
    BroadcastChannel: useBroadcast ? TestChannel : undefined,
  });
  const activate = () => {
    vi.stubGlobal("window", window);
    vi.stubGlobal("localStorage", localStorage);
  };
  windows.push(window);
  activate();
  const namespace = await import("./localNamespace");
  namespace.setActiveAccountId(owner);
  const prefs = await import("./syncSettings");
  const events = await import("./events");
  const content = await import("./content");
  const forgiving = await import("./settings");
  const sync = await import("./sync");
  prefs.connectSettingsTab();
  const observed = vi.fn(() => [content.getStoredLanguage(), content.getStoredLearnCount(), forgiving.getStoredForgivingCase()]);
  const off = prefs.subscribeAccountPreferences(observed);
  cleanup.push(async () => {
    activate();
    off();
    namespace.setActiveAccountId("anonymous");
    prefs.connectSettingsTab();
    await events.closeEventStore();
  });
  await prefs.finishSettingWrites();
  return { activate, window, namespace, events, content, forgiving, prefs, sync, observed };
}

async function deliver(tab: Awaited<ReturnType<typeof makeTab>>) {
  tab.activate();
  for (const message of messages.splice(0)) message();
  await tab.prefs.finishSettingWrites();
}

const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network disabled")));
  backend.configured = false;
  backend.rpc.mockReset();
});
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  values.clear();
  windows.length = messages.length = 0;
  channels.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("applies the newer edit in both tabs when the older writer finishes last", async () => {
  const older = await makeTab();
  const append = older.events.appendSettingChange;
  const appended = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(older.events, "appendSettingChange").mockImplementation(async (...args) => {
    const event = await append(...args);
    appended.resolve();
    await release.promise;
    return event;
  });
  const olderWrite = older.content.setStoredLearnCount(15);
  await appended.promise;

  const newer = await makeTab();
  await newer.content.setStoredLearnCount(10);
  expect(newer.observed).toHaveReturnedWith(["fi", 10, true]);

  older.activate();
  release.resolve();
  await olderWrite;
  expect(older.observed.mock.results.map(({ value }) => value)).toEqual([["fi", 10, true]]);
  await deliver(older);
  await newer.prefs.finishSettingWrites();
  expect(newer.observed.mock.results.map(({ value }) => value)).toEqual([["fi", 15, true], ["fi", 10, true]]);
  expect(older.content.getStoredLearnCount()).toBe(10);
  expect(newer.content.getStoredLearnCount()).toBe(10);
});

it("keeps a pre-reconcile Learn read on the tab's last applied value", async () => {
  const writer = await makeTab();
  await writer.content.setStoredLearnCount(5);
  const reader = await makeTab();

  writer.activate();
  await writer.content.setStoredLearnCount(10);
  // The writer commits 5 and closes before applying it or sending another hint.
  await writer.events.appendSettingChange(owner, { key: "learn_at_once", value: 5 });
  expect(messages).toHaveLength(1);
  writer.namespace.setActiveAccountId("anonymous");
  writer.prefs.connectSettingsTab();
  await writer.events.closeEventStore();

  reader.activate();
  const mounted = reader.content.getStoredLearnCount();
  reader.window.dispatchEvent(new Event("focus"));
  await reader.prefs.finishSettingWrites();
  expect(mounted).toBe(5);
  expect(reader.content.getStoredLearnCount()).toBe(5);
  expect(reader.observed).not.toHaveBeenCalled();

  const nextWriter = await makeTab();
  await nextWriter.content.setStoredLearnCount(10);
  reader.activate();
  expect(reader.content.getStoredLearnCount()).toBe(5);
  reader.window.dispatchEvent(new Event("focus"));
  await reader.prefs.finishSettingWrites();
  expect(reader.content.getStoredLearnCount()).toBe(10);
  expect(reader.observed.mock.results.map(({ value }) => value)).toEqual([["fi", 10, true]]);
});

it("keeps Learn selection at its applied winner through a sibling's double publish", async () => {
  const selecting = await makeTab();
  const { selectLearnCount } = await import("@/components/LearnCountSelector");
  const read = selecting.events.readSettingWinners;
  const applied = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.spyOn(selecting.events, "readSettingWinners").mockImplementationOnce(async (...args) => {
    await read(...args);
    applied.resolve();
    await resume.promise;
  });
  const completed = Promise.withResolvers<number>();
  selectLearnCount(15, completed.resolve);
  await applied.promise;

  const sibling = await makeTab();
  await sibling.content.setStoredLearnCount(10);
  selecting.activate();
  resume.resolve();
  const selection = await completed.promise;

  sibling.activate();
  await sibling.content.setStoredLearnCount(15);
  await deliver(selecting);
  await sibling.prefs.finishSettingWrites();
  expect(selecting.content.getStoredLearnCount()).toBe(15);
  selecting.window.dispatchEvent(new Event("focus"));
  await selecting.prefs.finishSettingWrites();

  expect(selection).toBe(15);
  expect(selecting.content.getStoredLearnCount()).toBe(15);
  expect(selecting.observed.mock.results.map(({ value }) => value)).toEqual([["fi", 15, true]]);
});

it("reconciles an offline reader on focus after the writer closes before publication", async () => {
  const writer = await makeTab();
  const reader = await makeTab();
  writer.activate();
  // Commit to the shared IndexedDB as the writer does, then close before its read or hint.
  await writer.events.appendSettingChange(owner, { key: "learn_at_once", value: 15 });
  writer.namespace.setActiveAccountId("anonymous");
  writer.prefs.connectSettingsTab();
  await writer.events.closeEventStore();
  expect(messages).toHaveLength(0);

  reader.activate();
  vi.stubGlobal("navigator", { onLine: false });
  expect(reader.content.getStoredLearnCount()).toBe(5);
  reader.window.dispatchEvent(new Event("focus"));
  await reader.prefs.finishSettingWrites();
  expect(reader.observed).toHaveReturnedWith(["fi", 15, true]);

  reader.window.dispatchEvent(new Event("focus"));
  await reader.prefs.finishSettingWrites();
  expect(reader.observed).toHaveBeenCalledOnce();
  expect(backend.rpc).not.toHaveBeenCalled();
  expect(messages).toHaveLength(0);
});

it("reads committed settings as a new tab connects without a hint", async () => {
  const writer = await makeTab();
  await writer.events.appendSettingChange(owner, { key: "forgiving_case", value: false });

  const reader = await makeTab();
  expect(reader.observed).toHaveReturnedWith(["fi", 5, false]);
  expect(reader.observed).toHaveBeenCalledOnce();
  expect(messages).toHaveLength(0);
});

it("uses the storage event when BroadcastChannel is unavailable", async () => {
  const writer = await makeTab(false);
  const reader = await makeTab(false);
  writer.activate();
  await writer.forgiving.setStoredForgivingCase(false);
  await deliver(reader);
  expect(reader.observed).toHaveReturnedWith(["fi", 5, false]);
  expect(reader.observed).toHaveBeenCalledOnce();
  expect(channels.size).toBe(0);
});

it("does not reapply a cached setting on an empty pull before its notification arrives", async () => {
  const writer = await makeTab();
  await writer.content.setStoredLearnCount(10);
  const reader = await makeTab();
  expect((await reader.events.loadEventLog()).all).toHaveLength(1);
  await reader.prefs.replaySyncedSettings();

  writer.activate();
  await writer.content.setStoredLearnCount(15);
  reader.activate();
  backend.configured = true;
  backend.rpc.mockResolvedValue({ data: [] });
  await reader.sync.pull();
  expect(backend.rpc).toHaveBeenCalled();
  expect(reader.content.getStoredLearnCount()).toBe(15);
  expect(reader.observed.mock.results.map(({ value }) => value)).toEqual([["fi", 15, true]]);
  await deliver(reader);
  expect(reader.observed).toHaveBeenCalledOnce();
});

it("notifies a sibling of pulled winners and uses the ID to break timestamp ties", async () => {
  const reader = await makeTab();
  const writer = await makeTab();
  writer.activate();
  const ts = "2026-12-10T12:00:00.000Z";
  for (const [id, value] of [["002", "sv"], ["001", "fi"]] as const) {
    await writer.events.appendLocalEvent({
      id, device: "test", ts, type: "setting_changed", payload: { key: "language", value },
    });
  }
  await writer.prefs.replaySyncedSettings();
  expect(reader.content.getStoredLanguage()).toBe("fi");
  await deliver(reader);
  expect(reader.observed).toHaveReturnedWith(["sv", 5, true]);
});

it("keeps the existing single-webview path on the Tauri protocol", async () => {
  const tab = await makeTab(true, "polku:");
  await tab.content.setStoredLearnCount(10);
  await tab.prefs.replaySyncedSettings();
  expect(tab.observed).toHaveReturnedWith(["fi", 10, true]);
  expect(tab.observed).toHaveBeenCalledOnce();
  expect(channels.size).toBe(0);
});
