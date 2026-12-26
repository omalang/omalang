import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, State } from "./installedConnectionTypes";
import type { WireEvent } from "./events";

// Keep the real bridge validator, queue, browser stores, settings and scheduler.
// Only the native end of the connection and the operating system path are played.
const native = vi.hoisted(() => ({
  platform: "android",
  call: vi.fn<({ request }: { request: Request }) => Promise<unknown>>(),
  website: vi.fn(() => { throw new Error("unexpected website access"); }),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => native.platform },
  registerPlugin: () => ({ call: native.call }),
}));
vi.mock("./lakeAccess", () => ({ lakeOpenNow: async () => [] }));
vi.mock("./account", () => ({
  accountsConfigured: () => false, getSession: native.website, getAccountClient: native.website,
  accessTokenOf: native.website,
}));
const uuid = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const a = { account: uuid(1), device: uuid(2), generation: uuid(3) };
const last = "2026-12-10T12:00:00.000Z";
const id = (n: number) => String(n).padStart(26, "0");
const event = (n: number, device = "guest-source") => ({
  id: id(n), ts: last, device, type: "setting_changed", payload: { key: "learn_at_once", value: 15 },
} as const);
const row = (n: number | string, payload: unknown = event(1)) => ({
  id: String(n), user_id: a.account, instance: "omalang", device_id: (payload as WireEvent).device,
  event_ulid: (payload as WireEvent).id, payload,
});
const ok = (value: unknown) => ({ ok: true, value });
const fail = (error: string) => ({ ok: false, error });
const budget = (seconds: number) => ({
  ...fail("budget"), serverNow: last, resetAt: new Date(Date.parse(last) + seconds * 1000).toISOString(),
});
const page = (through: string, rows: unknown[] = [], more = false) => ok({ ...a, last, through, rows, more });
const receipt = (inserted: unknown) => ok({ ...a, last, inserted });
type Data = Extract<Request, { action: "push" | "pull" }>;
type Path = "up" | "down" | "unknown";
let state: State;
let answer: (request: Data) => unknown;
let requests: Data[];
let statuses: string[];
let renewals: number;
let sync: typeof import("./sync");
let events: typeof import("./events");
let local: typeof import("./localNamespace");
let bridge: typeof import("./installedConnection");
let history: typeof import("./historyArrival");
let paths: typeof import("./installedNetwork");
let path: Path;
let cue: () => void;
let stop: (() => void) | undefined;
const original = `polku-supabase-initial-upload:${a.account}:omalang`;
const checkpoint = `polku-supabase-initial-upload-checkpoint:${a.account}:omalang`;
const writeKey = `account-sync-budget-paused-until:${a.account}:omalang`;
const actions = () => requests.map(r => r.action);
const pushes = () => requests.filter(r => r.action === "push");
const unsent = async () => (await events.loadUnsynced()).map(e => e.id);
const cursor = () => events.readSyncCursor(a.account, "omalang");
const save = (value: unknown) => events.appendLocalEvent(value as Parameters<typeof events.appendLocalEvent>[0]);
const success = (r: Data) => r.action === "push" ? receipt(r.events.length) : page(r.after);
async function step(ms = 0) {
  vi.advanceTimersByTime(ms);
  for (let i = 0; i < 250; i++) await new Promise<void>(resolve => setImmediate(resolve));
}
async function reconnect() {
  stop = (await import("./syncReconnect")).startSyncReconnect();
  await step();
}
function swapBack() {
  local.setActiveAccountId(uuid(4));
  local.setActiveAccountId(a.account);
}
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-12-26T06:00:00.000Z"));
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
  vi.stubEnv("NEXT_PUBLIC_POLKU_STATIC_EXPORT", "1");
  vi.stubEnv("POLKU_PREVIEW", "0");
  vi.stubGlobal("indexedDB", new IDBFactory());
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible",
    documentElement: { classList: { toggle: vi.fn() }, getAttribute: () => null }, querySelector: () => null,
  });
  const shell = Object.assign(new EventTarget(), {
    document: doc, top: null as unknown, location: new URL("https://localhost/"), localStorage: storage,
    setTimeout, clearTimeout, webkit: { messageHandlers: { omalangInstalled: { postMessage: native.call } } },
    __OMALANG_INSTALLED_V1__: true, __TAURI_INTERNALS__: { invoke: (_: string, args: { request: Request }) => native.call(args) },
  });
  shell.top = shell;
  vi.stubGlobal("window", shell);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("navigator", { onLine: false });
  vi.stubGlobal("fetch", native.website);
  native.platform = "android";
  native.website.mockClear();
  state = { ...a, last, phase: "offline", accountHint: null, store: "system", code: null, step: null,
    remainingMs: null, expires: null, notice: null };
  answer = success;
  requests = [];
  statuses = [];
  renewals = 0;
  native.call.mockReset().mockImplementation(async ({ request }) => {
    if (request.action === "status") return ok(state);
    if (request.action !== "push" && request.action !== "pull") return fail("forbidden");
    requests.push(request);
    statuses.push(sync.getSyncState().status);
    if (state.phase === "offline") {
      renewals++;
      state = { ...state, phase: "connected" };
    }
    return answer(request);
  });
  path = "unknown";
  paths = await import("./installedNetwork");
  vi.spyOn(paths, "readPath").mockImplementation(async () => path);
  vi.spyOn(paths, "watchPath").mockImplementation(listener => { cue = listener; return () => { cue = () => {}; }; });
  local = await import("./localNamespace");
  local.setActiveAccountId(a.account);
  bridge = await import("./installedConnection");
  await bridge.refresh();
  events = await import("./events");
  history = await import("./historyArrival");
  sync = await import("./sync");
  localStorage.setItem(original, "done");
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  await events.closeEventStore();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(native.website).not.toHaveBeenCalled();
});

