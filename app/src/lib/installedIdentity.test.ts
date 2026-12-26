import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { openDB } from "idb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalSnapshot, PersonalPort } from "./installedIdentity";

const uuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const first = "https://first.example.invalid";
const second = "https://second.example.invalid:8443";
const email = "learner@example.invalid";
const A = "own:" + JSON.stringify([first, "omalang", uuid]);
const B = "own:" + JSON.stringify([second, "omalang", uuid]);
const guest = "language-app-events";
const journal = "polku-guest-move-v1:omalang";
const marker = "polku-start-fresh-v1";
const values = new Map<string, string>();
const storage = {
  clear: () => values.clear(), get length() { return values.size; }, key: (i: number) => [...values.keys()][i] ?? null,
  removeItem(key: string) { values.delete(key); }, getItem: (key: string) => values.get(key) ?? null,
  setItem(key: string, value: string) { values.set(key, value); },
};

type Own = LocalSnapshot<"own">;
function personal(account: string | null, generation = "first", hint: string | null = email): Own {
  return { kind: "own", generation, phase: account ? "offline" : "guest", hint: account && hint,
    owner: account ? { kind: "own", account, device: "device", generation } : null };
}
let own: Own | null;
let mode: "own" | "hosted" | "both" | "none";
const listeners = new Set<() => void>();
const exclusive = vi.fn(async (_generation: string) => true);
const status = vi.fn(async () => own ??= personal(A));
const signOut = vi.fn(async (_generation: string) => own = personal(null, "erased"));
const port: PersonalPort = {
  snapshot: () => own, status, exclusive, signOut,
  subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
};
vi.mock("./ownConnection", () => ({ personalPort: () => mode === "own" || mode === "both" ? port : null }));

const binding = { account: uuid, device: "device", generation: "first" };
const hostedCurrent = vi.fn((owner: unknown) => owner === binding);
const hostedCall = vi.fn();
let barred = false;
vi.mock("./installedConnection", async importOriginal => ({
  ...await importOriginal<typeof import("./installedConnection")>(),
  isInstalled: () => mode === "hosted" || mode === "both",
  snapshot: () => ({ ...binding, phase: "offline", accountHint: "l…@example.invalid" }),
  bound: () => barred ? null : binding, current: hostedCurrent, call: hostedCall,
  refresh: async () => binding,
}));
const clock = vi.fn(async (): Promise<number | null> => null);
vi.mock("./serverClock", () => ({ deviceClockError: clock }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("window", { localStorage: storage, sessionStorage: storage });
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("unexpected network"); }));
  mode = "own";
  own = personal(A);
  barred = false;
  listeners.clear();
  values.clear();
});

