import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WireEvent } from "./events";

const bridge = vi.hoisted(() => ({
  android: false, hosted: false, headers: [] as { name: string }[], stop: vi.fn(),
  send: vi.fn<(request: Record<string, unknown>) => Promise<unknown>>(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: () => bridge.android, getPlatform: () => bridge.android ? "android" : "web",
    get PluginHeaders() { return bridge.headers; },
    isPluginAvailable: (name: string) => name === "InstalledConnection" ? bridge.hosted : name === "OwnSync",
  },
  registerPlugin(name: string) {
    if (name !== "OwnSync") throw Error("wrong plugin");
    return { call: ({ request }: { request: Record<string, unknown> }) => bridge.send(request) };
  },
}));


const uuid = (n: number) => "10000000-0000-4000-8000-" + n.toString().padStart(12, "0");
const first = "https://first.example.invalid";
const second = "https://second.example.invalid:8443";
const invented = (n = 1) => ["sb", "publishable", "fixture", n].join("_");
const userId = uuid(1);
const email = "learner@example.invalid";
const ok = (value: unknown) => ({ ok: true, value });
const state = (n: number, phase = "offline", origin = first) => ({
  generation: uuid(n), phase, origin, publicKey: invented(), texts: false, held: true, notice: null,
  ...phase === "guest" ? { userId: null, device: null, email: null } : { userId, device: uuid(2), email },
});
let native: ReturnType<typeof state>;
const actions = () => bridge.send.mock.calls.map(([r]) => r.action);
const version = () => ({ generation: native.generation, version: 1, min_protocol: 1, max_protocol: 1 });
const receipt = (result: unknown) => ok({ generation: native.generation, userId, result });
function shell(href = "polku://localhost/", immutable = true) {
  const win = {
    location: new URL(href), document: new EventTarget(), top: null as unknown,
    localStorage: { setItem: vi.fn(), getItem: vi.fn() },
    __OMALANG_INSTALLED_V1__: false,
    __TAURI_INTERNALS__: { invoke: (command: string, { request }: { request: Record<string, unknown> }) => {
      if (command !== "own_call") throw Error("wrong command");
      return bridge.send(request);
    } },
  };
  if (!bridge.android) Object.defineProperty(win, "__OMALANG_OWN_V1__", { value: true, writable: !immutable });
  win.top = win;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  return win;
}
let unmount: () => void;
let api: typeof import("./ownConnection");
let ns: typeof import("./localNamespace");
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_POLKU_STATIC_EXPORT", "1");
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("network"); }));
  bridge.android = bridge.hosted = false;
  bridge.headers = [];
  bridge.stop.mockReset().mockResolvedValue(undefined);
  native = state(10);
  bridge.send.mockReset().mockImplementation(async r => {
    switch (r.action) {
      case "status": return ok(native);
      case "exclusive": return ok({ held: true });
      case "version": return ok(version());
      case "signOut": native = state(11, "guest", native.origin); return ok(native);
      case "configure":
        native = { ...native, origin: String(r.origin), publicKey: String(r.publicKey), generation: uuid(12),
          phase: native.userId ? "disconnected" : "guest" };
        return ok(native);
      case "signIn": native = { ...state(13, "connected", native.origin), publicKey: native.publicKey }; return ok(native);
      case "pull_events_v1": case "own_text_changes": return receipt([]);
      case "ingest_events_v1": return receipt(1);
      default: return receipt({ status: "missing" });
    }
  });
  shell();
  api = await import("./ownConnection");
  ns = await import("./localNamespace");
  unmount = api.mountOwnBoundary({ mask: vi.fn(), quiesce: bridge.stop });
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(window.localStorage.setItem).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function connected() {
  const shown = await api.status();
  ns.setActiveAccountId(shown.owner!.account);
  return { shown, binding: api.ownBinding()! };
}