it("rejects A→B→A during a path wait before the first send", async () => {
  await save(event(1));
  vi.mocked(paths.readPath).mockResolvedValueOnce("up").mockImplementationOnce(async () => {
    await Promise.resolve();
    swapBack();
    return "up";
  });
  await sync.push();
  expect(requests).toHaveLength(0);
  expect(await unsent()).toEqual([id(1)]);
  expect(sync.getSyncState().lastError).toBe(bridge.message("changed"));
});

it.each(["push", "pull"] as const)("fences A→B→A after the %s reply even on empty history", async action => {
  await save(event(1));
  answer = async r => { await Promise.resolve(); swapBack(); return success(r); };
  await sync[action]();
  expect(actions()).toEqual([action]);
  expect(await unsent()).toEqual([id(1)]);
  expect(await cursor()).toBeUndefined();
  expect(history.historyArrived()).toBe(false);
  expect(sync.getSyncState()).toMatchObject({ lastSyncAt: null, lastError: bridge.message("changed") });
});

it("leaves a lost push unsent, marks an exact zero receipt and delivers once to a second device", async () => {
  const remote = new Map<string, WireEvent>();
  await save(event(1));
  answer = r => {
    if (r.action === "pull") return page("1", r.after === "0" ? [row(1, remote.get(id(1)))] : []);
    const before = remote.size;
    for (const e of r.events) remote.set(e.id, e);
    if (!before) throw new TypeError("lost");
    return receipt(remote.size - before);
  };
  await sync.push();
  expect(await unsent()).toEqual([id(1)]);
  expect(actions()).toEqual(["push"]);
  expect(sync.getSyncState().lastError).toBe(bridge.message("retry"));
  await sync.push();
  expect(await unsent()).toEqual([]);
  expect(pushes()[1]).toEqual(pushes()[0]);
  expect(remote.size).toBe(1);
  await events.closeEventStore();
  vi.stubGlobal("indexedDB", new IDBFactory());
  state = { ...state, device: uuid(8), generation: uuid(9) } as State;
  await bridge.refresh();
  answer = r => r.action === "pull" ? ok({ ...bridge.bound(), last, through: "1", more: false,
    rows: r.after === "0" ? [row(1, remote.get(id(1)))] : [] }) : fail("forbidden");
  await sync.pull();
  await sync.pull();
  expect((await events.loadAllRaw()).map(e => e.id)).toEqual([id(1)]);
  expect(await unsent()).toEqual([]);
});

it.each([null, undefined, -1, 0.5, 2, "1", NaN])("refuses an inexact inserted count %s", async count => {
  await save(event(1));
  answer = () => receipt(count);
  await sync.push();
  expect(await unsent()).toEqual([id(1)]);
  expect(sync.getSyncState().lastSyncAt).toBeNull();
});

it.each([undefined, { status: 204 }, ok({ ...a, last, inserted: 1, account: uuid(5) }),
  ok({ ...a, last, inserted: 1, extra: true })])("refuses an absent or mismatched receipt %#", async value => {
  await save(event(1));
  answer = () => value;
  await sync.push();
  expect(await unsent()).toEqual([id(1)]);
});

it("does not commit an empty reply after the native generation changes", async () => {
  answer = () => {
    state = { ...state, generation: uuid(8) };
    return page("100");
  };
  await sync.fullSync();
  expect(await cursor()).toBeUndefined();
  expect(history.historyArrived()).toBe(false);
  expect(sync.getSyncState().lastSyncAt).toBeNull();
});

describe.each(["android", "ios"])("%s unknown path", platform => {
  beforeEach(async () => {
    native.platform = platform;
    if (platform === "ios") {
      Object.assign(window, { location: new URL("capacitor://localhost/") });
      await bridge.refresh();
    }
  });

  it.each(["pull", "push"] as const)("keeps the opposite deadline across the long %s retry sequence", async allowed => {
    await save(event(1));
    const blocked = allowed === "pull" ? "push" : "pull";
    answer = () => budget(3600);
    await sync[blocked]();
    const deadline = sync.getSyncState().pauseDeadline;
    expect(deadline).toBe(performance.now() + 3600000);
    if (blocked === "pull") expect(localStorage.getItem(writeKey)).toBeNull();
    await reconnect();
    requests = [];
    statuses = [];
    answer = r => requests.length <= 5 ? fail("offline") : success(r);
    await sync.fullSync();
    expect(actions()).toEqual([allowed]);
    for (const [index, delay] of [5000, 30000, 120000, 600000, 600000].entries()) {
      expect(sync.getSyncState()).toMatchObject({ status: "offline", pauseDeadline: deadline });
      sync.clearSyncNotice(); // repeated failure publication
      await step(delay - 1);
      expect(requests).toHaveLength(index + 1);
      expect(await unsent()).toEqual([id(1)]);
      await step(1);
      expect(actions()).toEqual(Array(index + 2).fill(allowed));
      expect(statuses).toEqual(Array(index + 2).fill("syncing"));
      expect(bridge.bound()).toEqual(a);
    }
    expect(sync.getSyncState()).toMatchObject({ status: "paused", pauseDeadline: deadline, lastError: null });
    expect(await unsent()).toEqual(allowed === "push" ? [] : [id(1)]);
    await step(3600000 - 1355000 - 1);
    expect(requests).toHaveLength(6);
    await step(1);
    expect(actions().slice(6)).toEqual(allowed === "push" ? ["pull"] : ["pull", "push"]);
    expect(await unsent()).toEqual([]);
    expect(sync.getSyncState().status).toBe("idle");
  });
});

