import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SyncedSetting } from "./syncSettings";
import type { WireEvent } from "./events";
import { REPORT_SYNC_PULL_RPC } from "./reportCompatibility";

const account = vi.hoisted(() => ({ rpc: vi.fn(), configured: false }));
/** The installed client's call takes a header of its own. */
const ownCall = (answer: unknown) => Object.assign(Promise.resolve(answer), { setHeader() { return this; } });
vi.mock("./account", () => ({
  accountsConfigured: () => account.configured,
  getSession: async () => ({ user: { id: "s4-r2" } }),
  accessTokenOf: async () => "own-token",
  getAccountClient: async () => ({ rpc: (...call: unknown[]) => ownCall(account.rpc(...call)) }),
}));

const owner = "s4-r2";
const instance = "omalang" as const;
const timestamp = "2026-12-10T12:00:00.000Z";
const id = (n: number) => String(n).padStart(26, "0");
const event = (n: number, payload: SyncedSetting, ts = timestamp): WireEvent =>
  ({ id: id(n), ts, device: "r2-device", type: "setting_changed", payload });
const row = (n: number, payload: unknown) =>
  ({ id: n, user_id: owner, instance, event_ulid: id(n), device_id: "r2-device", payload });
const pauseKey = `account-sync-budget-paused-until:${owner}:${instance}`;
const initialUploadKey = `polku-supabase-initial-upload:${owner}:${instance}`;
const budgetRefusal = { error: { code: "P4290", details: JSON.stringify({
  server_now: "2026-12-10T23:59:50Z", reset_at: "2026-12-11T00:00:00Z",
}) } };

function store() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

let storage: ReturnType<typeof store>;

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", instance);
  vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
  vi.stubGlobal("indexedDB", new IDBFactory());
  storage = store();
  vi.stubGlobal("window", { localStorage: storage });
  vi.stubGlobal("localStorage", storage);
  const namespace = await import("./localNamespace");
  namespace.setActiveAccountId(owner);
  account.configured = false;
  account.rpc.mockReset();
});

afterEach(async () => {
  await (await import("./events")).closeEventStore();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stubReconnectBrowser() {
  const setTimer = vi.fn((callback: () => void, delay: number) => setTimeout(callback, delay));
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    localStorage: storage, setTimeout: setTimer, clearTimeout,
  }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("navigator", { onLine: true });
  return setTimer;
}

it("rolls back accepted, deferred and cursor writes when the cursor store refuses the transaction", async () => {
  const { pullSupabase } = await import("./syncSupabase");
  const events = await import("./events");
  const first = event(1, { key: "language", value: "sv" });
  const second = event(2, { key: "learn_at_once", value: 15 });
  const future = { ...second, id: id(3), type: "future_event" };
  const rpc = vi.fn((_name, { p_after_id }) => Promise.resolve({ data:
    p_after_id === "0" ? [row(1, first)] : [row(2, second), row(3, future)] }));
  const options = { client: { rpc, from: vi.fn() }, userId: owner, instance, storage };
  await pullSupabase(options);

  const nativePut = IDBObjectStore.prototype.put;
  const fail = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === "syncCursor") throw new DOMException("Test quota error", "QuotaExceededError");
    return nativePut.apply(this, args);
  });
  await expect(pullSupabase(options)).rejects.toMatchObject({ name: "QuotaExceededError" });
  expect(await events.readSyncCursor(owner, instance)).toBe("1");
  expect(await events.countDeferredSyncEvents()).toBe(0);
  expect((await events.loadAllRaw()).map((entry) => entry.id)).toEqual([first.id]);
  fail.mockRestore();

  await pullSupabase(options);
  expect(await events.readSyncCursor(owner, instance)).toBe("3");
  expect(await events.countDeferredSyncEvents()).toBe(1);
  expect((await events.loadAllRaw()).map((entry) => entry.id)).toEqual([first.id, second.id]);
});