it.each(["desktop", "android"])("rejects mixed declarations before either dispatch on %s", async platform => {
  if (platform === "desktop") shell().__OMALANG_INSTALLED_V1__ = true;
  else {
    bridge.android = bridge.hosted = true;
    bridge.headers = [{ name: "OwnSync" }, { name: "InstalledConnection" }];
    shell("https://localhost/");
  }
  await expect(api.status()).rejects.toThrow();
  expect(actions()).toEqual([]);
  expect(api.ownSnapshot()).toBeNull();
});

it("keeps a lost bridge from switching to the hosted package", async () => {
  bridge.android = true;
  bridge.headers = [{ name: "OwnSync" }];
  shell("https://localhost/");
  const port = api.personalPort();
  await api.status();
  bridge.headers = [{ name: "InstalledConnection" }];
  bridge.hosted = true;
  expect(api.personalPort() === port).toBe(true);
  await expect(api.status()).rejects.toThrow();
  expect(api.ownSnapshot()).toBeNull();
  expect(actions()).toEqual(["status"]);
});

it("requires a native top-level route, immutable desktop marker and account-free Omalang", async () => {
  for (const href of ["https://first.example.invalid", "polku://localhost:81", "polku://localhost.invalid",
    "polku://user@localhost", "https://localhost", "https://polku.localhost:8000"]) {
    shell(href);
    expect(api.personalPort()).toBeNull();
  }
  shell().top = null;
  expect(api.personalPort()).toBeNull();
  shell("polku://localhost", false);
  await expect(api.status()).rejects.toThrow();
  for (const name of ["POLKU_PREVIEW", "NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", "NEXT_PUBLIC_OMALANG_SAMPLE",
    "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]) {
    shell();
    vi.stubEnv(name, "1");
    expect(api.personalPort()).toBeNull();
    vi.stubEnv(name, "");
  }
  expect(actions()).toEqual([]);
  shell("https://polku.localhost/");
  expect((await api.status()).owner?.account).toBe(ns.ownId(first, userId));
});

it.each(["offline", "disconnected"])("restarts %s without login, reads only local status and lock", async phase => {
  native = state(10, phase);
  const shown = await api.status();
  expect(Object.isFrozen(shown) && Object.isFrozen(shown.owner)).toBe(true);
  expect(Object.hasOwn(shown, "publicKey")).toBe(false);
  expect(shown.owner?.account).toBe(ns.ownId(first, userId));
  expect(shown.notice).toBe(phase === "offline" ? null : "Sign in again to sync");
  expect(await api.personalPort()!.exclusive(shown.generation)).toBe(true);
  expect(actions()).toEqual(["status", "exclusive"]);
});

it("rejects secret, service and legacy keys and malformed URLs before a write or request", async () => {
  const shown = await api.status();
  bridge.send.mockClear();
  for (const bad of [["sb", "secret", "fixture"].join("_"), ["service", "role"].join("_"),
    ["invalid", "legacy", "signature"].join("."), invented() + "\n", invented().padEnd(257, "x"), "", "sb_publishable_"]) {
    await expect(api.configure(shown, first, bad)).rejects.toThrow("Use the Project URL and Publishable key.");
  }
  for (const bad of ["http://a.invalid", first + "/.", first + "/x", first + "#", first + "?",
    "https://%61.invalid", "https://x@a.invalid", "https://127.1", first + ":65536", first + "\n"]) {
    await expect(api.configure(shown, bad, invented())).rejects.toMatchObject({ code: "settings" });
  }
  expect(actions()).toEqual([]);
  expect(bridge.stop).not.toHaveBeenCalled();
});

it("revalidates persisted settings, owner, lock, flag and exact reply fields", async () => {
  for (const patch of [{ origin: first + "/" }, { publicKey: "invalid" }, { userId: "other" },
    { held: false }, { access: "unexpected" }, { texts: 1 }, { email: "wrong" }]) {
    bridge.send.mockResolvedValueOnce(ok({ ...native, ...patch }));
    await expect(api.status()).rejects.toMatchObject({ code: "storage" });
    expect(api.ownSnapshot()).toBeNull();
  }
  await api.status();
  native.texts = true;
  await expect(api.status()).rejects.toThrow();
  expect(actions().every(a => a === "status")).toBe(true);
});

it("preserves the local owner and drops only remote authority on a key change", async () => {
  const { shown, binding } = await connected();
  const change = ns.accountChanges();
  const next = await api.configure(shown, "HTTPS://FIRST.EXAMPLE.INVALID:443/", invented(2));
  expect(next.origin).toBe(first);
  expect(next.owner?.account).toBe(shown.owner?.account);
  expect(api.ownCurrent(binding)).toBe(false);
  expect(api.ownBinding()).toBeNull();
  expect(ns.accountChanges()).toBe(change);
  expect(bridge.stop).not.toHaveBeenCalled();
  const again = await api.signIn(next, email, "invented");
  expect(again.owner?.account).toBe(shown.owner?.account);
  expect(api.ownBinding()).not.toBeNull();
  expect(actions()).toEqual(["status", "configure", "version", "signIn"]);
});

it.each(["sign-out", "address change", "sign-in", "Start fresh"])(
  "waits for the mounted boundary to quiet sync before %s", async action => {
    if (action === "sign-in" || action === "Start fresh") native = state(10, "guest");
    const shown = await api.status();
    const before = native;
    const quiet = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    bridge.stop.mockImplementationOnce(() => {
      started.resolve();
      return quiet.promise;
    });
    const pending = action === "sign-in" ? api.signIn(shown, email, "invented") :
      action === "address change" ? api.configure(shown, second, invented(), async () => true) :
      action === "Start fresh" ? api.personalPort()!.signOut(shown.generation) : api.signOut(shown);
    await started.promise;
    expect(api.ownSnapshot()).toBeNull();
    expect(native === before).toBe(true);
    expect(actions()).toEqual(action === "sign-in" ? ["status", "version"] : ["status"]);
    quiet.resolve();
    await pending;
    expect(native === before).toBe(false);
    expect(actions().at(-1)).toBe(action === "address change" ? "configure" : action === "sign-in" ? "signIn" : "signOut");
  }
);

it("refuses a handover with no mounted boundary", async () => {
  const { shown, binding } = await connected();
  unmount();
  await expect(api.signOut(shown)).rejects.toThrow();
  expect(actions()).toEqual(["status"]);
  expect(api.ownCurrent(binding)).toBe(false);
  expect(api.ownSnapshot()).toBeNull();
  expect(api.ownGate()).toBe("denial");
});

it("refuses a handover if the boundary unmounts while quieting", async () => {
  const { shown } = await connected();
  const quiet = Promise.withResolvers<void>();
  bridge.stop.mockReturnValueOnce(quiet.promise);
  const leaving = api.signOut(shown);
  unmount();
  quiet.resolve();
  await expect(leaving).rejects.toThrow();
  expect(actions()).toEqual(["status"]);
  expect(api.ownSnapshot()).toBeNull();
});

it("refuses a handover when quieting throws", async () => {
  const { shown } = await connected();
  bridge.stop.mockImplementationOnce(() => { throw Error("failed"); });
  await expect(api.configure(shown, second, invented(), async () => true)).rejects.toThrow();
  expect(actions()).toEqual(["status"]);
  expect(api.ownSnapshot()).toBeNull();
  await expect(api.status()).rejects.toThrow();
});

it("never reconciles or submits a password after a rejected drain", async () => {
  native = state(10, "guest");
  const shown = await api.status();
  bridge.stop.mockRejectedValueOnce(Error("failed"));
  await expect(api.signIn(shown, email, "invented")).rejects.toThrow();
  expect(actions()).toEqual(["status", "version"]);
  expect(api.ownSnapshot()).toBeNull();
});

it("requires confirmation and a committed denial before changing the project", async () => {
  const { shown } = await connected();
  await expect(api.configure(shown, second, invented(), async () => false)).rejects.toMatchObject({ code: "different" });
  expect(actions()).toEqual(["status"]);
  const next = await api.configure(shown, second, invented(), async origin => origin === second);
  expect(next.owner).toBeNull();
  expect(actions()).toEqual(["status", "signOut", "configure"]);
  expect(bridge.stop).toHaveBeenCalledOnce();
  const signedIn = await api.signIn(next, email, "invented");
  expect(signedIn.owner?.account).toBe(ns.ownId(second, userId));
});

it("refuses a different verified UUID during renewal", async () => {
  const { shown } = await connected();
  bridge.send.mockResolvedValueOnce(ok(version())).mockResolvedValueOnce(ok({ ...state(25, "connected"), userId: uuid(8) }));
  await expect(api.signIn(shown, email, "invented")).rejects.toMatchObject({ code: "different" });
  expect(api.ownSnapshot()?.userId).not.toBe(uuid(8));
});

it.each([
  [null, "Check the installation and try again."],
  [{ min_protocol: 2, max_protocol: 3 }, "Update the app"],
  [{ min_protocol: 0, max_protocol: 0 }, "Update the database"],
] as const)("checks protocol before sign-in and sync, keeps local work on %j", async (patch, message) => {
  const { shown } = await connected();
  bridge.send.mockImplementation(async () => ok(patch ? { ...version(), ...patch } : null));
  await expect(api.signIn(shown, email, "invented")).rejects.toThrow(message);
  await expect(api.pullEvents(api.ownBinding()!, { after: "0", limit: 500 })).rejects.toThrow(message);
  expect(api.ownSnapshot()?.owner?.account).toBe(shown.owner?.account);
  expect(actions()).toEqual(["status", "version", "version"]);
});

it.each(["pull", "ingest"])("keeps the %s result when offline becomes connected", async action => {
  const { binding } = await connected();
  const payload = { id: "A".repeat(26), type: "mark_known", device: "test", ts: dates.created_at, concept: "word", lang: "fi" } as WireEvent;
  const rows = [{ id: "1", user_id: userId, instance: "omalang", device_id: payload.device, event_ulid: payload.id, payload }];
  bridge.send.mockResolvedValueOnce(ok(version())).mockImplementationOnce(async () => {
    native.phase = "connected";
    return receipt(action === "pull" ? rows : 1);
  });
  if (action === "pull") expect(await api.pullEvents(binding, { after: "0", limit: 1 })).toEqual(rows);
  else expect(await api.ingestEvents(binding, { source: payload.device, events: [payload] })).toBe(1);
  expect(api.ownSnapshot()?.phase).toBe("connected");
  expect(api.ownCurrent(binding)).toBe(true);
  expect(await api.pullEvents(binding, { after: "1", limit: 1 })).toEqual([]);
});

it("preserves the offline error when connected becomes offline", async () => {
  native.phase = "connected";
  const { binding } = await connected();
  bridge.send.mockResolvedValueOnce(ok(version())).mockImplementationOnce(async () => {
    native.phase = "offline";
    return { ok: false, error: "offline" };
  });
  await expect(api.pullEvents(binding, { after: "0", limit: 1 })).rejects.toMatchObject({ code: "offline" });
  expect(api.ownSnapshot()?.phase).toBe("offline");
  expect(api.ownCurrent(binding)).toBe(true);
});

it("keeps the binding across a notice change during the version check", async () => {
  const { binding } = await connected();
  bridge.send.mockImplementationOnce(async () => {
    await api.status();
    return ok(version());
  }).mockResolvedValueOnce(ok({ ...native, notice: "memory" }));
  expect(await api.pullEvents(binding, { after: "0", limit: 1 })).toEqual([]);
  expect(api.ownCurrent(binding)).toBe(true);
});

it.each(["generation", "disconnected", "account", "device", "origin"])(
  "rejects a pull when the refreshed status changes %s", async change => {
    const { binding } = await connected();
    bridge.send.mockResolvedValueOnce(ok(version())).mockImplementationOnce(async () => {
      const result = receipt([]);
      if (change === "generation") native.generation = uuid(11);
      if (change === "disconnected") native = state(11, "disconnected");
      if (change === "account") native.userId = uuid(8);
      if (change === "device") native.device = uuid(9);
      if (change === "origin") native.origin = second;
      return result;
    });
    const replaced = change === "generation" || change === "disconnected";
    await expect(api.pullEvents(binding, { after: "0", limit: 1 }))
      .rejects.toMatchObject({ code: replaced ? "changed" : "storage" });
    if (!replaced) expect(api.ownSnapshot()).toBeNull();
    expect(api.ownCurrent(binding)).toBe(false);
  }
);

it("refuses a text reply if native turns texts off during the request", async () => {
  native.texts = true;
  const { binding } = await connected();
  bridge.send.mockResolvedValueOnce(ok(version())).mockImplementationOnce(async () => {
    native.texts = false;
    return receipt([]);
  });
  await expect(api.textChanges(binding, { after: "0", limit: 1 })).rejects.toMatchObject({ code: "storage" });
  expect(api.ownSnapshot()).toBeNull();
  expect(api.ownCurrent(binding)).toBe(false);
});

it("rejects stale empty replies after A to B to A", async () => {
  const { binding, shown } = await connected();
  const pending = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  bridge.send.mockResolvedValueOnce(ok(version())).mockImplementationOnce(() => {
    started.resolve();
    return pending.promise;
  });
  const reply = api.pullEvents(binding, { after: "0", limit: 500 });
  await started.promise;
  ns.setActiveAccountId(ns.ownId(second, userId));
  ns.setActiveAccountId(shown.owner!.account);
  pending.resolve(receipt([]));
  await expect(reply).rejects.toMatchObject({ code: "changed" });
  expect(api.ownCurrent(binding)).toBe(false);
});

it("rejects late replies from another document and a retired native generation", async () => {
  const { shown, binding } = await connected();
  const pending = Promise.withResolvers<unknown>();
  bridge.send.mockReturnValueOnce(pending.promise);
  const check = api.version(shown);
  shell();
  await api.status();
  pending.resolve(ok(version()));
  await expect(check).rejects.toThrow();
  expect(api.ownCurrent(binding)).toBe(false);
  native = state(23);
  await api.status();
  native = state(10);
  await expect(api.status()).rejects.toThrow();
});

it("a late boot reply cannot restore authority after sign-out", async () => {
  const pending = Promise.withResolvers<unknown>();
  bridge.send.mockReturnValueOnce(pending.promise);
  const opening = api.status();
  await api.signOut();
  pending.resolve(ok(state(10)));
  await expect(opening).rejects.toMatchObject({ code: "changed" });
  expect(api.ownSnapshot()?.phase).toBe("guest");
  expect(actions()).toEqual(["status", "status", "signOut"]);
});

it("requires a fresh generation even when erasing a guest again", async () => {
  native = state(11, "guest");
  const guest = await api.status();
  await expect(api.signOut(guest)).rejects.toMatchObject({ code: "denial" });
  expect(api.ownGate()).toBe("denial");
  await expect(api.status()).rejects.toThrow();
});

const key = { target_lang: "fi", support_lang: "en", digest: "a".repeat(64) };
const dates = { created_at: "2026-12-26T10:00:00.000Z", rights_at: "2026-12-26T10:00:00.000Z" };
function textOps(b: Parameters<typeof api.putText>[0]) {
  const write = { ...key, expected_change: "1" };
  return [
    () => api.putText(b, { ...write, ...dates, title: "Test", source_base64: "YQ==" }),
    () => api.deleteText(b, write), () => api.setTitle(b, { ...write, title: "New" }),
    () => api.textChanges(b, { after: "0", limit: 50 }), () => api.getText(b, { ...key, change: "1" }),
  ];
}

it("blocks all five text actions before I/O while disabled and limits enabled requests to their typed fields", async () => {
  const { binding } = await connected();
  for (const send of textOps(binding)) await expect(send()).rejects.toThrow();
  expect(actions()).toEqual(["status"]);
  shell();
  native.texts = true;
  const enabled = await connected();
  for (const send of textOps(enabled.binding)) await send();
  expect(actions().filter(a => String(a).startsWith("own_"))).toEqual([
    "own_put_text", "own_delete_text", "own_title", "own_text_changes", "own_get_text",
  ]);
  const count = actions().length;
  const extra = { ...key, change: "1", url: second };
  await expect(api.getText(enabled.binding, extra)).rejects.toThrow();
  expect(actions().length).toBe(count);
});

it("accepts only matching UUIDs, bounded acknowledgements and validated pages including empty results", async () => {
  const { binding, shown } = await connected();
  const args = { after: "9007199254740993", limit: 500 };
  const payload = { id: "A".repeat(26), type: "mark_known", device: "test", ts: dates.created_at, concept: "word", lang: "fi" } as WireEvent;
  const batch = { source: "test", events: [payload] };
  expect(await api.ingestEvents(binding, batch)).toBe(1);
  bridge.send.mockResolvedValueOnce(ok(version())).mockResolvedValueOnce(receipt(2));
  await expect(api.ingestEvents(binding, batch)).rejects.toThrow();
  bridge.send.mockResolvedValueOnce(ok(version())).mockResolvedValueOnce({ ok: false, error: "invalid", index: 0 });
  await expect(api.ingestEvents(binding, batch)).rejects.toMatchObject({ code: "invalid", index: 0 });
  const row = { id: "9007199254740994", instance: "omalang", user_id: userId, device_id: "test", event_ulid: payload.id, payload };
  bridge.send.mockResolvedValueOnce(ok(version())).mockResolvedValueOnce(receipt([row]));
  expect(await api.pullEvents(binding, args)).toEqual([row]);
  for (const wrong of [receipt([{ ...row, user_id: shown.owner!.account }]), receipt([row, row]),
    ok({ generation: native.generation, userId: uuid(9), result: [] }), receipt([{ ...row, secret: true }])]) {
    bridge.send.mockResolvedValueOnce(ok(version())).mockResolvedValueOnce(wrong);
    await expect(api.pullEvents(binding, args)).rejects.toThrow();
  }
  await expect(api.pullEvents(binding, { ...args, limit: 501 })).rejects.toThrow();
  expect(await api.pullEvents(binding, args)).toEqual([]);
});

it("keeps an unconfigured guest offline without a fallback or version request", async () => {
  bridge.send.mockResolvedValueOnce(ok({ ...state(14, "guest"), origin: null, publicKey: null }));
  const shown = await api.status();
  expect(shown.owner).toBeNull();
  expect(api.ownBinding()).toBeNull();
  await expect(api.version(shown)).rejects.toThrow();
  expect(actions()).toEqual(["status"]);
});

it("does not submit a different email before explicit sign-out", async () => {
  const { shown } = await connected();
  await expect(api.signIn(shown, "elsewhere@example.invalid", "invented")).rejects.toMatchObject({ code: "different" });
  expect(actions()).toEqual(["status"]);
});

it("does not save to a new address if local denial failed", async () => {
  const { shown } = await connected();
  bridge.send.mockResolvedValueOnce({ ok: false, error: "storage" });
  await expect(api.configure(shown, second, invented(), async () => true)).rejects.toThrow("Could not sign out");
  expect(actions()).toEqual(["status", "signOut"]);
  expect(api.ownSnapshot()).toBeNull();
  await expect(api.status()).rejects.toThrow();
});

it("reconciles an interrupted key save locally without losing the account", async () => {
  const { shown, binding } = await connected();
  bridge.send.mockImplementationOnce(async () => {
    native = { ...state(40, "disconnected"), publicKey: invented(2) };
    throw Error("unavailable");
  });
  await expect(api.configure(shown, first, invented(2))).rejects.toThrow();
  expect(actions()).toEqual(["status", "configure", "status"]);
  expect(api.ownSnapshot()?.owner?.account).toBe(shown.owner?.account);
  expect(api.ownCurrent(binding)).toBe(false);
  expect(api.ownBinding()).toBeNull();
});

it("never delivers a password after a document change during version lookup", async () => {
  const { shown } = await connected();
  const reply = Promise.withResolvers<unknown>();
  bridge.send.mockReturnValueOnce(reply.promise);
  const pending = api.signIn(shown, email, "invented");
  shell();
  reply.resolve(ok(version()));
  await expect(pending).rejects.toMatchObject({ code: "changed" });
  expect(actions()).toEqual(["status", "version"]);
});