it.each(["pull", "push"] as const)("keeps separate deadlines with %s expiring first", async first => {
  await save(event(1));
  answer = r => budget(r.action === first ? 10 : 30);
  await sync.fullSync();
  expect(actions()).toEqual(["pull", "push"]);
  await reconnect();
  answer = success;
  requests = [];
  await sync.syncNow();
  await step(9999);
  expect(actions()).toEqual([]);
  await step(1);
  expect(actions()).toEqual([first]);
  expect(sync.getSyncState().pauseDeadline).toBe(30000);
  await step(19999);
  expect(actions()).toEqual([first]);
  await step(1);
  expect(actions().slice(1)).toEqual(first === "pull" ? ["pull", "push"] : ["pull"]);
  expect(await unsent()).toEqual([]);
});

it.each([false, true])("renews on opening with pending push %s and remote-only history", async pending => {
  if (pending) await save(event(2));
  expect(history.historyArrived()).toBe(false);
  answer = r => r.action === "pull" ? page("1", [row(1)]) : success(r);
  await sync.fullSync();
  expect(actions()).toEqual(pending ? ["pull", "push"] : ["pull"]);
  expect(renewals).toBe(1);
  expect(bridge.snapshot().phase).toBe("connected");
  expect(history.historyArrived()).toBe(true);
  expect(sync.getSyncState()).toMatchObject({ status: "idle", backend: "account", accountEmail: null });
  expect((await events.loadAllRaw())[0].id).toBe(id(1));
  await reconnect();
  await step(2000);
  expect(renewals).toBe(1);
  expect(requests).toHaveLength(pending ? 2 : 1);
});

it.each(["early", "visible", "hidden"] as const)("opens offline then recovers %s without losing the queue", async when => {
  if (when !== "early") await save(event(2));
  path = "down";
  answer = r => r.action === "pull" ? page("1", [row(1)]) : success(r);
  for (const op of [sync.pull, sync.push, sync.syncNow, sync.fullSync]) {
    await op();
    expect(sync.getSyncState().status).toBe("offline");
  }
  await sync.quiesceSyncForAccountChange();
  expect(actions()).toEqual([]);
  if (when === "early") path = "up";
  await reconnect();
  if (when !== "early") {
    Object.assign(document, { visibilityState: when });
    path = "unknown";
    cue();
    await step();
    if (when === "hidden") {
      await step(9000);
      expect(actions()).toEqual([]);
      Object.assign(document, { visibilityState: "visible" });
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("omalang:native-resume"));
      document.dispatchEvent(new Event("visibilitychange"));
      await step();
    }
  }
  await step(1999);
  expect(actions()).toEqual([]);
  await step(1);
  expect(actions()).toEqual(when === "early" ? ["pull"] : ["pull", "push"]);
  expect(await unsent()).toEqual([]);
  expect(renewals).toBe(1);
  expect(history.historyArrived()).toBe(true);
});

it("recovers an idle drop once, and unknown→up recovers a failed opening before backoff", async () => {
  await reconnect();
  answer = () => fail("retry");
  await sync.fullSync();
  answer = success;
  path = "up";
  cue();
  await step();
  await step(2000);
  expect(actions()).toEqual(["pull", "pull"]);
  const before = native.call.mock.calls.length;
  path = "down";
  cue();
  await step();
  cue();
  await step();
  expect(native.call.mock.calls.length).toBe(before + 1);
  path = "up";
  cue();
  await step();
  await step(2000);
  expect(actions()).toEqual(["pull", "pull", "pull"]);
});

it.each(["teardown", "document", "generation"] as const)("drops a pending wake on %s", async change => {
  await reconnect();
  window.dispatchEvent(new Event("focus"));
  await step();
  if (change === "teardown") stop?.();
  if (change === "document") Object.assign(window, { document: new EventTarget() });
  if (change === "generation") {
    state = { ...state, generation: uuid(10) };
    await bridge.refresh();
  }
  await step(10000);
  expect(actions()).toEqual([]);
});

it("consumes a budget wake while down and never spins or drops the other limit", async () => {
  await save(event(1));
  answer = r => budget(r.action === "pull" ? 5 : 20);
  await sync.fullSync();
  await reconnect();
  requests = [];
  path = "down";
  cue();
  await step();
  await step(5000);
  sync.clearSyncNotice();
  await step(3000);
  expect(actions()).toEqual([]);
  answer = success;
  path = "up";
  cue();
  await step();
  await step(2000);
  expect(actions()).toEqual(["pull"]);
  expect(await unsent()).toEqual([id(1)]);
  await step(10000);
  expect(actions()).toEqual(["pull", "pull", "push"]);
});

it("a service pause between pages blocks both directions through recovery until backoff", async () => {
  await reconnect();
  await save(event(1));
  answer = () => requests.length === 1 ? page("100", [], true) : fail("paused");
  await sync.fullSync();
  expect(actions()).toEqual(["pull", "pull"]);
  expect(await cursor()).toBe("100");
  expect(history.historyArrived()).toBe(false);
  expect(sync.getSyncState()).toMatchObject({ status: "error", lastError: bridge.message("paused") });
  expect(sync.getSyncState().pausedUntil ?? null).toBeNull();
  expect(await unsent()).toEqual([id(1)]);
  path = "down";
  cue();
  await step();
  path = "up";
  cue();
  await step();
  await sync.syncNow();
  await step(4999);
  expect(actions()).toEqual(["pull", "pull"]);
  answer = success;
  await step(1);
  expect(actions()).toEqual(["pull", "pull", "pull", "push"]);
  expect(sync.getSyncState()).toMatchObject({ status: "idle", lastError: null });
  expect(await unsent()).toEqual([]);
});

it("does not undo a verified receipt on path loss and rechecks before the next batch", async () => {
  await save(event(1));
  await save(event(2, "other"));
  answer = r => { path = "down"; return success(r); };
  await sync.push();
  expect(actions()).toEqual(["push"]);
  expect(await unsent()).toEqual([id(2)]);
  expect(sync.getSyncState().status).toBe("offline");
});

