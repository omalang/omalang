import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { Bound, ErrorCode, PullResult, PushResult, Reply, Request, State } from "./installedConnectionTypes";
import type { WireEvent } from "./events";

const cap = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => true),
  getPlatform: vi.fn(() => "android"),
  isPluginAvailable: vi.fn((_name: string) => true),
  call: vi.fn<(args: { request: Request }) => Promise<unknown>>(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: cap,
  registerPlugin: vi.fn((_name: string) => ({ call: cap.call })),
}));
import { registerPlugin } from "@capacitor/core";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const last = "2026-12-26T08:01:00.000Z";
const later = "2026-12-26T08:05:00.000Z";
const a: Bound = { account: id(1), device: id(2), generation: id(3) };
const b: Bound = { account: id(4), device: id(5), generation: id(6) };
const guest = {
  phase: "guest", generation: id(7), store: "system", account: null, device: null, last: null,
  step: null, code: null, remainingMs: null, expires: null, notice: null, accountHint: null,
} as const;
const approval = {
  ...guest, phase: "pending", generation: id(8), step: "approval",
  expires: later, remainingMs: 1800000, code: "01ABCXYZ",
} as const;
const collection = { ...approval, step: "collection", code: null, remainingMs: 600000 } as const;
const owner = { ...guest, phase: "connected", ...a, last, accountHint: "a…z@example.test" } as const;
const other = { ...owner, ...b, accountHint: "b…@example.test" } as const;
const status = { v: 1, action: "status" } as const;
const poll = { v: 1, action: "poll", generation: approval.generation, claim: false } as const;
const claim = { ...poll, claim: true } as const;
const start = { v: 1, action: "start", generation: guest.generation } as const;
const event = { type: "future", device: "orig_1", id: "A".repeat(26), ts: last };
const row = {
  id: "9007199254740993", user_id: a.account, instance: "omalang", device_id: event.device,
  event_ulid: event.id, payload: event,
};
const push = {
  v: 1, action: "push", ...a, source: event.device, events: [event as unknown as WireEvent],
} satisfies Request;
const pull = { v: 1, action: "pull", ...a, after: "9007199254740992" } as const;
const pushed = { ...a, inserted: 1, last: later };
const pulled = { ...a, through: "9223372036854775807", rows: [row], more: false, last };
const ok = (value: unknown) => ({ ok: true, value });
const retry = { ok: false, error: "retry" };
const changed = { ok: false, error: "changed" };
const forbidden = { ok: false, error: "forbidden" };
const bad = { ok: false, error: "bad-request" };
const extra = { access: "invented" };

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>(done => { resolve = done; });
  return { promise, resolve };
}

const native = vi.fn<(request: Request) => Promise<unknown>>();
const invoke = vi.fn((command: string, args: { request: Request }) => native(args.request));
const forbiddenIO = vi.fn(() => { throw Error("Unexpected I/O"); });
const documentStub = () => Object.assign(new EventTarget(), { visibilityState: "visible" });
function fakeWindow(href: string) {
  const page = {
    location: new URL(href), top: null as unknown, document: documentStub(),
    __OMALANG_INSTALLED_V1__: true, __TAURI_INTERNALS__: { invoke },
    get localStorage() { return forbiddenIO(); },
    get sessionStorage() { return forbiddenIO(); },
  };
  page.top = page;
  return page;
}

let api: typeof import("./installedConnection");
let win: ReturnType<typeof fakeWindow>;
const actions = () => native.mock.calls.map(([r]) => r.action);