it("retains more than 2,000 deferred events and imports a readable legacy row", async () => {
  const { pullSupabase } = await import("./syncSupabase");
  const events = await import("./events");
  storage.setItem(`polku-sync-deferred-events:${owner}:${instance}`, JSON.stringify([
    { ulid: id(1), device: "r2-device", payload: event(1, { key: "language", value: "sv" }) },
  ]));
  const rpc = vi.fn((_name, { p_after_id }) => Promise.resolve({
    data: Array.from({ length: Math.min(500, 2002 - Math.max(1, Number(p_after_id))) }, (_, index) => {
      const n = Math.max(1, Number(p_after_id)) + index + 1;
      return row(n, { ...event(n, { key: "language", value: "sv" }), type: "future_event" });
    }),
  }));
  await pullSupabase({ client: { rpc, from: vi.fn() }, userId: owner, instance, storage, pullPageBudget: 6 });
  expect(await events.countDeferredSyncEvents()).toBe(2001);
  expect((await events.loadAllRaw()).map((entry) => entry.id)).toEqual([id(1)]);
});

it("keeps a failed setting edit out of the UI until the retry commits", async () => {
  const content = await import("./content");
  const events = await import("./events");
  const { subscribeAccountPreferences } = await import("./syncSettings");
  const observer = vi.fn(() => content.getStoredLearnCount());
  const unsubscribe = subscribeAccountPreferences(observer);
  const nativeAdd = IDBObjectStore.prototype.add;
  const fail = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === "events") throw new DOMException("Test quota error", "QuotaExceededError");
    return nativeAdd.apply(this, args);
  });
  await expect(content.setStoredLearnCount(15)).rejects.toMatchObject({ name: "QuotaExceededError" });
  expect(content.getStoredLearnCount()).toBe(5);
  expect(observer).not.toHaveBeenCalled();
  expect(await events.loadAllRaw()).toEqual([]);
  fail.mockRestore();
  await content.setStoredLearnCount(15);
  expect(observer).toHaveReturnedWith(15);
  expect(await events.loadUnsynced()).toHaveLength(1);
  unsubscribe();
});

it("applies server-accepted settings on a slow client and serializes its newer edit with replay", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T12:00:00.000Z"));
  const events = await import("./events");
  const content = await import("./content");
  const { pullSupabase } = await import("./syncSupabase");
  const { replaySyncedSettings, subscribeAccountPreferences } = await import("./syncSettings");
  const observed: [string, number][] = [];
  const off = subscribeAccountPreferences(() => observed.push([content.getStoredLanguage(), content.getStoredLearnCount()]));
  const rpc = vi.fn().mockResolvedValue({ data: [
    row(1, event(1, { key: "language", value: "sv" })),
    row(2, event(2, { key: "learn_at_once", value: 15 })),
  ] });
  await pullSupabase({ client: { rpc, from: vi.fn() }, userId: owner, instance, storage });
  await Promise.all([replaySyncedSettings(), content.setStoredLearnCount(10)]);
  expect(observed).toEqual([["sv", 15], ["sv", 10]]);
  expect((await events.loadUnsynced())[0]).toMatchObject({
    ts: "2026-12-10T12:00:00.001Z", payload: { key: "learn_at_once", value: 10 },
  });
  await replaySyncedSettings();
  expect(content.getStoredLearnCount()).toBe(10);
  off();
});