it("quiet tick skips down, resumes at 20/60/300 s and yields to a waiting push", async () => {
  await sync.fullSync();
  await reconnect();
  requests = [];
  statuses = [];
  path = "down";
  await step(20000);
  expect(requests).toHaveLength(0);
  path = "unknown";
  await step(20000);
  await step(60000);
  await step(300000);
  expect(statuses).toEqual(["idle", "idle", "idle"]);
  await save(event(1));
  let finish!: (reply: unknown) => void;
  answer = r => r.action === "pull" ? new Promise(resolve => { finish = resolve; }) : success(r);
  await step(300000);
  const sent = sync.push();
  expect(actions()).toEqual(Array(4).fill("pull"));
  finish(page("1"));
  await sent;
  expect(actions().at(-1)).toBe("push");
  expect(statuses.at(-1)).toBe("syncing");
});

it.each(["guest", "pending", "locked", "disconnected", "mismatch"])("keeps %s off before reading the path", async phase => {
  if (phase === "mismatch") local.setActiveAccountId(uuid(6));
  else {
    const anonymous = { account: null, device: null, last: null };
    state = { ...state, phase, generation: uuid(7), ...(phase === "disconnected" ? {} : anonymous),
      ...(phase === "pending" ? { step: "approval", code: "12345678", expires: last, remainingMs: 100 } : {}) } as State;
    await bridge.refresh();
  }
  await sync.fullSync();
  await sync.syncNow();
  expect(sync.getSyncState().status).toBe("off");
  expect(paths.readPath).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

it("routes installed Omarchy through its bound bridge without a mobile path", async () => {
  native.platform = "linux";
  Object.assign(window, { location: new URL("polku://localhost/") });
  vi.stubGlobal("navigator", { onLine: true });
  await bridge.refresh();
  await sync.fullSync();
  expect(paths.readPath).not.toHaveBeenCalled();
  expect(actions()).toEqual(["pull"]);
});

it.each(["update", "unavailable", "forbidden"] as const)("stops automatic retries on %s and keeps all records", async error => {
  await reconnect();
  await save(event(1));
  answer = () => {
    if (error === "unavailable") state = { ...state, generation: uuid(9), phase: "disconnected", notice: error } as State;
    return fail(error);
  };
  await sync.fullSync();
  await step(900000);
  expect(actions()).toEqual(["pull"]);
  expect(await unsent()).toEqual([id(1)]);
  if (error === "update") {
    expect(sync.getSyncState().updateRequired).toBe("protocol");
    await sync.syncNow();
    expect(actions()).toEqual(["pull"]);
  }
  if (error === "unavailable") expect(bridge.snapshot().phase).toBe("disconnected");
});

it("commits through on a fully filtered page above 2^53 and follows explicit more alone", async () => {
  const high = "9007199254740993";
  answer = () => requests.length === 1 ? page(high, [], true)
    : page("9007199254741093", [row("9007199254740994")], false);
  await sync.pull();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ after: high });
  expect(await cursor()).toBe("9007199254741093");
  expect(history.historyArrived()).toBe(true);
});

it("yields after five filtered pages and requeues behind a waiting push", async () => {
  await save(event(1));
  let n = 0;
  answer = r => r.action === "pull" ? page(String(++n * 100), [], n < 6) : success(r);
  await Promise.all([sync.push(), sync.pull()]);
  expect(actions()).toEqual(["pull", "pull", "pull", "pull", "pull", "push", "pull"]);
  expect(await cursor()).toBe("600");
});

it("yields at ten seconds even with another page available", async () => {
  const { pullSupabase } = await import("./syncSupabase");
  let time = 0;
  answer = () => { time += 10000; return page("100", [], true); };
  const result = await pullSupabase({ kind: "installed", binding: a, userId: a.account,
    instance: "omalang", clockMs: () => time });
  expect(result).toEqual({ caughtUp: false, pages: 1 });
  expect(await cursor()).toBe("100");
});

it.each([
  page("0", [], true), page("0", [row(1)]), page("2", [row(2), row(1)]), page("2", [row(1), row(1)]),
  page("1", [row(2)]), page("01"), page("9223372036854775808"),
  page("101", Array.from({ length: 101 }, (_, n) => row(n + 1, event(n + 1)))),
  ...[{ user_id: uuid(6) }, { instance: "other" }, { device_id: "bad!" }, { device_id: "wrong" },
    { event_ulid: id(2) }, { extra: true }].map(patch => page("1", [{ ...row(1), ...patch }])),
  ...[{ type: "curation_decision" }, { type: "pedagogy_judgment" }, { clock_offset_days: 1 }]
    .map(patch => page("2", [row(1), row(2, { ...event(2), ...patch })])),
])("rejects corrupt scope, owner data or cursor without a partial commit %#", async reply => {
  answer = () => reply;
  await sync.pull();
  expect(await cursor()).toBeUndefined();
  expect(await events.loadAllRaw()).toEqual([]);
  expect(history.historyArrived()).toBe(false);
});

it("defers unknown learning data, revalidates after update and clamps legacy timing", async () => {
  const validators = await import("./syncValidation");
  const future = { ...event(2), type: "future" };
  const legacy = {
    id: id(3), device: "guest-source", ts: last, type: "grammar_attempt", lang: "fi",
    session_id: "sess-1", presentation_id: "pres-1", exercise_instance_id: "gex_0123456789abcdef",
    sentence_id: "sent_p.", sentence_revision_id: "srev_sync-1", concept_ids: ["fi-present-tense"],
    facet_ids: ["affirmative"], answer_mode: "typed", outcome: "correct", first_attempt: true,
    assisted: false, explanation_opened: false, retry_count: 0, response_ms: 700000, attempted_at: last,
  };
  answer = () => page("3", [row(1), row(2, future), row(3, legacy)]);
  await sync.pull();
  expect(await events.countDeferredSyncEvents()).toBe(1);
  expect(await cursor()).toBe("3");
  expect((await events.loadAllRaw())[1]).toMatchObject({ response_ms: 600000 });
  const validate = validators.validateSyncPayload;
  vi.spyOn(validators, "validateSyncPayload").mockImplementation((text, now) =>
    validate(text.replace('"type":"future"', '"type":"setting_changed"'), now));
  answer = success;
  await sync.pull();
  expect(await events.countDeferredSyncEvents()).toBe(0);
  expect((await events.loadAllRaw()).map(e => e.id)).toEqual([id(1), id(2), id(3)]);
});