describe.each(["android", "linux"])("%s installed connection", platform => {
  const android = platform === "android";
  const origin = android ? "https://localhost" : "polku://localhost";

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    native.mockReset().mockResolvedValue(ok(owner));
    cap.call.mockReset().mockImplementation(({ request }) => native(request));
    cap.isNativePlatform.mockReturnValue(true);
    cap.isPluginAvailable.mockReturnValue(true);
    cap.getPlatform.mockReturnValue("android");
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_POLKU_STATIC_EXPORT", "1");
    vi.stubEnv("POLKU_PREVIEW", "0");
    win = fakeWindow(origin + "/settings?product=lab&account=ignored");
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", win.document);
    vi.stubGlobal("fetch", forbiddenIO);
    vi.stubGlobal("navigator", { get locks() { return forbiddenIO(); } });
    vi.stubGlobal("localStorage", { getItem: forbiddenIO, setItem: forbiddenIO, removeItem: forbiddenIO });
    vi.stubGlobal("sessionStorage", globalThis.localStorage);
    for (const method of ["log", "warn", "error", "info", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation(forbiddenIO);
    }
    api = await import("./installedConnection");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    expect(forbiddenIO).not.toHaveBeenCalled();
    expect(android ? invoke : cap.call).not.toHaveBeenCalled();
    expect(vi.mocked(registerPlugin).mock.calls.length).toBeLessThanOrEqual(android ? 1 : 0);
  });

  it("uses only the selected bridge, with one request argument and one registration", async () => {
    expect(api.isInstalled()).toBe(true);
    expect(api.installedPlatform()).toBe(platform);
    await api.refresh();
    await api.refresh();
    expect(native.mock.calls).toEqual([[status], [status]]);
    if (android) {
      expect(cap.isPluginAvailable).toHaveBeenCalledWith("InstalledConnection");
      expect(registerPlugin).toHaveBeenCalledExactlyOnceWith("InstalledConnection");
      expect(cap.call.mock.calls).toEqual([[{ request: status }], [{ request: status }]]);
    } else {
      expect(invoke.mock.calls).toEqual(Array(2).fill(["installed_call", { request: status }]));
    }
  });

  it("is inert on the server, in a frame, or at lookalike origins", async () => {
    const inactive = async () => {
      expect(api.isInstalled()).toBe(false);
      expect(api.installedPlatform()).toBeNull();
      expect(await api.refresh()).toBe(api.snapshot());
      expect(api.snapshot()).toEqual({ ...guest, generation: "00000000-0000-0000-0000-000000000000", store: "memory" });
      expect(await api.call(status)).toEqual(forbidden);
    };
    vi.stubGlobal("window", undefined);
    await inactive();
    vi.stubGlobal("window", win);
    win.top = {};
    await inactive();
    win.top = win;
    for (const href of [origin + ".test", origin + ":8443", origin + ".", "http://localhost",
      "file:///localhost", origin.replace("localhost", "other@localhost"), origin.replace("localhost", "127.0.0.1")]) {
      win.location = new URL(href);
      await inactive();
    }
    win.location = new URL(origin + (android ? ":443/" : "/"));
    expect(api.isInstalled()).toBe(true);
    expect(native).not.toHaveBeenCalled();
  });

  it("rejects absent builds, product conflicts, hosted accounts, preview and sample", async () => {
    for (const [name, value] of [
      ["NEXT_PUBLIC_POLKU_PRODUCT", undefined], ["NEXT_PUBLIC_POLKU_PRODUCT", "ykipolku"],
      ["NEXT_PUBLIC_POLKU_STATIC_EXPORT", undefined], ["NEXT_PUBLIC_POLKU_STATIC_EXPORT", "0"],
      ["POLKU_PREVIEW", "1"], ["NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", "1"],
      ["NEXT_PUBLIC_OMALANG_SAMPLE", "1"], ["NEXT_PUBLIC_SUPABASE_URL", "https://example.test"],
      ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "invented"],
    ] as const) {
      const previous = process.env[name];
      vi.stubEnv(name, value);
      expect(await api.call(status)).toEqual(forbidden);
      vi.stubEnv(name, previous);
    }
    if (android) {
      cap.isNativePlatform.mockReturnValue(false);
      expect(await api.call(status)).toEqual(forbidden);
      cap.isNativePlatform.mockReturnValue(true);
      cap.getPlatform.mockReturnValue("ios");
      expect(await api.call(status)).toEqual(forbidden);
      cap.getPlatform.mockReturnValue("android");
      cap.isPluginAvailable.mockReturnValue(false);
    } else {
      win.__OMALANG_INSTALLED_V1__ = false;
      expect(await api.call(status)).toEqual(forbidden);
      win.__OMALANG_INSTALLED_V1__ = true;
      Reflect.deleteProperty(win, "__TAURI_INTERNALS__");
    }
    expect(await api.call(status)).toEqual(forbidden);
    expect(native).not.toHaveBeenCalled();
  });

  it("keeps boot failure distinct from guest, without recursive status or raw errors", async () => {
    native.mockRejectedValueOnce(Error("private")).mockResolvedValueOnce(undefined).mockResolvedValueOnce(ok(guest));
    await expect(api.refresh()).rejects.toMatchObject({ message: "storage", code: "storage" });
    expect(await api.call(status)).toEqual(retry);
    expect(await api.refresh()).toEqual(guest);
    expect(actions()).toEqual(["status", "status", "status"]);
  });

  it("publishes stable immutable snapshots synchronously and removes listeners idempotently", async () => {
    const seen: State[] = [];
    const remove = api.subscribe(() => seen.push(api.snapshot()));
    const first = await api.refresh();
    expect(seen).toEqual([owner]);
    expect(seen[0]).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(await api.refresh()).toBe(first);
    const binding = api.bound()!;
    binding.account = b.account;
    expect(api.bound()).toEqual(a);
    remove();
    remove();
    native.mockResolvedValueOnce(ok({ ...owner, phase: "offline" }));
    expect((await api.refresh()).phase).toBe("offline");
    expect(api.current(a)).toBe(true);
    expect(seen).toHaveLength(1);
    win.document = documentStub();
    expect(api.bound()).toBeNull();
    expect(await api.call(push)).toEqual(changed);
  });

  it("does not forward extra, non-own, malformed, oversized or non-JSON input", async () => {
    await api.refresh();
    native.mockClear();
    const getter = vi.fn(() => "status");
    const inherited = Object.create({ v: 1 });
    inherited.action = "status";
    const mixed = { ...event, device: "other" };
    const oversized = { ...event, note: "🙂".repeat(2048) };
    const many = Array.from({ length: 100 }, (_, i) =>
      ({ ...event, id: String(i).padStart(26, "0"), note: "x".repeat(7900) }));
    const nested = Array.from({ length: 25 }).reduce<unknown>(x => [x], null);
    for (const input of [
      undefined, null, [], {}, inherited, { ...status, v: "1" }, { ...status, action: "renew" },
      { v: 1, get action() { return getter(); } }, { ...status, [Symbol()]: true },
      Object.defineProperty({ ...status }, "proof", { value: "invented" }),
      ...[status, start, poll, push, pull, ...["resume", "exclusive", "signOut", "cancel"].map(action =>
        ({ v: 1, action, generation: a.generation }))].map(r => ({ ...r, ...extra })),
      { ...pull, account: "wrong" }, { ...push, device: 1 }, { ...push, source: "!" },
      { ...push, source: "s".repeat(129) }, { ...poll, claim: 1 }, { v: 1, action: "poll", generation: id(8) },
      ...["-1", "00", "1e2", "9223372036854775808", 1, null].map(after => ({ ...pull, after })),
      ...[[], [event, event], [mixed], [null], ["event"], [{ ...event, id: "bad" }], [oversized],
        many, [...many, event], [{ ...event, nested }], [{ ...event, value: NaN }],
        [{ ...event, note: "\ud800" }], [{ ...event, note: "é".repeat(530000) }]].map(events => ({ ...push, events })),
    ]) expect(await api.call(input as Request)).toEqual(bad);
    expect(getter).not.toHaveBeenCalled();
    expect(await api.call({ ...pull, account: b.account })).toEqual(changed);
    expect(await api.call({ ...pull, generation: b.generation })).toEqual(changed);
    expect(await api.call({ ...start, generation: a.generation })).toEqual(forbidden);
    expect(native).not.toHaveBeenCalled();
  });

  it("checks nullable fields, clocks, notices, both steps and masked hints", async () => {
    for (const invalid of [
      { ...guest, ...extra }, { ...guest, generation: "bad" }, { ...guest, account: a.account },
      { ...guest, phase: "locked", device: a.device }, { ...guest, store: "disk" },
      { ...owner, phase: "disconnected" }, { ...owner, last: "2026-02-31T12:00:00.000Z" },
      { ...owner, accountHint: undefined }, { ...owner, notice: "constructor" }, { ...owner, remainingMs: 0 },
      { ...approval, accountHint: owner.accountHint }, { ...approval, step: "wait" }, { ...approval, code: null },
      { ...approval, code: "IIIIIIII" }, { ...approval, remainingMs: 1800001 }, { ...approval, expires: null },
      { ...collection, remainingMs: 600001 }, { ...collection, remainingMs: 1.5 }, { ...collection, remainingMs: -1 },
      { ...collection, remainingMs: null }, { ...collection, code: approval.code }, { ...collection, notice: "expired" },
      ...["raw@example.test", "…z@example.test", "xx…@test", "a…@UP.test", "a…@a..b", "…@-a.b",
        "é…@test", "a…@@test", "…@" + "a".repeat(64), "a…b@" + "abc.".repeat(64)].map(accountHint => ({ ...owner, accountHint })),
    ]) {
      native.mockResolvedValueOnce(ok(invalid));
      expect(await api.call(status)).toEqual(retry);
    }
    for (const accountHint of [null, "…@example.test", "a…@example.test", "a…z@example.test"]) {
      native.mockResolvedValueOnce(ok({ ...owner, accountHint }));
      expect((await api.refresh()).accountHint).toBe(accountHint);
    }
  });

  it("requires a fresh non-consuming confirmation, hides the code, then collects once", async () => {
    native.mockResolvedValueOnce(ok(guest)).mockResolvedValueOnce(ok(approval))
      .mockResolvedValueOnce(ok({ ...approval, remainingMs: 0 })).mockResolvedValueOnce(ok(collection));
    await api.refresh();
    const started = await api.call(start);
    expect(started).toEqual(ok(approval));
    expect(await api.call(claim)).toEqual(forbidden);
    expect(await api.call(poll)).toEqual(ok({ ...approval, remainingMs: 0 }));
    expect(await api.call(poll)).toEqual(ok(collection));
    expect(api.snapshot().code).toBeNull();
    expect(await api.call(claim)).toEqual(ok(owner));
    expect(api.bound()).toEqual(a);
    expect(await api.call(claim)).toEqual(changed);
    expect(actions()).toEqual(["status", "start", "poll", "poll", "poll"]);
  });

  it("rejects a claim on recovered collection status and a probe that returns an owner", async () => {
    native.mockResolvedValueOnce(ok(collection)).mockResolvedValueOnce(ok(owner)).mockResolvedValueOnce(ok(collection));
    await api.refresh();
    expect(await api.call(claim)).toEqual(forbidden);
    expect(await api.call(poll)).toEqual(retry);
    expect(api.bound()).toBeNull();
    expect(actions()).toEqual(["status", "poll", "status"]);
  });

  it("fences an older status at start and cancels a late poll without overlapping polls", async () => {
    const old = deferred();
    const late = deferred();
    native.mockResolvedValueOnce(ok(guest)).mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(ok(approval)).mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(ok({ ...guest, generation: id(10) }));
    await api.refresh();
    const reading = api.call(status);
    await api.call(start);
    old.resolve(ok(guest));
    expect(await reading).toEqual(changed);
    const pending = api.call(poll);
    expect(await api.call(poll)).toEqual({ ok: false, error: "busy" });
    await api.call({ v: 1, action: "cancel", generation: approval.generation });
    late.resolve(ok(collection));
    expect(await pending).toEqual(changed);
    expect(api.snapshot().phase).toBe("guest");
    expect(api.snapshot().code).toBeNull();
    expect(actions()).toEqual(["status", "status", "start", "poll", "cancel"]);
  });

  describe.each(["direct", "visibilitychange"])("%s status overtaking lifecycle calls", trigger => {
    async function overtake(value: State) {
      native.mockResolvedValueOnce(ok(value));
      if (trigger === "direct") {
        expect(await api.call(status)).toEqual(ok(value));
      } else {
        win.document.dispatchEvent(new Event("visibilitychange"));
        await vi.waitFor(() => expect(api.snapshot()).toEqual(value));
      }
    }

    it("keeps a successful start after an intervening guest read", async () => {
      const delayed = deferred();
      native.mockResolvedValueOnce(ok(guest)).mockReturnValueOnce(delayed.promise);
      await api.refresh();
      const starting = api.call(start);
      await overtake({ ...guest, notice: "remote" });
      delayed.resolve(ok(approval));
      expect(await starting).toEqual(ok(approval));
      expect(api.snapshot()).toEqual(approval);
    });

    it("keeps a successful probe and allows exactly one claim", async () => {
      const delayed = deferred();
      native.mockResolvedValueOnce(ok(approval)).mockReturnValueOnce(delayed.promise);
      await api.refresh();
      const probing = api.call(poll);
      await overtake({ ...approval, remainingMs: 1000 });
      delayed.resolve(ok(collection));
      expect(await probing).toEqual(ok(collection));
      expect(api.snapshot().code).toBeNull();
      expect(await api.call(claim)).toEqual(ok(owner));
      expect(await api.call(claim)).toEqual(changed);
      expect(actions()).toEqual(["status", "poll", "status", "poll"]);
    });

    it("keeps a successful claim without dispatching it twice", async () => {
      const delayed = deferred();
      native.mockResolvedValueOnce(ok(approval)).mockResolvedValueOnce(ok(collection))
        .mockReturnValueOnce(delayed.promise);
      await api.refresh();
      await api.call(poll);
      const claiming = api.call(claim);
      await overtake({ ...collection, remainingMs: 5000 });
      delayed.resolve(ok(owner));
      expect(await claiming).toEqual(ok(owner));
      expect(api.bound()).toEqual(a);
      expect(await api.call(claim)).toEqual(changed);
      expect(actions()).toEqual(["status", "poll", "poll", "status"]);
    });

    it("returns the renewed state when status saw the old offline state", async () => {
      const delayed = deferred();
      const offline = { ...owner, phase: "offline", accountHint: null } as const;
      native.mockResolvedValueOnce(ok(offline)).mockReturnValueOnce(delayed.promise);
      await api.refresh();
      const resuming = api.call({ v: 1, action: "resume", ...a });
      await overtake({ ...offline, notice: "paused" });
      delayed.resolve(ok(owner));
      expect(await resuming).toEqual(ok(owner));
      expect(api.snapshot()).toEqual(owner);
    });

    it("never overwrites a newer last use or hint with an older resume result", async () => {
      const delayed = deferred();
      const newer = { ...owner, accountHint: other.accountHint, last: later };
      native.mockResolvedValueOnce(ok(owner)).mockReturnValueOnce(delayed.promise);
      await api.refresh();
      const resuming = api.call({ v: 1, action: "resume", ...a });
      await overtake(newer);
      native.mockResolvedValueOnce(ok(newer));
      delayed.resolve(ok(owner));
      expect(await resuming).toEqual(ok(newer));
      expect(api.snapshot()).toEqual(newer);
      expect(actions()).toEqual(["status", "resume", "status", "status"]);
    });
  });

  it("reuses a start and a claim already published by status without a second transition", async () => {
    const starting = deferred(), claiming = deferred();
    const newerApproval = { ...approval, remainingMs: 4000 };
    const newerOwner = { ...owner, last: later, accountHint: other.accountHint };
    native.mockResolvedValueOnce(ok(guest)).mockReturnValueOnce(starting.promise)
      .mockResolvedValueOnce(ok(newerApproval)).mockResolvedValueOnce(ok(collection))
      .mockReturnValueOnce(claiming.promise).mockResolvedValueOnce(ok(newerOwner));
    await api.refresh();
    const seen: State[] = [];
    const remove = api.subscribe(() => seen.push(api.snapshot()));
    const started = api.call(start);
    await api.refresh();
    starting.resolve(ok(approval));
    expect(await started).toEqual(ok(newerApproval));
    await api.call(poll);
    const claimed = api.call(claim);
    await api.refresh();
    claiming.resolve(ok(owner));
    expect(await claimed).toEqual(ok(newerOwner));
    expect(seen).toEqual([newerApproval, collection, newerOwner]);
    expect(actions()).toEqual(["status", "start", "status", "poll", "poll", "status"]);
    remove();
  });

  it("still fences an overtaken claim when sign-out intervenes", async () => {
    const delayed = deferred();
    native.mockResolvedValueOnce(ok(approval)).mockResolvedValueOnce(ok(collection))
      .mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(ok(owner)).mockResolvedValueOnce(ok(guest));
    await api.refresh();
    await api.call(poll);
    const claiming = api.call(claim);
    await api.refresh();
    await api.call({ v: 1, action: "signOut", generation: a.generation });
    delayed.resolve(ok(owner));
    expect(await claiming).toEqual(changed);
    expect(api.snapshot()).toEqual(guest);
    expect(api.bound()).toBeNull();
  });

  it("bars outstanding uses immediately and fences stale status at sign-out", async () => {
    await api.refresh();
    const late = deferred(), data = deferred(), signedOut = deferred();
    native.mockReturnValueOnce(late.promise).mockReturnValueOnce(data.promise).mockReturnValueOnce(signedOut.promise);
    const pending = api.call(status);
    const sending = api.call(push);
    const ending = api.call({ v: 1, action: "signOut", generation: a.generation });
    expect(api.current(a)).toBe(false);
    expect(api.snapshot().accountHint).toBeNull();
    expect(await api.call(push)).toEqual(changed);
    signedOut.resolve(ok({ ...guest, notice: "remote" }));
    expect((await ending).ok).toBe(true);
    late.resolve(ok(owner));
    data.resolve(ok(pushed));
    expect(await pending).toEqual(changed);
    expect(await sending).toEqual(changed);
    expect(api.snapshot()).toEqual({ ...guest, notice: "remote" });
    expect(actions()).toEqual(["status", "status", "push", "signOut"]);
  });

  it("keeps a failed sign-out gated even when native still has the old snapshot", async () => {
    await api.refresh();
    native.mockResolvedValueOnce({ ok: false, error: "storage" });
    expect(await api.call({ v: 1, action: "signOut", generation: a.generation })).toEqual({ ok: false, error: "storage" });
    expect(api.current(a)).toBe(false);
    expect(api.snapshot().accountHint).toBeNull();
    expect(await api.call(pull)).toEqual(changed);
  });

  it("rejects old data and old hints across A → B → A and withdrawal", async () => {
    await api.refresh();
    const late = deferred(), old = deferred();
    const again = { ...owner, generation: id(11), accountHint: "n…w@example.test" };
    const disconnected = { ...again, phase: "disconnected", accountHint: null, generation: id(12), notice: "unavailable" };
    native.mockReturnValueOnce(late.promise).mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(ok(other)).mockResolvedValueOnce(ok(again)).mockResolvedValueOnce(ok(owner))
      .mockResolvedValueOnce({ ok: false, error: "unavailable" }).mockResolvedValueOnce(ok(disconnected));
    const reading = api.call(pull);
    const stale = api.call(status);
    expect((await api.refresh()).accountHint).toBe(other.accountHint);
    expect(api.current(a)).toBe(false);
    await api.refresh();
    expect(await api.call(status)).toEqual(changed);
    late.resolve(ok(pulled));
    old.resolve(ok(owner));
    expect(await reading).toEqual(changed);
    expect(await stale).toEqual(changed);
    expect(api.snapshot().accountHint).toBe(again.accountHint);
    expect(api.current(a)).toBe(false);
    const previous = api.bound()!;
    expect(await api.call({ ...pull, ...previous })).toEqual({ ok: false, error: "unavailable" });
    expect(api.current(previous)).toBe(false);
    expect(api.bound()).toEqual({ ...a, generation: id(12) });
    expect(api.snapshot().accountHint).toBeNull();
    expect(await api.call({ ...push, ...api.bound()! })).toEqual(forbidden);
  });

  it("serializes renewals without invalidating a matched drain, and refreshes after each receipt", async () => {
    const pending = deferred(), renewal = deferred();
    const renewed = { ...owner, accountHint: "n…@example.test" };
    native.mockResolvedValueOnce(ok({ ...owner, phase: "offline", accountHint: null }))
      .mockReturnValueOnce(pending.promise).mockReturnValueOnce(renewal.promise)
      .mockResolvedValueOnce(ok(renewed)).mockResolvedValueOnce(ok(renewed))
      .mockResolvedValueOnce(ok(renewed)).mockResolvedValueOnce(ok(pulled))
      .mockResolvedValueOnce(ok({ ...renewed, last: later }));
    await api.refresh();
    const sending = api.call(push);
    expectTypeOf(sending).toEqualTypeOf<Promise<Reply<"push">>>();
    const first = api.call({ v: 1, action: "resume", ...a });
    const second = api.call({ v: 1, action: "resume", ...a });
    expect(actions()).toEqual(["status", "push", "resume"]);
    renewal.resolve(ok(renewed));
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    await api.refresh();
    pending.resolve(ok(pushed));
    const receipt = await sending;
    if (receipt.ok) expectTypeOf(receipt.value).toEqualTypeOf<PushResult>();
    expect(receipt).toEqual(ok(pushed));
    expect(api.snapshot().last).toBe(later);
    const read = await api.call(pull);
    if (read.ok) expectTypeOf(read.value).toEqualTypeOf<PullResult>();
    expect(read).toEqual(ok(pulled));
    expect(api.snapshot()).toEqual({ ...renewed, last: later });
    expect(actions()).toEqual(["status", "push", "resume", "resume", "status", "status", "pull", "status"]);
  });

  it("keeps a valid receipt when a newer same-device status wins the race", async () => {
    await api.refresh();
    const delayed = deferred(), waiting = deferred();
    const newer = { ...owner, accountHint: other.accountHint, last: later };
    native.mockResolvedValueOnce(ok(pushed)).mockImplementationOnce(() => {
      waiting.resolve(null);
      return delayed.promise;
    }).mockResolvedValueOnce(ok(newer));
    const sending = api.call(push);
    await waiting.promise;
    await api.refresh();
    delayed.resolve(ok(owner));
    expect(await sending).toEqual(ok(pushed));
    expect(api.snapshot()).toEqual(newer);
    expect(api.current(a)).toBe(true);
    expect(actions()).toEqual(["status", "push", "status", "status"]);
  });

  it("bars a withdrawn binding even if the follow-up status fails", async () => {
    await api.refresh();
    const pending = deferred();
    const withdrawn = { ok: false, error: "unavailable" };
    native.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(withdrawn).mockRejectedValueOnce(Error("private"));
    const old = api.call(status);
    expect(await api.call(pull)).toEqual(withdrawn);
    pending.resolve(ok(owner));
    expect(await old).toEqual(changed);
    expect(api.current(a)).toBe(false);
    expect(api.snapshot().accountHint).toBeNull();
    expect(await api.call(push)).toEqual(changed);
    expect(actions()).toEqual(["status", "status", "pull", "status"]);
  });

  it("pairs two successive owners without restoring the first owner's hint", async () => {
    const nextGuest = { ...guest, generation: id(20) };
    const nextApproval = { ...approval, generation: id(21), code: "BCD34567" };
    const old = deferred();
    native.mockResolvedValueOnce(ok(guest)).mockResolvedValueOnce(ok(approval))
      .mockResolvedValueOnce(ok(collection)).mockResolvedValueOnce(ok(owner))
      .mockReturnValueOnce(old.promise).mockResolvedValueOnce(ok(nextGuest))
      .mockResolvedValueOnce(ok(nextApproval)).mockResolvedValueOnce(ok({ ...collection, generation: id(21) }))
      .mockResolvedValueOnce(ok(other));
    await api.refresh();
    await api.call(start);
    await api.call(poll);
    expect(await api.call(claim)).toEqual(ok(owner));
    const earlier = api.call(status);
    await api.call({ v: 1, action: "signOut", generation: a.generation });
    await api.call({ ...start, generation: id(20) });
    await api.call({ ...poll, generation: id(21) });
    expect(await api.call({ ...claim, generation: id(21) })).toEqual(ok(other));
    old.resolve(ok(owner));
    expect(await earlier).toEqual(changed);
    expect(api.snapshot()).toEqual(other);
    expect(api.current(a)).toBe(false);
    expect(api.current(b)).toBe(true);
  });

  it("allows cold data renewal and suppresses a move on failed status or changed hint", async () => {
    const newHint = "n…w@example.test";
    native.mockResolvedValueOnce(ok({ ...owner, phase: "offline", accountHint: null }))
      .mockResolvedValueOnce(ok(pulled)).mockResolvedValueOnce(ok(owner));
    await api.refresh();
    await api.call(pull);
    expect(api.snapshot().accountHint).toBe(owner.accountHint);
    const old = deferred();
    native.mockReturnValueOnce(old.promise).mockResolvedValueOnce(ok({ ...owner, accountHint: newHint }));
    const stale = api.call(status);
    win.document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(api.snapshot().accountHint).toBe(newHint));
    old.resolve(ok(owner));
    expect(await stale).toEqual(changed);
    expect(api.snapshot().accountHint).toBe(newHint);
    expect(api.current(a)).toBe(true);
    native.mockRejectedValueOnce(Error("private"));
    await expect(api.refresh()).rejects.toThrow("storage");
    expect(api.snapshot().accountHint).toBeNull();
    expect(api.current(a)).toBe(true);
  });

  it("checks the exact exclusive result without any browser lock", async () => {
    await api.refresh();
    const request = { v: 1, action: "exclusive", generation: a.generation } as const;
    for (const held of [true, false]) {
      native.mockResolvedValueOnce(ok({ held }));
      const reply = await api.call(request);
      if (reply.ok) expectTypeOf(reply.value).toEqualTypeOf<{ held: boolean }>();
      expect(reply).toEqual(ok({ held }));
    }
    for (const invalid of [{ held: 1 }, { held: true, ...extra }, owner]) {
      native.mockResolvedValueOnce(ok(invalid));
      expect(await api.call(request)).toEqual(retry);
    }
  });

  it("rejects crossed replies, unknown fields, wrong scope, bad counts and oversized responses", async () => {
    await api.refresh();
    for (const invalid of [
      null, undefined, {}, { ...ok(pushed), ...extra }, ok({ ...pushed, ...extra }), ok(pulled), ok(owner),
      ok({ ...pushed, account: b.account }), ok({ ...pushed, device: b.device }), ok({ ...pushed, generation: b.generation }),
      ok({ ...pushed, inserted: 2 }), ok({ ...pushed, inserted: 0.1 }), ok({ ...pushed, inserted: -1 }),
      ok({ ...pushed, last: "x".repeat(1048576) }), { ok: false, error: "unknown" }, { ok: false, error: "offline", ...extra },
      { ok: false, error: "budget", serverNow: last, resetAt: last },
      { ok: false, error: "budget", serverNow: last }, { ok: false, error: "unsupported", index: 1 },
      { ok: false, error: "invalid-event", index: -1 }, { ok: false, error: "unsupported", index: 0, ...extra },
    ]) {
      native.mockClear().mockResolvedValueOnce(invalid);
      expect(await api.call(push)).toEqual(retry);
      expect(actions()).toEqual(["push", "status"]);
      expect(api.snapshot()).toEqual(owner);
    }
    for (const error of [
      { ok: false, error: "unsupported", index: 0 }, { ok: false, error: "invalid-event", index: 0 },
      { ok: false, error: "budget", serverNow: last, resetAt: later },
    ]) {
      native.mockResolvedValueOnce(error);
      expect(await api.call(push)).toEqual(error);
    }
    native.mockRejectedValueOnce(Error("private")).mockRejectedValueOnce(Error("private"));
    expect(await api.call(push)).toEqual(retry);
    expect(actions().slice(-2)).toEqual(["push", "status"]);
  });

  it("checks row scope, wire identity and exact cursor order above the safe integer range", async () => {
    await api.refresh();
    for (const invalid of [
      { ...extra }, { through: "9223372036854775808" }, { through: "00" }, { through: 1 }, { more: 1 },
      { rows: [], through: pull.after, more: true }, { rows: [], through: "0" }, { through: pull.after },
      { rows: [row, row] }, { rows: Array(101).fill(row) },
      ...[{ ...extra }, { id: pull.after }, { id: "01" }, { user_id: b.account }, { instance: "lab" },
        { event_ulid: "B".repeat(26) }, { device_id: "another" }, { payload: [] }, { payload: null },
        { payload: { ...event, note: "🙂".repeat(2048) } }].map(patch => ({ rows: [{ ...row, ...patch }] })),
    ]) {
      native.mockResolvedValueOnce(ok({ ...pulled, ...invalid }));
      expect(await api.call(pull)).toEqual(retry);
    }
    const filtered = { ...pulled, rows: [], more: true };
    native.mockResolvedValueOnce(ok(filtered));
    expect(await api.call(pull)).toEqual(ok(filtered));
  });
});