it("budgets multibyte events and bisects unindexed size refusals without parking valid events", async () => {
  const events = await import("./events");
  const { pushSupabase } = await import("./syncSupabase");
  const payloads = Array.from({ length: 270 }, (_, index) => ({
    id: id(index + 1), ts: timestamp, device: "r2-device",
    type: "review", mode: "typed", rating: 3, lang: "fi", concept: "ä".repeat(2200),
  } as const));
  for (const payload of payloads) await events.appendLocalEvent(payload);
  storage.setItem(`polku-supabase-initial-upload:${owner}:${instance}`, "done");
  const attempts: number[] = [];
  const rpc = vi.fn((_name, { p_events }) => {
    const bytes = Buffer.byteLength(JSON.stringify(p_events));
    attempts.push(bytes);
    return Promise.resolve(bytes > 500_000
      ? { error: { code: "22023", message: "event request body too large" } }
      : { data: p_events.length });
  });
  await pushSupabase({ client: { rpc, from: vi.fn() }, userId: owner, instance, storage });
  expect(Math.max(...attempts)).toBeLessThan(800_000);
  expect(attempts[0]).toBeGreaterThan(500_000);
  expect(attempts[1]).toBeLessThan(500_000);
  expect(await events.loadQuarantined()).toEqual([]);
  expect(await events.loadUnsynced()).toEqual([]);
});

it("keeps all events queued on a non-size 22023 instance refusal", async () => {
  const events = await import("./events");
  const { pushSupabase, SyncHttpError } = await import("./syncSupabase");
  await events.appendLocalEvent(event(1, { key: "language", value: "sv" }));
  await events.appendLocalEvent(event(2, { key: "learn_at_once", value: 15 }));
  storage.setItem(initialUploadKey, "done");
  const rpc = vi.fn().mockResolvedValue({ error: { code: "22023", message: "invalid event instance" } });

  const push = pushSupabase({ client: { rpc, from: vi.fn() }, userId: owner, instance, storage });
  await expect(push).rejects.toBeInstanceOf(SyncHttpError);
  await expect(push).rejects.toMatchObject({ message: "invalid event instance", status: 400, retryable: false });
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(await events.loadQuarantined()).toEqual([]);
  expect(await events.loadUnsynced()).toHaveLength(2);
});

it("honors a newer pause from another tab when this tab's pause elapses", async () => {
  const events = await import("./events");
  const { accountPushPause, pushSupabase } = await import("./syncSupabase");
  const { SyncBudgetPausedError } = await import("./syncFailure");
  const wallTime = Date.parse("2026-12-08T06:00:00.000Z");
  const elapsed = vi.spyOn(performance, "now").mockReturnValue(2_000);
  await events.appendLocalEvent(event(1, { key: "language", value: "sv" }));
  storage.setItem(initialUploadKey, "done");
  const rpc = vi.fn().mockResolvedValue(budgetRefusal);
  const options = { client: { rpc, from: vi.fn() }, userId: owner, instance, storage, clockMs: () => wallTime };
  await expect(pushSupabase(options)).rejects.toBeInstanceOf(SyncBudgetPausedError);
  expect(storage.getItem(pauseKey)).toBe(String(wallTime + 10_000));
  elapsed.mockReturnValue(12_000);
  const newerDeadline = wallTime + 20_000;
  storage.setItem(pauseKey, String(newerDeadline));

  expect(accountPushPause(options)).toMatchObject({ until: newerDeadline, elapsedDeadline: undefined });
  expect(storage.getItem(pauseKey)).toBe(String(newerDeadline));
});

it("publishes a pause set during pull, skips push and arms reconnect", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  const setTimer = stubReconnectBrowser();
  const events = await import("./events");
  const sync = await import("./sync");
  const { startSyncReconnect } = await import("./syncReconnect");
  account.configured = true;
  const stop = startSyncReconnect();
  const deadline = Date.now() + 10_000;
  account.rpc.mockImplementation(async (name) => {
    if (name === REPORT_SYNC_PULL_RPC) storage.setItem(pauseKey, String(deadline));
    return { data: [] };
  });
  try {
    await events.appendLocalEvent(event(1, { key: "learn_at_once", value: 15 }));
    await sync.fullSync();
    expect(sync.getSyncState()).toMatchObject({ status: "paused", pausedUntil: deadline, lastError: null });
    expect(account.rpc.mock.calls.map(([name]) => name)).toEqual([REPORT_SYNC_PULL_RPC]);
    expect(setTimer).toHaveBeenCalledWith(expect.any(Function), 10_000);
  } finally {
    stop();
  }
});