it.each(["unsupported", "invalid-event"])("holds only an indexed %s until Sync now without advancing the raw checkpoint", async error => {
  localStorage.removeItem(original);
  for (const n of [1, 2, 3]) await save(event(n));
  answer = r => requests.length === 1 ? { ...fail(error), index: 1 } : success(r);
  await sync.push();
  expect(pushes().map(r => r.events.map(e => e.id))).toEqual([[id(1), id(2), id(3)], [id(1), id(3)]]);
  expect(sync.getSyncState().notice).toBe(bridge.message(error as "unsupported" | "invalid-event"));
  expect(await unsent()).toEqual([id(2)]);
  expect(await events.loadQuarantined()).toEqual([]);
  expect(localStorage.getItem(original)).toBeNull();
  expect(localStorage.getItem(checkpoint)).toBeNull();
  await sync.push();
  expect(pushes().slice(2).flatMap(r => r.events.map(e => e.id))).not.toContain(id(2));
  await sync.syncNow();
  expect(await unsent()).toEqual([]);
  expect(localStorage.getItem(original)).toBe("done");
});

it("bisects size refusals down to a held singleton and never loops", async () => {
  for (const n of [1, 2, 3]) await save(event(n));
  answer = r => r.action === "push" && r.events.some(e => e.id === id(2)) ? fail("too-large") : success(r);
  await sync.push();
  expect(pushes().map(r => r.events.length)).toEqual([3, 1, 2, 1, 1]);
  expect(await unsent()).toEqual([id(2)]);
  expect(await events.loadQuarantined()).toEqual([]);
});

it("limits compact UTF-8 bytes and count, preserves transferred IDs and separates devices", async () => {
  for (let n = 1; n <= 101; n++) await save(event(n));
  for (let n = 102; n <= 201; n++) await save({
    id: id(n), ts: last, device: "device-b", type: "review", mode: "typed", rating: 3, lang: "fi", concept: "ä".repeat(3960),
  });
  await sync.push();
  expect(pushes().slice(0, 2).map(r => r.events.length)).toEqual([100, 1]);
  expect(pushes()).toHaveLength(4);
  for (const r of pushes()) {
    expect(new TextEncoder().encode(JSON.stringify(r.events)).length).toBeLessThanOrEqual(786432);
    expect(r.events.every(e => e.device === r.source)).toBe(true);
  }
  expect(pushes().flatMap(r => r.events.map(e => e.id))).toEqual(Array.from({ length: 201 }, (_, n) => id(n + 1)));
  expect(await unsent()).toEqual([]);
});

it("holds admin, future and malformed records but sends Guided, sanitized reports and later raw batches", async () => {
  localStorage.removeItem(original);
  const base = { ts: last, device: "guest-source" };
  await save({ ...event(1), type: "pedagogy_judgment" });
  await save({ ...event(2), type: "curation_decision" });
  await save({ ...base, id: id(3), type: "mark_known", concept: "x", clock_offset_days: 1 });
  await save({ ...event(4), type: "future" });
  await save({ ...event(5), payload: { key: "appearance", value: "dark" } });
  await save(event(6, "bad!"));
  await save({ ...base, id: id(7), type: "mark_known", concept: "a".repeat(8192) });
  await save({ ...base, id: id(8), type: "grammar_point_met", point_id: "point", met_at: last, lang: "fi" });
  await save({ ...base, id: id(9), type: "report_error", concept: "reader:private", screen: "reader",
    kind: "other", card: { target: "term", syns: [] }, occurrence_id: "private" });
  await save({ ...base, id: id(10), type: "report_retract", concept: "reader:private" });
  for (let n = 11; n <= 501; n++) await save(event(n));
  await sync.push();
  expect(await unsent()).toEqual(Array.from({ length: 7 }, (_, i) => id(i + 1)));
  expect(pushes().at(-1)?.events.at(-1)?.id).toBe(id(501));
  expect(JSON.stringify(pushes())).not.toContain("private");
  expect(pushes()[0].events[2]).toMatchObject({ concept: "reader:r:" + id(9) });
  expect(localStorage.getItem(checkpoint)).toBeNull();
  expect(localStorage.getItem(original)).toBeNull();
});

it("resumes a raw checkpoint and rescans earlier unsent IDs inserted during transfer", async () => {
  localStorage.removeItem(original);
  localStorage.setItem(checkpoint, JSON.stringify({ afterId: id(3), completed: 1 }));
  await save({ ...event(4), synced: true });
  answer = async r => {
    if (requests.length === 1) await save(event(2));
    return success(r);
  };
  await sync.push();
  expect(pushes().map(r => r.events.map(e => e.id))).toEqual([[id(4)], [id(2)]]);
  expect(await unsent()).toEqual([]);
  expect(localStorage.getItem(original)).toBe("done");
});