describe("ios WebKit installed connection", () => {
  const origin = "capacitor://localhost";
  type WebKitWindow = ReturnType<typeof fakeWindow> & {
    webkit?: {
      messageHandlers?: {
        omalangInstalled?: { postMessage: unknown };
        omalangPath?: { postMessage: unknown };
      };
    };
  };
  const installedPost = vi.fn<(message: unknown) => unknown>();
  const pathPost = vi.fn<(message: unknown) => unknown>();
  let iosWin: WebKitWindow;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    native.mockReset().mockResolvedValue(ok(owner));
    cap.call.mockReset();
    cap.isNativePlatform.mockReturnValue(true);
    cap.getPlatform.mockReturnValue("ios");
    cap.isPluginAvailable.mockReturnValue(false);
    installedPost.mockReset().mockImplementation((message: unknown) => {
      if (message === null || typeof message !== "object" || Array.isArray(message) ||
          Object.keys(message).length !== 1 || !("request" in message)) return undefined;
      return native((message as { request: Request }).request);
    });
    pathPost.mockReset();
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_POLKU_STATIC_EXPORT", "1");
    vi.stubEnv("POLKU_PREVIEW", "0");
    iosWin = fakeWindow(origin + "/settings?product=lab&account=ignored") as WebKitWindow;
    iosWin.webkit = {
      messageHandlers: {
        omalangInstalled: { postMessage: installedPost },
        omalangPath: { postMessage: pathPost },
      },
    };
    win = iosWin;
    vi.stubGlobal("window", iosWin);
    vi.stubGlobal("document", iosWin.document);
    vi.stubGlobal("fetch", forbiddenIO);
    vi.stubGlobal("navigator", { get locks() { return forbiddenIO(); } });
    vi.stubGlobal("localStorage", { getItem: forbiddenIO, setItem: forbiddenIO, removeItem: forbiddenIO });
    vi.stubGlobal("sessionStorage", globalThis.localStorage);
    for (const method of ["log", "warn", "error", "info", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation(forbiddenIO);
    }
    api = await import("./installedConnection");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    expect(forbiddenIO).not.toHaveBeenCalled();
    expect(cap.call).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(vi.mocked(registerPlugin)).not.toHaveBeenCalled();
  });

  it("uses only the WebKit installed handler on the correct iPhone origin", async () => {
    expect(api.isInstalled()).toBe(true);
    expect(api.installedPlatform()).toBe("ios");
    await api.refresh();
    await api.refresh();
    expect(native.mock.calls).toEqual([[status], [status]]);
    expect(installedPost.mock.calls).toEqual([[{ request: status }], [{ request: status }]]);
    expect(pathPost).not.toHaveBeenCalled();
    expect(cap.isPluginAvailable).not.toHaveBeenCalled();
  });

  it("keeps the connection route when only the installed handler is present", async () => {
    delete iosWin.webkit!.messageHandlers!.omalangPath;
    expect(api.isInstalled()).toBe(true);
    expect(api.installedPlatform()).toBe("ios");
    await expect(api.refresh()).resolves.toEqual(owner);
    expect(installedPost.mock.calls).toEqual([[{ request: status }]]);
  });

  it("is inert in a frame and at lookalike capacitor origins", async () => {
    const inactive = async () => {
      expect(api.isInstalled()).toBe(false);
      expect(api.installedPlatform()).toBeNull();
      expect(await api.refresh()).toBe(api.snapshot());
      expect(await api.call(status)).toEqual(forbidden);
    };
    iosWin.top = {};
    await inactive();
    iosWin.top = iosWin;
    for (const href of [origin + ".test", origin + ":8443", origin + ".", "https://localhost",
      "http://localhost", "file:///localhost", origin.replace("localhost", "other@localhost"),
      origin.replace("localhost", "user:pass@localhost"), origin.replace("localhost", "127.0.0.1")]) {
      iosWin.location = new URL(href);
      await inactive();
    }
    expect(installedPost).not.toHaveBeenCalled();
  });

  it("rejects absent builds, product conflicts, hosted accounts, preview and sample on WebKit", async () => {
    for (const [name, value] of [
      ["NEXT_PUBLIC_POLKU_PRODUCT", undefined], ["NEXT_PUBLIC_POLKU_PRODUCT", "ykipolku"],
      ["NEXT_PUBLIC_POLKU_STATIC_EXPORT", undefined], ["NEXT_PUBLIC_POLKU_STATIC_EXPORT", "0"],
      ["POLKU_PREVIEW", "1"], ["NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", "1"],
      ["NEXT_PUBLIC_OMALANG_SAMPLE", "1"], ["NEXT_PUBLIC_SUPABASE_URL", "https://example.test"],
      ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "invented"],
    ] as const) {
      const previous = process.env[name];
      vi.stubEnv(name, value);
      expect(api.installedPlatform()).toBeNull();
      expect(await api.call(status)).toEqual(forbidden);
      vi.stubEnv(name, previous);
    }
    expect(installedPost).not.toHaveBeenCalled();
  });

  it("is inert for a guest package with neither handler and never falls back", async () => {
    cap.isPluginAvailable.mockReturnValue(true);
    const inactive = async () => {
      expect(api.isInstalled()).toBe(false);
      expect(api.installedPlatform()).toBeNull();
      expect(await api.refresh()).toBe(api.snapshot());
      expect(await api.call(status)).toEqual(forbidden);
    };
    iosWin.webkit = { messageHandlers: {} };
    await inactive();
    iosWin.webkit = { messageHandlers: { omalangPath: { postMessage: pathPost } } };
    await inactive();
    iosWin.webkit = { messageHandlers: { omalangInstalled: { postMessage: 1 } } };
    await inactive();
    delete iosWin.webkit;
    await inactive();
    expect(installedPost).not.toHaveBeenCalled();
    expect(pathPost).not.toHaveBeenCalled();
  });

  it("rejects mismatched platforms and never falls through to Android or Tauri", async () => {
    cap.isPluginAvailable.mockReturnValue(true);
    iosWin.location = new URL("https://localhost/");
    expect(api.installedPlatform()).toBeNull();
    expect(await api.call(status)).toEqual(forbidden);
    iosWin.location = new URL(origin + "/");
    cap.getPlatform.mockReturnValue("android");
    expect(api.installedPlatform()).toBeNull();
    expect(await api.call(status)).toEqual(forbidden);
    cap.getPlatform.mockReturnValue("ios");
    cap.isNativePlatform.mockReturnValue(false);
    expect(api.installedPlatform()).toBeNull();
    expect(await api.call(status)).toEqual(forbidden);
    expect(installedPost).not.toHaveBeenCalled();
  });

  it("refuses the Linux Tauri route when Capacitor reports native iOS", async () => {
    iosWin.location = new URL("polku://localhost/");
    cap.isNativePlatform.mockReturnValue(true);
    cap.getPlatform.mockReturnValue("ios");
    expect(iosWin.__OMALANG_INSTALLED_V1__).toBe(true);
    expect(typeof iosWin.__TAURI_INTERNALS__.invoke).toBe("function");
    expect(api.installedPlatform()).toBeNull();
    expect(api.isInstalled()).toBe(false);
    expect(await api.call(status)).toEqual(forbidden);
    expect(invoke).not.toHaveBeenCalled();
    expect(installedPost).not.toHaveBeenCalled();
  });

  it("validates the WebKit reply exactly and keeps boot failure distinct from guest", async () => {
    native.mockResolvedValueOnce({ ...ok(owner), ...extra });
    expect(await api.call(status)).toEqual(retry);
    expect(installedPost.mock.calls).toEqual([[{ request: status }]]);
    for (const invalid of [
      undefined, null, {}, { ok: true }, { ok: true, value: { ...owner, ...extra } },
      { ok: false, error: "unknown" },
    ]) {
      native.mockResolvedValueOnce(invalid);
      expect(await api.call(status)).toEqual(retry);
    }
    expect(api.snapshot()).toEqual({
      ...guest, generation: "00000000-0000-0000-0000-000000000000", store: "memory",
    });
    native.mockRejectedValueOnce(Error("private"));
    await expect(api.refresh()).rejects.toMatchObject({ message: "storage", code: "storage" });
    native.mockResolvedValueOnce(undefined);
    await expect(api.refresh()).rejects.toMatchObject({ message: "storage", code: "storage" });
    installedPost.mockImplementationOnce(() => ({ ok: true, value: guest }));
    await expect(api.refresh()).resolves.toEqual(guest);
  });

  it("discards a reply that outlives its document", async () => {
    await api.refresh();
    expect(api.snapshot()).toEqual(owner);
    const late = deferred();
    native.mockReturnValueOnce(late.promise);
    const reading = api.call(status);
    iosWin.document = documentStub();
    vi.stubGlobal("document", iosWin.document);
    late.resolve(ok(owner));
    expect(await reading).toEqual(changed);
    expect(api.bound()).toBeNull();
    expect(api.snapshot()).not.toEqual(owner);
  });
});

