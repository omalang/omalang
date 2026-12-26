import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingChangedEvent, WireEvent } from "./events";
import { REPORT_SYNC_PULL_RPC } from "./reportCompatibility";
import { STUDY_PREFERENCES_INTAKE_KEY } from "./studyPreferences";

const backend = vi.hoisted(() => ({ configured: false, rpc: vi.fn() }));
const owner = "account-a";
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

async function makeTab(confirmed = false) {
  vi.resetModules();
  const target = new EventTarget();
  const localStorage = sharedStorage(target);
  const window = Object.assign(target, {
    localStorage,
    location: { protocol: "https:", hostname: "test.invalid" },
    BroadcastChannel: TestChannel,
  });
  const activate = () => {
    vi.stubGlobal("window", window);
    vi.stubGlobal("localStorage", localStorage);
  };
  windows.push(window);
  activate();
  const namespace = await import("./localNamespace");
  if (confirmed) {
    values.set(namespace.accountOwnedStorageKey("language-app-language", owner), "fi");
    values.set(namespace.accountOwnedStorageKey("language-app-course-state", owner), "confirmed");
  }
  const accountLanguage = await import("./accountLanguage");
  accountLanguage.adoptGuestLanguageIfAbsent(owner);
  namespace.setActiveAccountId(owner);
  const prefs = await import("./syncSettings");
  const events = await import("./events");
  const content = await import("./content");
  const start = await import("./accountStart");
  const sync = await import("./sync");
  const accountCourse = await import("./accountCourse");
  prefs.connectSettingsTab();
  cleanup.push(async () => {
    activate();
    namespace.setActiveAccountId("anonymous");
    prefs.connectSettingsTab();
    await events.closeEventStore();
  });
  await prefs.finishSettingWrites();
  const mark = (accountId = owner) => values.get(namespace.accountOwnedStorageKey(STUDY_PREFERENCES_INTAKE_KEY, accountId));
  return { activate, namespace, events, content, start, sync, accountCourse, mark };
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

const pad = (n: number) => String(n).padStart(26, "0");
const settingEvent = (n: number, value: string, ts: string): WireEvent => ({
  id: pad(n), ts, device: "test-device", type: "setting_changed", payload: { key: "language", value },
} as WireEvent);
const reviewEvent = (n: number, lang = "fi", ts = "2026-12-01T09:00:00.000Z"): WireEvent => ({
  id: pad(n), ts, device: "test-device", type: "review", concept: `word-${n}`, lang, mode: "typed", rating: 3,
} as WireEvent);
const serverRow = (serverId: number, event: WireEvent) => ({
  id: serverId, user_id: owner, instance: "omalang", device_id: "test-device",
  event_ulid: event.id, payload: event,
});
const refused = () => ({ data: null, error: { message: "refused" }, status: 400 });

function servePages(pages: Record<string, unknown[]>) {
  backend.rpc.mockImplementation(async (name: string, args: { p_after_id?: string }) => {
    if (name === REPORT_SYNC_PULL_RPC) {
      const rows = pages[args.p_after_id ?? "0"];
      if (rows) return { data: rows };
    }
    return refused();
  });
}

async function confirmedTab() {
  const tab = await makeTab(true);
  expect(tab.accountCourse.accountCourseKnown()).toBe(true);
  return tab;
}

async function languageEvents(events: typeof import("./events")) {
  return (await events.loadEventLog()).all.filter((event): event is SettingChangedEvent =>
    event.type === "setting_changed" && event.payload.key === "language");
}

describe("accountHasStarted", () => {
  it("1. ignores a guest's mark, keeps their course and skips a second pull", async () => {
    values.set(STUDY_PREFERENCES_INTAKE_KEY, "1");
    values.set("language-app-language", "sv");
    const tab = await makeTab();
    backend.configured = true;
    servePages({ "0": [] });
    await tab.sync.pull();
    expect(await tab.start.accountHasStarted()).toBe(false);
    expect(tab.mark()).toBeUndefined();
    expect(backend.rpc.mock.calls.filter(([name]) => name === REPORT_SYNC_PULL_RPC)).toHaveLength(1);
    expect(tab.content.getStoredLanguage()).toBe("sv");
  });

  it("2. a review pulled from the server marks only the account", async () => {
    const tab = await makeTab();
    backend.configured = true;
    servePages({ "0": [serverRow(1, reviewEvent(1))] });
    await tab.sync.pull();
    expect(await tab.start.accountHasStarted()).toBe(true);
    expect(tab.mark()).toBe("1");
    expect(values.has(STUDY_PREFERENCES_INTAKE_KEY)).toBe(false);
  });

  it("3. a progress reset alone counts even offline", async () => {
    const tab = await makeTab();
    await tab.events.appendProgressReset("fi");
    expect(await tab.start.accountHasStarted()).toBe(true);
    expect(tab.mark()).toBe("1");
  });

  it("4. a setting and an automatic pathway unlock do not count", async () => {
    const tab = await makeTab();
    backend.configured = true;
    servePages({ "0": [serverRow(1, settingEvent(1, "fi", "2026-12-01T10:00:00.000Z"))] });
    await tab.sync.pull();
    await tab.events.appendPathwayUnlocks({
      lang: "fi", contentVersion: "v1", frontierIndex: 1, frontierP: 1,
      unlocks: [{ pathwayId: "test-path", source: "frontier", thresholdP: 0, releaseIndex: 0 }],
    });
    expect((await tab.events.loadEventLog()).all.map(event => event.type).sort()).toEqual(["pathway_unlock", "setting_changed"]);
    expect(await tab.start.accountHasStarted()).toBe(false);
    expect(tab.mark()).toBeUndefined();
  });

  it("5. a confirmed course still needs a fetch to find a remote review", async () => {
    const tab = await confirmedTab();
    expect((await tab.events.loadEventLog()).all).toHaveLength(0);
    backend.configured = true;
    servePages({ "0": [serverRow(1, reviewEvent(1))] });
    expect(await tab.start.accountHasStarted()).toBe(true);
    expect(tab.mark()).toBe("1");
  });

  it.each([true, false])("6. no mark if the fetch is refused or unavailable (configured %s)", async (configured) => {
    const tab = await confirmedTab();
    backend.configured = configured;
    servePages({});
    expect(await tab.start.accountHasStarted()).toBeNull();
    expect(tab.mark()).toBeUndefined();
  });

  it("7. a stale cached log does not hide a review another tab stored", async () => {
    const writer = await confirmedTab();
    const tab = await confirmedTab();
    expect((await tab.events.loadEventLog()).reviews).toHaveLength(0);
    writer.activate();
    await writer.events.commitSyncPage(owner, "omalang", "1", [reviewEvent(1)], []);
    await writer.events.closeEventStore();
    tab.activate();
    backend.configured = true;
    servePages({ "1": [] });
    expect(await tab.start.accountHasStarted()).toBe(true);
    expect(tab.mark()).toBe("1");
  });

  it("8. an unreadable log gives no answer and no mark", async () => {
    const tab = await confirmedTab();
    const read = vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementationOnce(() => {
      throw new Error("read failed");
    });
    expect(await tab.start.accountHasStarted()).toBeNull();
    expect(read).toHaveBeenCalled();
    expect(tab.mark()).toBeUndefined();
  });

  it.each([false, true])("9. drops a held fetch across an account switch (back to A %s)", async (back) => {
    const tab = await confirmedTab();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    backend.configured = true;
    backend.rpc.mockImplementation(async (name: string) => {
      if (name !== REPORT_SYNC_PULL_RPC) return refused();
      entered.resolve();
      await release.promise;
      return { data: [serverRow(1, reviewEvent(1))] };
    });
    const answer = tab.start.accountHasStarted();
    await entered.promise;
    tab.namespace.setActiveAccountId("account-b");
    if (back) tab.namespace.setActiveAccountId(owner);
    release.resolve();
    expect(await answer).toBeNull();
    expect(tab.mark()).toBeUndefined();
    expect(tab.mark("account-b")).toBeUndefined();
  });
});

describe("storeShownCourse", () => {
  it("10. saves a course inherited from the guest exactly once after an empty pull", async () => {
    values.set("language-app-language", "sv");
    const tab = await makeTab();
    backend.configured = true;
    servePages({ "0": [] });
    await tab.sync.pull();
    backend.configured = false;
    expect(tab.content.getStoredLanguage()).toBe("sv");
    expect(await languageEvents(tab.events)).toHaveLength(0);
    await tab.start.storeShownCourse("sv");
    const saved = await languageEvents(tab.events);
    expect(saved.map(event => event.payload)).toEqual([{ key: "language", value: "sv" }]);
    await tab.start.storeShownCourse("sv");
    expect(await languageEvents(tab.events)).toEqual(saved);
  });

  it("11. keeps the single event from a tap", async () => {
    const tab = await makeTab();
    await tab.content.setStoredLanguage("sv");
    const tapped = await languageEvents(tab.events);
    expect(tapped).toHaveLength(1);
    await tab.start.storeShownCourse("sv");
    expect(await languageEvents(tab.events)).toEqual(tapped);
  });

  it("12. a failed append rejects without an event", async () => {
    const tab = await makeTab();
    vi.spyOn(tab.events, "appendSettingChange").mockRejectedValueOnce(new Error("refused"));
    await expect(tab.start.storeShownCourse("sv")).rejects.toThrow("refused");
    expect(await languageEvents(tab.events)).toHaveLength(0);
  });

  it("13. a guest writes nothing", async () => {
    const tab = await makeTab();
    await tab.events.closeEventStore();
    tab.namespace.setActiveAccountId("anonymous");
    const before = new Map(values);
    await tab.start.storeShownCourse("sv");
    expect(values).toEqual(before);
    expect(await languageEvents(tab.events)).toHaveLength(0);
  });
});