it("replays account choices by timestamp and ID after a shared language reset during transfer", async () => {
  const choices = await import("./learningChoices");
  const content = await import("./content");
  const exercise = await import("./exerciseTypes");
  const preferences = await import("./studyPreferences");
  const settings = await import("./settings");
  const scheduler = await import("./schedulerCache");
  const after = "2026-12-11T12:00:00.000Z";
  const reset = { id: id(3), ts: last, type: "progress_reset", lang: "fi", device: "guest-source" };
  const change = (n: number, key: string, value: unknown, ts = after) => ({ ...event(n), ts, payload: { key, value } });
  const remote = [
    change(1, "learning_mode:fi", "self_directed", "2026-12-09T12:00:00.000Z"),
    change(2, "learn_at_once", 5), reset, change(4, "language", "sv"),
    change(5, "learn_at_once", 15), change(6, "forgiving_case", false), change(7, "exercise_types", "mc,typed"),
    change(8, "sentence_practice", "multiple_choice"), change(9, "learning_mode:fi", "guided"),
    change(10, "learn_at_once", 10, last),
  ];
  localStorage.setItem("polku-appearance", "local");
  answer = r => r.action !== "pull" ? success(r) : r.after === "0" ? page("2", remote.slice(0, 2).map((e, i) => row(i + 1, e)), true)
    : page("10", remote.slice(2).map((e, i) => row(i + 3, e)));
  await sync.fullSync();
  await step();
  expect(sync.getSyncState().status).toBe("idle");
  expect(await scheduler.progressEpoch("fi")).toBe(last);
  expect(await scheduler.progressEpoch("sv")).not.toBe(last);
  expect(content.getStoredLanguage()).toBe("sv");
  expect(content.getStoredLearnCount()).toBe(15);
  expect(settings.getStoredForgivingCase()).toBe(false);
  expect(exercise.serializeExerciseTypes(exercise.getStoredExerciseTypes())).toBe("mc,typed");
  expect(preferences.getStoredClozeAnswerMode()).toBe("multiple_choice");
  expect(choices.getStoredLearningMode("fi")?.mode).toBe("guided");
  expect(localStorage.getItem("polku-appearance")).toBe("local");
});

it("rejects a changed website owner after an empty retry reply", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const { pullSupabase } = await import("./syncSupabase");
  let owner = a.account;
  const rpc = vi.fn().mockResolvedValueOnce({ error: { message: "lost" }, status: 503 })
    .mockImplementationOnce(async () => { owner = uuid(9); return { data: [] }; });
  const work = pullSupabase({ client: { rpc, from: vi.fn() }, instance: "omalang", userId: a.account,
    sameSession: async () => owner === a.account });
  const rejected = work.catch((error: unknown) => error);
  await step();
  await step(250);
  expect(await rejected).toMatchObject({ message: expect.stringContaining("signed-in account") });
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(await cursor()).toBeUndefined();
});

it("discards a budget reply after A→B→A without recording a deadline", async () => {
  await save(event(1));
  answer = () => { swapBack(); return budget(60); };
  await sync.push();
  expect(localStorage.getItem(writeKey)).toBeNull();
  expect(await unsent()).toEqual([id(1)]);
  expect(sync.getSyncState().lastError).toBe(bridge.message("changed"));
});

it("an outgoing receipt can never mark a matching ID in the incoming store", async () => {
  await save(event(1));
  answer = async r => {
    await events.closeEventStore();
    local.setActiveAccountId(uuid(4));
    await save(event(1, "other-owner"));
    return success(r);
  };
  await sync.push();
  expect(await unsent()).toEqual([id(1)]);
  expect((await events.loadAllRaw())[0].device).toBe("other-owner");
  await events.closeEventStore();
  local.setActiveAccountId(a.account);
  expect(await unsent()).toEqual([id(1)]);
});

it("keeps a page already committed to A, but never replays it after a generation change", async () => {
  const commit = events.commitSyncPage;
  vi.spyOn(events, "commitSyncPage").mockImplementation(async (...args) => {
    const count = await commit(...args);
    state = { ...state, generation: uuid(8) };
    await bridge.refresh();
    return count;
  });
  const replay = vi.spyOn(await import("./syncSettings"), "replaySyncedSettings");
  const adopt = vi.spyOn(await import("./accountLanguage"), "adoptHistoryLanguageIfAbsent");
  answer = () => page("1", [row(1)]);
  await sync.pull();
  expect(await cursor()).toBe("1");
  expect(history.historyArrived()).toBe(false);
  expect(replay).not.toHaveBeenCalled();
  expect(adopt).not.toHaveBeenCalled();
  expect(sync.getSyncState().lastSyncAt).toBeNull();
});

it("rechecks the path after waiting for setting writes and between pages", async () => {
  await save(event(1));
  const settings = await import("./syncSettings");
  vi.spyOn(settings, "finishSettingWrites").mockImplementationOnce(async () => { path = "down"; });
  await sync.push();
  expect(actions()).toEqual([]);
  path = "up";
  answer = () => { path = "down"; return page("100", [], true); };
  await sync.fullSync();
  expect(actions()).toEqual(["pull"]);
  expect(await cursor()).toBe("100");
  expect(await unsent()).toEqual([id(1)]);
  expect(history.historyArrived()).toBe(false);
});

it("holds an oversized retract, a review with extra typed text and a disabled group before transport", async () => {
  vi.spyOn(await import("./nextBuild"), "lakeEventsSyncEnabled").mockReturnValue(false);
  const base = { ts: last, device: "guest-source" };
  await save({ ...base, id: id(1), type: "report_retract", concept: "x".repeat(9000) });
  await save({ ...base, id: id(2), type: "review", mode: "typed", rating: 3, concept: "x", payload: { typed: "never" } });
  await save({ ...base, id: id(3), type: "checkpoint_seen", lang: "fi", lake_key: "fi:1" });
  await save(event(4));
  localStorage.removeItem(original);
  await sync.push();
  expect(pushes().map(r => r.events)).toEqual([[event(4)]]);
  expect((await events.loadAllRaw()).filter(e => !e.synced).map(e => e.id)).toEqual([id(1), id(2), id(3)]);
});