it("has exact copy for every error, with no inherited or raw fallback", async () => {
  const { message } = await import("./installedConnection");
  const cannotSend = "The app couldn’t send this request.";
  const expected: Record<ErrorCode, string> = {
    "bad-request": cannotSend, method: cannotSend, "too-large": cannotSend, media: cannotSend,
    forbidden: "This connection isn’t allowed.",
    unavailable: "Sync isn’t available for this account. You can keep learning here.",
    "access-ended": "This connection needs to be renewed.",
    "proof-failed": "Connect this device again.",
    used: "This request has already been used.",
    expired: "This code expired. Start again.",
    update: "Update the app to sync again.",
    unsupported: "Some progress needs a newer version to sync. It’s saved here.",
    "invalid-event": "Some progress couldn’t sync. It’s saved here.",
    wait: "Too many tries. Try again later.",
    budget: "Sync has reached its limit. Your progress is saved here.",
    paused: "Sync is paused. Your progress is saved here.",
    retry: "Sync couldn’t connect. Try again later.",
    offline: "You’re offline. Your progress is saved here.",
    changed: "The account changed. Try again.",
    locked: "Unlock the system key store or connect again.",
    memory: "This device will need approval again after a restart.",
    remote: "Signed out here. Ask to disconnect this device by card too.",
    busy: "Close the other app window and try again.",
    unfinished: "Finish the lesson on this device before moving progress.",
    "move-failed": "Couldn’t finish moving progress. Try again.",
    storage: "Couldn’t save safely on this device. Try again.",
  };
  for (const code of Object.keys(expected) as ErrorCode[]) expect(message(code)).toBe(expected[code]);
  expect(message("constructor" as ErrorCode)).toBe(expected.retry);
});