it("publishes an indexed rejection before P4290, drains pulls during the pause and resumes at server midnight", async () => {
  const events = await import("./events");
  const sync = await import("./sync");
  let elapsed = 2_000;
  vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-08T06:00:00.000Z"));
  const refused = event(10, { key: "learn_at_once", value: 15 });
  const queued = event(11, { key: "learn_at_once", value: 10 });
  await events.appendLocalEvent(refused);
  await events.appendLocalEvent(queued);
  storage.setItem(`polku-supabase-initial-upload:${owner}:${instance}`, "done");
  const nativeSet = storage.setItem;
  storage.setItem = (key, value) => {
    if (key.startsWith("account-sync-budget")) throw new DOMException("Test quota error", "QuotaExceededError");
    nativeSet(key, value);
  };
  account.configured = true;
  let pushes = 0;
  let pulls = 0;
  account.rpc.mockImplementation(async (name) => {
    if (name === REPORT_SYNC_PULL_RPC) {
      pulls++;
      return { data: [] };
    }
    pushes++;
    if (pushes === 1) return { error: { code: "22023", message: "event 0: invalid setting change" } };
    if (pushes === 2) {
      expect((await events.loadQuarantined()).map((entry) => entry.id)).toEqual([refused.id]);
      expect(sync.getSyncState().quarantineRevision).toBe(1);
      return { error: { code: "P4290", details: JSON.stringify({
        server_now: "2026-12-10T23:59:50Z", reset_at: "2026-12-11T00:00:00Z",
      }) } };
    }
    return { data: 1 };
  });

  await sync.fullSync();
  expect(sync.getSyncState()).toMatchObject({ status: "paused", pauseDeadline: 12_000 });
  await sync.pull();
  elapsed = 11_999;
  await sync.syncNow();
  expect((await events.loadQuarantined()).map((entry) => entry.id)).toEqual([refused.id]);
  expect(pulls).toBe(3);
  expect(pushes).toBe(2);
  expect(sync.getSyncState()).toMatchObject({ status: "paused", pauseDeadline: 12_000 });
  elapsed = 12_000;
  await sync.fullSync();
  expect(pushes).toBe(3);
  expect(sync.getSyncState().status).toBe("idle");
  expect(await events.loadUnsynced()).toEqual([]);
});

it("automatically pushes once at the server deadline with a skewed clock and refused storage", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-12-08T06:00:00.000Z"));
  stubReconnectBrowser();
  const events = await import("./events");
  const sync = await import("./sync");
  const { startSyncReconnect } = await import("./syncReconnect");
  account.configured = true;
  const stop = startSyncReconnect();
  const save = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === pauseKey) throw new DOMException("Test quota error", "QuotaExceededError");
    save(key, value);
  };
  const push = vi.fn().mockResolvedValueOnce(budgetRefusal).mockResolvedValue({ data: 1 });
  account.rpc.mockImplementation(async (name) => name === REPORT_SYNC_PULL_RPC ? { data: [] } : push());
  try {
    storage.setItem(initialUploadKey, "done");
    await events.appendLocalEvent(event(1, { key: "learn_at_once", value: 15 }));
    await sync.fullSync();
    expect(storage.getItem(pauseKey)).toBeNull();
    await sync.pull();
    await sync.syncNow();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(push).toHaveBeenCalledTimes(1);
    expect(sync.getSyncState().status).toBe("paused");

    const idle = new Promise<void>((resolve) => {
      const off = sync.subscribeSyncStatus(({ status }) => {
        if (status === "idle") { off(); resolve(); }
      });
    });
    await vi.advanceTimersByTimeAsync(1);
    await idle;
    expect(push).toHaveBeenCalledTimes(2);
    expect(sync.getSyncState().status).toBe("idle");
    expect(await events.loadUnsynced()).toEqual([]);
  } finally {
    stop();
  }
});