it("drops a quiet tick if the route changes while reading the path", async () => {
  await sync.fullSync();
  await reconnect();
  vi.mocked(paths.readPath).mockImplementationOnce(async () => {
    window.location.pathname = "/session/lesson";
    return "up";
  });
  await step(20000);
  expect(actions()).toEqual(["pull"]);
});

it("keeps a due service retry pending while down and sends on recovery", async () => {
  await reconnect();
  answer = () => fail("paused");
  await sync.fullSync();
  path = "down";
  cue();
  await step();
  await step(5000);
  expect(actions()).toEqual(["pull"]);
  answer = success;
  path = "unknown";
  cue();
  await step();
  await step(2000);
  expect(actions()).toEqual(["pull", "pull"]);
  expect(sync.getSyncState().status).toBe("idle");
});

it("does not select the installed bridge in preview or without the installed plugin", async () => {
  vi.stubEnv("POLKU_PREVIEW", "1");
  expect(sync.syncBackendAvailable()).toBe(false);
  await sync.fullSync();
  vi.stubEnv("POLKU_PREVIEW", "0");
  const { Capacitor } = await import("@capacitor/core");
  vi.spyOn(Capacitor, "isPluginAvailable").mockReturnValue(false);
  expect(sync.syncBackendAvailable()).toBe(false);
  await sync.fullSync();
  expect(actions()).toEqual([]);
});

it("rechecks quiet eligibility at the last path read before native dispatch", async () => {
  await sync.fullSync();
  await reconnect();
  vi.mocked(paths.readPath).mockResolvedValueOnce("up").mockResolvedValueOnce("up").mockImplementationOnce(async () => {
    Object.assign(document, { visibilityState: "hidden" });
    return "up";
  });
  await step(20000);
  expect(actions()).toEqual(["pull"]);
  expect(sync.getSyncState().status).toBe("idle");
});

it("a terminal refusal during quiet work stops the open timer", async () => {
  await sync.fullSync();
  await reconnect();
  answer = () => fail("forbidden");
  await step(20000);
  await step(60000);
  await step(300000);
  expect(actions()).toEqual(["pull", "pull"]);
  expect(sync.getSyncState().lastError).toBe(bridge.message("forbidden"));
});

describe("installed first upload", () => {
  beforeEach(() => localStorage.removeItem(original));

  it("finishes past owner, admin and quarantined rows without a notice or receipt for them", async () => {
    await save({ ...event(1), type: "pedagogy_judgment" });
    await save({ ...event(2), type: "curation_decision" });
    await save({ ...event(3), clock_offset_days: 1 });
    await save(event(4));
    await events.quarantineEvents([id(4)], "old");
    await sync.push();
    expect(actions()).toEqual([]);
    expect(localStorage.getItem(original)).toBe("done");
    expect(JSON.parse(localStorage.getItem(checkpoint)!)).toEqual({ afterId: id(4), completed: 4 });
    expect(sync.getSyncState().notice).toBeNull();
    expect((await events.loadAllRaw()).filter(e => !e.synced)).toHaveLength(4);
    expect(await events.loadQuarantined()).toHaveLength(1);
  });

  it("sends a new answer first and only once behind a hold and 6500 confirmed records", async () => {
    await save({ ...event(1), type: "future" });
    await events.insertManyIfMissing(Array.from({ length: 6500 }, (_, i) => event(i + 2)));
    await save(event(6502));
    await sync.push();
    expect(pushes()[0].events).toEqual([event(6502)]);
    expect(pushes().flatMap(r => r.events)).toHaveLength(6501);
    expect(await unsent()).toEqual([id(1)]);
    const notice = sync.getSyncState().notice;
    expect(notice).toBeTruthy();
    requests = [];
    await save(event(6503));
    await sync.push();
    expect(pushes().map(r => r.events)).toEqual([[event(6503)]]);
    expect(await unsent()).toEqual([id(1)]);
    expect(sync.getSyncState().notice).toBe(notice);
    expect(localStorage.getItem(original)).toBeNull();
    expect(localStorage.getItem(checkpoint)).toBeNull();
  }, 30000);

  it("remembers receipts up to a lost reply and gives new answers priority on retry", async () => {
    await save({ ...event(1), type: "future" });
    await events.insertManyIfMissing([event(2), event(3, "other")]);
    answer = r => requests.length === 2 ? fail("retry") : success(r);
    await sync.push();
    expect(pushes().map(r => r.events)).toEqual([[event(2)], [event(3, "other")]]);
    await save(event(4));
    await sync.push();
    expect(pushes().slice(2).map(r => r.events)).toEqual([[event(4)], [event(3, "other")]]);
    expect(await unsent()).toEqual([id(1)]);
    expect(localStorage.getItem(checkpoint)).toBeNull();
  });

  it("keeps a disabled group and its notice without replaying the archive", async () => {
    vi.spyOn(await import("./nextBuild"), "lakeEventsSyncEnabled").mockReturnValue(false);
    await save({ ...event(1), type: "checkpoint_seen", lang: "fi", lake_key: "fi:1" });
    await save(event(2));
    await sync.push();
    await sync.push();
    expect(pushes().map(r => r.events)).toEqual([[event(2)]]);
    expect(sync.getSyncState().notice).toBe(bridge.message("unsupported"));
    expect(localStorage.getItem(original)).toBeNull();
    expect(localStorage.getItem(checkpoint)).toBeNull();
    expect((await events.loadAllRaw())[0].synced).toBeFalsy();
  });

  it.each(["restart", "Sync now", "A→B→A", "generation", "document"])(
    "forgets holds and receipts on %s", async reset => {
      await save(event(1));
      await save(event(2));
      answer = r => requests.length === 1 ? { ...fail("unsupported"), index: 0 } : success(r);
      await sync.push();
      await sync.push();
      expect(pushes().map(r => r.events)).toEqual([[event(1), event(2)], [event(2)]]);
      expect(await unsent()).toEqual([id(1)]);
      if (reset === "A→B→A") swapBack();
      if (reset === "generation") state = { ...state, generation: uuid(8) };
      if (reset === "document") {
        const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
        Object.assign(window, { document: doc });
        vi.stubGlobal("document", doc);
      }
      if (reset === "restart") {
        await events.closeEventStore();
        vi.resetModules();
        local = await import("./localNamespace");
        local.setActiveAccountId(a.account);
        bridge = await import("./installedConnection");
        events = await import("./events");
        sync = await import("./sync");
      }
      await bridge.refresh();
      answer = currentSuccess;
      if (reset === "Sync now") await sync.syncNow();
      else await sync.push();
      expect(pushes().slice(2).map(r => r.events)).toEqual([[event(1)], [event(2)]]);
      expect(localStorage.getItem(original)).toBe("done");
      expect(await unsent()).toEqual([]);
    });
});