afterEach(async () => {
  await (await import("./events")).closeEventStore();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup() {
  const life = await import("./accountLocalState");
  const events = await import("./events");
  const ns = await import("./localNamespace");
  const fresh = await import("./startFresh");
  const open = (id = A) => life.transitionAccountLocalState(id, { offerAnonymousClaim: false });
  return { life, events, ns, fresh, open };
}

async function rows(name: string) {
  const db = await openDB(name);
  try { return await db.getAll("events"); } finally { db.close(); }
}

it("includes the canonical origin once and separates the same UUID on different hosts", async () => {
  const ns = await import("./localNamespace");
  expect(ns.canonicalOwnOrigin("HTTPS://FIRST.Example.INVALID:443/")).toBe(first);
  expect(ns.canonicalOwnOrigin(second + "/")).toBe(second);
  expect(ns.ownId(first, uuid)).toBe(A);
  expect(ns.ownId(second, uuid)).toBe(B);
  expect(ns.parseOwnId(A)).toEqual([first, "omalang", uuid]);
  expect(ns.eventDatabaseName(A)).toBe(guest + ":omalang:" + encodeURIComponent(A));
  expect(ns.accountOwnedStorageKey("x", B)).toBe("x:omalang:" + encodeURIComponent(B));
  expect(ns.eventDatabaseName("anonymous")).toBe(guest);
  expect(ns.accountOwnedStorageKey("x", "anonymous")).toBe("x");
  expect(ns.eventDatabaseName(uuid)).toBe(guest + ":omalang:" + uuid);
  for (const bad of [uuid, A + " ", A.replace("omalang", "other"), A.replace(first, first + "/"),
    A.replace(uuid, uuid.toUpperCase()), A.replace(first, first.toUpperCase()), A.replace("[", "[ "),
    A.replace("]", ",1]"), "own:{}", 'own:[null,"omalang",null]']) expect(ns.parseOwnId(bad)).toBeNull();
  for (const bad of ["http://a.invalid", "https://user@a.invalid", "https://%61.invalid", "https://a..invalid",
    "https://127.0.0.1", "https://0x7f.1", "https://[::1]", "https://a-.invalid", "https://a.invalid\\x",
    first + "/.", first + "/path", first + "?", first + "#", first + ":0", first + ":65536", first + ":0443",
    first + "\n", " " + first]) expect(ns.canonicalOwnOrigin(bad), bad).toBeNull();
  expect(() => ns.ownId(first + "/", uuid)).toThrow();
  expect(values.size).toBe(0);
});

it("selects only the live package, passes the original hosted Bound and respects a bar", async () => {
  const id = await import("./installedIdentity");
  const state = id.localSnapshot()!;
  expect(Object.isFrozen(state) && Object.isFrozen(state.owner)).toBe(true);
  expect(state).toEqual(personal(A));
  expect(id.localCurrent(state.owner!)).toBe(true);
  for (const field of ["kind", "device", "generation", "account"]) {
    expect(id.localCurrent({ ...state.owner!, [field]: "changed" })).toBe(false);
  }
  const listener = vi.fn();
  const off = id.subscribeLocal(listener);
  listeners.forEach(fn => fn());
  off();
  listeners.forEach(fn => fn());
  expect(listener).toHaveBeenCalledOnce();
  expect(hostedCurrent).not.toHaveBeenCalled();
  mode = "hosted";
  expect(id.localCurrent(state.owner!)).toBe(false);
  const local = id.localSnapshot()!;
  expect(local.owner).toEqual({ kind: "hosted", ...binding });
  expect(id.localCurrent(local.owner!)).toBe(true);
  expect(hostedCurrent.mock.calls[0][0]).toBe(binding);
  barred = true;
  expect(id.localSnapshot()).toMatchObject({ owner: null, hint: null });
  expect(id.localCurrent(local.owner!)).toBe(false);
  hostedCall.mockResolvedValueOnce({ ok: true, value: { held: true } })
    .mockResolvedValueOnce({ ok: true, value: { phase: "guest" } });
  await id.requireExclusive();
  await id.denyLocal();
  expect(hostedCall.mock.calls).toEqual([[{ v: 1, action: "exclusive", generation: "first" }],
    [{ v: 1, action: "signOut", generation: "first" }]]);
  expect(exclusive).not.toHaveBeenCalled();
  expect(signOut).not.toHaveBeenCalled();
  mode = "none";
  expect(id.localInstalled()).toBe(false);
  expect(id.localSnapshot()).toBeNull();
  for (mode of ["both", "none"] as const) {
    await expect(id.requireExclusive()).rejects.toThrow();
    await expect(id.denyLocal()).rejects.toThrow();
  }
  expect(hostedCall).toHaveBeenCalledTimes(2);
  expect(status).not.toHaveBeenCalled();
});

it("checks cold status and refuses a lock lost during acquisition", async () => {
  const id = await import("./installedIdentity");
  const { withInstalledMoveLock } = await import("./installedMoveLock");
  own = null;
  const task = vi.fn(async () => {});
  exclusive.mockImplementationOnce(async () => { own = personal(A, "replaced"); return true; });
  await expect(withInstalledMoveLock(task)).rejects.toMatchObject({ code: "busy" });
  expect(status).toHaveBeenCalledOnce();
  expect(exclusive).toHaveBeenCalledWith("first");
  exclusive.mockResolvedValueOnce(false);
  await expect(withInstalledMoveLock(task)).rejects.toMatchObject({ code: "busy" });
  expect(task).not.toHaveBeenCalled();
  own = personal(null);
  expect(id.localInstalled()).toBe(true);
  expect(id.localSnapshot()?.owner).toBeNull();
  expect(hostedCall).not.toHaveBeenCalled();
});

it.each(["hosted", "own"] as const)("refuses a foreign journal before opening or writing in %s", async kind => {
  mode = kind;
  hostedCall.mockResolvedValue({ ok: true, value: { held: true } });
  const { life, ns, events, open } = await setup();
  const answer = await events.appendMarkKnown({ concept: "guest" });
  const foreign = kind === "own" ? uuid : A;
  const raw = JSON.stringify({ v: 1, begun: "claim", account: foreign });
  values.set(journal, raw);
  await expect(open(kind === "own" ? A : uuid)).rejects.toMatchObject({ code: "storage" });
  expect(ns.getActiveAccountId()).toBe("anonymous");
  expect(await life.installedMoveStatus()).toBe("storage");
  await expect(events.appendMarkKnown({ concept: "blocked" })).rejects.toThrow();
  await expect(events.withEventStoresClosed(() =>
    events.moveAnonymousEventsToAccount(foreign, undefined, () => {}))).rejects.toThrow();
  expect(values.get(journal)).toBe(raw);
  expect(await rows(guest)).toEqual([answer]);
  expect((await indexedDB.databases()).map(x => x.name)).toEqual([guest]);
});

it("defers without a verified address and unfinished work, cancellation and No never move an answer", async () => {
  const { life, ns, events, open } = await setup();
  const answer = await events.appendMarkKnown({ concept: "waiting" });
  const prompt = vi.fn(() => null);
  own = personal(A, "first", null);
  await life.transitionAccountLocalState(A, { prompt });
  expect(prompt).not.toHaveBeenCalled();
  own = personal(A);
  const db = await openDB(guest);
  await db.put("sessionCheckpoints", { key: "slot", checkpoint: { status: "active", state: {} } });
  expect(await life.installedMoveStatus()).toBe("unfinished");
  await db.delete("sessionCheckpoints", "slot");
  db.close();
  await life.offerInstalledGuest(A, { prompt });
  expect(prompt).toHaveBeenCalledOnce();
  expect(values.has(ns.anonymousClaimDismissedStorageKey(A))).toBe(false);
  await life.offerInstalledGuest(A, { prompt: () => false });
  await life.offerInstalledGuest(A, { prompt });
  expect(prompt).toHaveBeenCalledOnce();
  expect(await rows(guest)).toEqual([answer]);
  expect(values.has(journal)).toBe(false);
  own = personal(B, "second");
  await open(B);
  expect(await events.loadAllRaw()).toEqual([]);
  await life.offerInstalledGuest(B, { prompt });
  expect(prompt).toHaveBeenCalledTimes(2);
  own = personal(A, "third");
  await open();
  expect(await life.installedMoveStatus()).toBe("progress");
  await life.moveInstalledGuest(A, () => true);
  expect(await events.loadAllRaw()).toEqual([answer]);
  expect(await rows(guest)).toEqual([]);
  expect(await rows(ns.eventDatabaseName(B))).toEqual([]);
});

it.each(["origin", "email", "generation", "device", "namespace", "offered IDs"])(
  "rejects changed consent after a change of %s", async field => {
    const { life, ns, events } = await setup();
    const answer = await events.appendMarkKnown({ concept: "guest" });
    await expect(life.transitionAccountLocalState(A, { prompt: async () => {
      if (field === "origin") own = personal(B);
      if (field === "email") own = personal(A, "first", "other@example.invalid");
      if (field === "generation") own = personal(A, "second");
      if (field === "device") own = { ...own!, owner: { ...own!.owner!, device: "new" } };
      if (field === "namespace") { ns.setActiveAccountId(B); ns.setActiveAccountId("anonymous"); }
      if (field === "offered IDs") await events.appendMarkKnown({ concept: "later" });
      return true;
    } })).rejects.toMatchObject({ code: "changed" });
    expect(values.has(journal)).toBe(false);
    expect(await rows(guest)).toContainEqual(answer);
  });

it.each(["missing receipt", "lost lock generation", "conflict"])(
  "retains the source on %s and retries only to the recorded owner", async failure => {
    const { life, ns, events, open } = await setup();
    const answer = await events.appendMarkKnown({ concept: "guest" });
    await events.markSynced([answer.id]);
    await open();
    await events.loadAllRaw();
    const target = ns.eventDatabaseName(A);
    const db = await openDB(target);
    if (failure === "conflict") await db.add("events", { ...answer, concept: "different" });
    expect(await life.installedMoveStatus()).toBe("progress");
    const get = IDBObjectStore.prototype.get;
    const spy = vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function(this: IDBObjectStore, key) {
      if (this.transaction.db.name === target && this.transaction.mode === "readonly" && this.name === "events") {
        expect(JSON.parse(values.get(journal)!)).toEqual({ v: 1, begun: "claim", account: A });
        if (failure === "missing receipt") return get.call(this, "missing");
        if (failure === "lost lock generation") own = personal(A, "lost");
      }
      return get.call(this, key);
    });
    await expect(life.moveInstalledGuest(A, () => true)).rejects.toMatchObject({
      code: failure === "lost lock generation" ? "changed" : "move-failed",
    });
    spy.mockRestore();
    expect(await rows(guest)).toEqual([{ ...answer, synced: true }]);
    expect(values.has(journal)).toBe(true);
    if (failure === "conflict") {
      expect(await db.get("events", answer.id)).toMatchObject({ concept: "different" });
      db.close();
      return;
    }
    expect(await db.getAll("events")).toEqual([answer]);
    db.close();
    own = personal(B, "new", null);
    await open(B);
    expect(await events.loadAllRaw()).toEqual([]);
    expect(await rows(guest)).toEqual([]);
    expect(values.has(journal)).toBe(false);
    own = personal(A, "again", null);
    await open();
    expect(await events.loadAllRaw()).toEqual([answer]);
    expect(hostedCall).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

it("waits for the local owner's history and rejects a reset across A to B to A during the clock check", async () => {
  const { events, ns, open } = await setup();
  const { confirmProgressReset } = await import("../app/settings/progressReset");
  const history = await import("./historyArrival");
  expect(history.historyArrived()).toBe(true);
  await open();
  expect(history.historyArrived()).toBe(false);
  history.markHistoryArrived(ns.accountChanges());
  expect(history.historyArrived()).toBe(true);
  const dialog = { setBusy: vi.fn(), setError: vi.fn(), done: vi.fn() };
  const pending = confirmProgressReset("RESET", dialog, "fi");
  expect(clock).toHaveBeenCalledOnce();
  ns.setActiveAccountId(B);
  ns.setActiveAccountId(A);
  await pending;
  expect(dialog.done).not.toHaveBeenCalled();
  expect(await events.loadAllRaw()).toEqual([]);
  expect(history.historyArrived()).toBe(false);
});

it("checks A to B to A after opening the reset store and appends only one unsent language marker on retry", async () => {
  const { events, ns, open } = await setup();
  await open();
  const fi = await events.appendMarkKnown({ lang: "fi", concept: "first" });
  const sv = await events.appendMarkKnown({ lang: "sv", concept: "second" });
  await events.closeEventStore();
  const pending = events.appendProgressReset("fi");
  ns.setActiveAccountId(B);
  ns.setActiveAccountId(A);
  await expect(pending).rejects.toThrow("Reset owner changed");
  const reset = await events.appendProgressReset("fi");
  expect(reset).toMatchObject({ lang: "fi", type: "progress_reset", synced: false });
  // Rows made in the same millisecond come back in either order.
  const raw = await events.loadAllRaw();
  expect(raw).toHaveLength(3);
  expect(raw).toEqual(expect.arrayContaining([fi, sv, reset]));
});

const device = { shownMode: "device", acknowledgedDeviceOnly: 0 } as const;
it.each(["unsent", "held", "unfinished"])("blocks signed-out Start fresh for inactive %s work", async work => {
  const { life, ns, events, open, fresh } = await setup();
  await open();
  const answer = await events.appendMarkKnown({ concept: "keep" });
  if (work === "held") await events.quarantineEvents([answer.id], "held");
  if (work === "unfinished") {
    await events.markSynced([answer.id]);
    const db = await openDB(ns.eventDatabaseName(A));
    await db.put("sessionCheckpoints", { key: "slot", checkpoint: { status: "completed", state: { outbox: [1] } } });
    db.close();
  }
  own = personal(null, "signed-out");
  await open("anonymous");
  const stores = fresh.browserDeviceStores();
  expect(stores.mode()).toBe("device");
  await expect(life.startFreshOnThisDevice(stores, device)).rejects.toThrow("Connect the account with unsent progress");
  expect(values.has(marker)).toBe(false);
  expect(signOut).not.toHaveBeenCalled();
  expect(await rows(ns.eventDatabaseName(A))).toHaveLength(1);
});

it("blocks Start fresh on changed owner, missing inventory, owed move and late unsent work", async () => {
  const { life, ns, fresh, open } = await setup();
  await open();
  const stores = fresh.browserDeviceStores();
  expect(stores.mode()).toBe("account");
  const wipe = () => life.startFreshOnThisDevice(stores, { ...device, shownMode: "account" });
  const started = wipe();
  ns.setActiveAccountId(B);
  ns.setActiveAccountId(A);
  await expect(started).rejects.toThrow(life.StartFreshRefusal);
  vi.spyOn(indexedDB, "databases").mockRejectedValueOnce(Error("unknown"));
  await expect(wipe()).rejects.toThrow(life.StartFreshRefusal);
  values.set(journal, JSON.stringify({ v: 1, begun: "claim", account: B }));
  await expect(wipe()).rejects.toThrow(life.StartFreshRefusal);
  values.delete(journal);
  const checks = vi.spyOn(stores, "unbackedEvents").mockResolvedValueOnce({ pending: 0, deviceOnly: 0 })
    .mockResolvedValueOnce({ pending: 1, deviceOnly: 0 });
  await expect(wipe()).rejects.toThrow(life.StartFreshUnsyncedError);
  expect(checks).toHaveBeenCalledTimes(2);
  expect(values.has(marker)).toBe(false);
  expect(signOut).not.toHaveBeenCalled();
});

it("resumes a confirmed wipe only after durable personal denial", async () => {
  const { life, events, fresh, open } = await setup();
  await events.appendMarkKnown({ concept: "guest" });
  await open();
  const stores = fresh.browserDeviceStores();
  const del = vi.spyOn(stores, "deleteDatabase");
  const opts = { ...device, shownMode: "account" as const };
  await expect(life.startFreshOnThisDevice(stores, opts)).rejects.toThrow(life.StartFreshRefusal);
  expect(values.has(marker)).toBe(false);
  signOut.mockRejectedValueOnce(Error("denial failed")).mockResolvedValueOnce(personal(null, "not-committed"));
  await expect(life.startFreshOnThisDevice(stores, { ...opts, acknowledgedDeviceOnly: 1 })).rejects.toThrow();
  expect(signOut).toHaveBeenCalledWith("first");
  expect(values.has(marker)).toBe(true);
  await expect(life.resumeStartFreshOnThisDevice(stores)).rejects.toThrow();
  expect(del).not.toHaveBeenCalled();
  expect(await rows(guest)).toHaveLength(1);
  await life.resumeStartFreshOnThisDevice(stores);
  expect(del).toHaveBeenCalled();
  expect(await indexedDB.databases()).toEqual([]);
  expect(values.has(marker)).toBe(false);
  expect(hostedCall).not.toHaveBeenCalled();
});

it("blocks a foreign, corrupt or unreadable journal even in an already open personal store", async () => {
  const { events, ns, open } = await setup();
  await open();
  const original = await events.appendMarkKnown({ concept: "kept" });
  const put = () => events.appendMarkKnown({ concept: "blocked" });
  for (const raw of ["{", JSON.stringify({ v: 1, begun: "claim", account: uuid }),
    JSON.stringify({ v: 1, begun: "claim-only", account: A, only: [] }),
    JSON.stringify({ v: 1, begun: "reset", extra: true })]) {
    values.set(journal, raw);
    await expect(put()).rejects.toMatchObject({ code: "storage" });
    expect(values.get(journal)).toBe(raw);
  }
  const get = storage.getItem;
  vi.spyOn(storage, "getItem").mockImplementation(key => {
    if (key === journal) throw Error("unavailable");
    return get(key);
  });
  await expect(put()).rejects.toMatchObject({ code: "storage" });
  expect(await rows(ns.eventDatabaseName(A))).toEqual([original]);
});