function currentSuccess(r: Data) {
  return r.action === "pull" ? ok({ ...bridge.bound(), last, through: r.after, more: false, rows: [] })
    : ok({ ...bridge.bound(), last, inserted: r.events.length });
}

describe("installed refusal scope", () => {
  it.each(["unavailable", "proof-failed"] as const)(
    "reopens after %s and syncs on return, path recovery and pause expiry", async error => {
      await reconnect();
      await save(event(1));
      answer = () => {
        state = { ...state, generation: uuid(8), phase: "disconnected", notice: error } as State;
        return fail(error);
      };
      await sync.fullSync();
      expect(bridge.snapshot().phase).toBe("disconnected");
      expect(sync.getSyncState()).toMatchObject({ status: "off", installedRetryable: undefined });
      expect(await unsent()).toEqual([id(1)]);
      await sync.push();
      expect(sync.getSyncState().installedRetryable).toBeUndefined();
      requests = [];
      answer = currentSuccess;
      state = { ...state, generation: uuid(9), phase: "connected", notice: null } as State;
      await bridge.refresh();
      await step(2000);
      expect(actions()).toEqual(["pull", "push"]);
      expect(await unsent()).toEqual([]);
      window.dispatchEvent(new Event("omalang:native-resume"));
      await step();
      await step(2000);
      expect(actions()).toEqual(["pull", "push", "pull"]);
      path = "down";
      cue();
      await step();
      path = "up";
      answer = () => budget(10);
      cue();
      await step();
      await step(2000);
      expect(actions()).toEqual(["pull", "push", "pull", "pull"]);
      expect(sync.getSyncState().status).toBe("paused");
      answer = currentSuccess;
      await step(9999);
      expect(actions()).toHaveLength(4);
      await step(1);
      expect(actions()).toEqual(["pull", "push", "pull", "pull", "pull"]);
      expect(sync.getSyncState()).toMatchObject({ status: "idle", lastError: null });
    });

  it("keeps the same binding refused across empty pushes and automatic wakes until a new grant", async () => {
    await reconnect();
    answer = () => fail("forbidden");
    await sync.pull();
    await sync.push();
    expect(sync.getSyncState()).toMatchObject({
      status: "error", installedRetryable: false, lastError: bridge.message("forbidden"),
    });
    answer = currentSuccess;
    window.dispatchEvent(new Event("focus"));
    await step();
    path = "down";
    cue();
    await step();
    path = "up";
    cue();
    await step();
    await step(900000);
    expect(actions()).toEqual(["pull"]);
    state = { ...state, generation: uuid(9) };
    await bridge.refresh();
    await step(2000);
    expect(actions()).toEqual(["pull", "pull"]);
    expect(sync.getSyncState()).toMatchObject({ status: "idle", installedRetryable: undefined, lastError: null });
  });

  it("opens a grant received before the reconnect listener loaded", async () => {
    answer = () => fail("forbidden");
    await sync.pull();
    state = { ...state, generation: uuid(9) };
    await bridge.refresh();
    answer = currentSuccess;
    await reconnect();
    await step(2000);
    expect(actions()).toEqual(["pull", "pull"]);
    expect(sync.getSyncState()).toMatchObject({ status: "idle", lastError: null });
  });

  it("keeps the queued opening but drops the old manual retry across a late refusal", async () => {
    await reconnect();
    await save(event(1));
    await events.quarantineEvents([id(1)], "old");
    let finish!: (reply: unknown) => void;
    answer = () => new Promise(resolve => { finish = resolve; });
    const old = sync.syncNow();
    await step();
    state = { ...state, generation: uuid(8), phase: "disconnected", notice: "proof-failed" } as State;
    await bridge.refresh();
    state = { ...state, generation: uuid(9), phase: "connected", notice: null } as State;
    await bridge.refresh();
    await step(2000);
    expect(actions()).toEqual(["pull"]);
    answer = currentSuccess;
    finish(fail("proof-failed"));
    await old;
    expect(actions()).toEqual(["pull", "pull"]);
    expect(requests[1].generation).toBe(uuid(9));
    expect(await events.loadQuarantined()).toHaveLength(1);
    expect(sync.getSyncState()).toMatchObject({ status: "idle", lastError: null });
  });

  it("leaves a new binding untouched by a late failure of its predecessor", async () => {
    await reconnect();
    let finish!: (reply: unknown) => void;
    answer = () => new Promise(resolve => { finish = resolve; });
    const old = sync.pull();
    await step();
    state = { ...state, generation: uuid(9) };
    await bridge.refresh();
    const before = sync.getSyncState();
    finish(fail("forbidden"));
    await old;
    expect(sync.getSyncState()).toBe(before);
    expect(before.installedRetryable).toBeUndefined();
    answer = currentSuccess;
    window.dispatchEvent(new Event("focus"));
    await step();
    await step(2000);
    expect(actions()).toEqual(["pull", "pull"]);
  });
});
