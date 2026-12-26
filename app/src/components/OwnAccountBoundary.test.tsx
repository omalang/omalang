import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, useContext, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountLocalStateBoundary, OwnAccountContext, useAccountLocalAccess, type AccountLocalAccess } from "./AccountLocalStateBoundary";
import { startFreshMode } from "@/lib/guestAccess";
import { useIsOwner } from "@/lib/useIsOwner";
import { fullSync, quiesceSyncForAccountChange, syncBackendAvailable } from "@/lib/sync";
import { accountCourseKnown } from "@/lib/accountCourse";
import { appendMarkKnown, closeEventStore, loadAllRaw } from "@/lib/events";
import { getActiveAccountId, ownId, setActiveAccountId } from "@/lib/localNamespace";
import { configure, ownSnapshot, signIn, signOut, status } from "@/lib/ownConnection";
import { captureReader, denyReader, readerMode, stillCurrent } from "@/lib/reader/readerAccess";
import { readerStore } from "@/lib/reader/repository";
import { START_FRESH_MARKER_KEY } from "@/lib/startFreshMarker";

const h = vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_POLKU_STATIC_EXPORT", "1");
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
  return { admin: vi.fn(), web: vi.fn(), replace: vi.fn() };
});
vi.mock("@/lib/sync", async importOriginal => {
  const sync = await importOriginal<typeof import("@/lib/sync")>();
  return { ...sync, quiesceSyncForAccountChange: vi.fn(sync.quiesceSyncForAccountChange) };
});
vi.mock("next/navigation", () => ({ usePathname: () => "/settings", useRouter: h.web }));
vi.mock("./BootShell", () => ({ BootShell: () => <>Loading</> }));
vi.mock("./ReportError", () => ({ resolveReportIsAdmin: h.admin }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" }, registerPlugin: h.web,
}));

// React DOM host, following the installed boundary fixture. The namespace,
// transition, journal, store, sync selection and Reader gates are real.
class ElementStub extends EventTarget {
  ownerDocument = document;
  nodeType = 1;
  tagName = "DIV";
  style = {};
  attrs = new Map<string, string>();
  children: ElementStub[] = [];
  nodeValue = "";
  constructor(tag: string, text?: string) {
    super();
    this.tagName = tag.toUpperCase();
    if (text !== undefined) { this.nodeType = 3; this.nodeValue = text; }
  }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  appendChild(node: ElementStub) { this.children.push(node); }
  insertBefore(node: ElementStub, before: ElementStub) { this.children.splice(this.children.indexOf(before), 0, node); }
  removeChild(node: ElementStub) { this.children.splice(this.children.indexOf(node), 1); }
  get textContent(): string { return this.nodeValue + this.children.map(c => c.textContent).join(""); }
  set textContent(value: string) { this.nodeValue = value; this.children = []; }
  focus() {}
  all(): ElementStub[] { return [this, ...this.children.flatMap(child => child.all())]; }
  handler(): () => void {
    const key = Object.keys(this).find(name => name.startsWith("__reactProps"))!;
    return (Reflect.get(this, key) as { onClick: () => void }).onClick;
  }
  click() { this.handler()(); }
}

const uuid = (n: number) => "10000000-0000-4000-8000-" + n.toString().padStart(12, "0");
const user = uuid(1);
const a = "https://a.example.invalid";
const b = "https://b.example.invalid";
const email = "fixture@example.invalid";
const fixtureKey = (n = 1) => ["sb", "publishable", "test", n].join("_");
const ok = (value: unknown) => ({ ok: true, value });
let number = 10;
const next = () => uuid(++number);
const owner = (origin = a, phase = "offline") => ({
  generation: next(), origin, phase, publicKey: fixtureKey(), texts: false, held: true, notice: null,
  userId: phase === "guest" ? null : user, device: phase === "guest" ? null : uuid(2),
  email: phase === "guest" ? null : email,
});
let native: ReturnType<typeof owner>;
const personal = vi.fn<(r: Record<string, unknown>) => Promise<unknown>>();
const hosted = vi.fn<(r: Record<string, unknown>) => Promise<unknown>>();
const values = new Map<string, string>();
const storage = {
  clear: () => values.clear(), get length() { return values.size; }, key: (i: number) => [...values.keys()][i] ?? null,
  removeItem(key: string) { values.delete(key); }, getItem: (key: string) => values.get(key) ?? null,
  setItem(key: string, value: string) { values.set(key, value); },
};
let root: Root;
let host: ElementStub;
let access: AccountLocalAccess;
let controls: React.ContextType<typeof OwnAccountContext>;
let typeAnswer: (answer: string) => void;
let renders: string[];
let invalidated: string[];
let mounts: string[];
let mode: "own" | "hosted";

function Settings() {
  const local = useAccountLocalAccess();
  const context = useContext(OwnAccountContext);
  const admin = useIsOwner();
  const [answer, setAnswer] = useState("");
  typeAnswer = setAnswer;
  controls = context;
  access = local;
  // This throws if the boundary ever lets Settings draw through a null snapshot.
  const layout = startFreshMode();
  renders.push(local.accountId!);
  useEffect(() => {
    mounts.push(local.accountId!);
    return local.onInvalidate!(() => invalidated.push(local.accountId!));
  }, [local]);
  return <p>{layout} {admin && "admin"} {context?.state.notice} {answer}</p>;
}
function shell(kind: typeof mode = "own", mixed = false) {
  mode = kind;
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9, activeElement: null, visibilityState: "visible", cookie: "",
    createElement: (tag: string) => new ElementStub(tag),
    createTextNode: (text: string) => new ElementStub("text", text),
  });
  vi.stubGlobal("document", doc);
  const win = Object.assign(new EventTarget(), {
    document, location: Object.assign(new URL("polku://localhost/settings"), { replace: h.replace }),
    localStorage: storage, sessionStorage: storage, HTMLIFrameElement: class {},
    __TAURI_INTERNALS__: { invoke: (name: string, { request }: { request: Record<string, unknown> }) => {
      if (name === "own_call") return personal(request);
      if (name === "installed_call") return hosted(request);
      throw Error("unknown");
    } },
  });
  Object.assign(win, { top: win });
  if (kind === "own") Object.defineProperty(win, "__OMALANG_OWN_V1__", { value: true });
  if (kind === "hosted" || mixed) Object.defineProperty(win, "__OMALANG_INSTALLED_V1__", { value: true });
  vi.stubGlobal("window", win);
  host = new ElementStub("div");
  root = createRoot(host as unknown as HTMLElement);
}
async function draw() {
  await act(async () => root.render(<AccountLocalStateBoundary><Settings /></AccountLocalStateBoundary>));
}
async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  expect(done(), host.textContent).toBe(true);
}
const opened = (id: string) => until(() => access?.accountId === id && !!access.isCurrent?.());
const button = (text: string) => host.all().find(n => n.tagName === "BUTTON" && n.textContent === text);
async function restart(kind: typeof mode, mixed = false) {
  await act(async () => root.unmount());
  await closeEventStore();
  setActiveAccountId("anonymous");
  shell(kind, mixed);
  await draw();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { onLine: false });
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("fetch", h.web);
  values.clear();
  renders = []; invalidated = []; mounts = [];
  setActiveAccountId("anonymous");
  native = owner();
  personal.mockReset().mockImplementation(async r => {
    switch (r.action) {
      case "status": return ok(native);
      case "exclusive": return ok({ held: true });
      case "version": return ok({ generation: native.generation, version: 1, min_protocol: 1, max_protocol: 1 });
      case "configure":
        native = { ...native, generation: next(), publicKey: String(r.publicKey), origin: String(r.origin),
          phase: native.userId ? "disconnected" : "guest" };
        return ok(native);
      case "signIn": native = { ...owner(native.origin, "connected"), publicKey: native.publicKey }; return ok(native);
      case "signOut": native = owner(native.origin, "guest"); return ok(native);
      default: throw Error("unexpected network operation");
    }
  });
  const state = {
    account: user, generation: next(), phase: "offline", device: uuid(2), store: "system",
    last: "2026-12-26T10:00:00.000Z", notice: null, code: null, step: null, expires: null,
    remainingMs: null, accountHint: null,
  };
  hosted.mockReset().mockImplementation(async r => {
    if (r.action === "status") return ok(state);
    if (r.action === "exclusive") return ok({ held: true });
    throw Error("unexpected hosted call");
  });
  shell();
});
afterEach(async () => {
  await act(async () => root.unmount());
  await closeEventStore();
  expect(h.web).not.toHaveBeenCalled();
  expect(h.admin).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it.each(["offline", "disconnected"])("opens the committed owner %s before Settings and keeps Reader local", async phase => {
  native = owner(a, phase);
  const answer = Promise.withResolvers<unknown>();
  personal.mockReturnValueOnce(answer.promise);
  await draw();
  expect(renders).toEqual([]);
  await act(async () => answer.resolve(ok(native)));
  const account = ownId(a, user);
  await opened(account);
  expect(new Set(renders)).toEqual(new Set([account]));
  expect(accountCourseKnown()).toBe(true);
  expect(host.textContent).not.toContain("admin");
  expect(host.textContent).toContain("account");
  if (phase === "disconnected") expect(host.textContent).toContain("Sign in again to sync");
  const route = { configured: true, guest: false };
  const captured = captureReader(access, route);
  expect(captured.mode).toEqual({ kind: "local", accountId: account });
  expect(captured.accountId).toBe(account);
  expect(stillCurrent(captured)).toBe(true);
  expect(readerMode(access, { ...route, private: true }).kind).toBe("denied");
  expect(readerStore(captured, "device").store).toBe("device");
  expect(() => readerStore(captured, "account")).toThrow();
  denyReader(captured);
  expect(stillCurrent(captured)).toBe(false);
  expect(readerMode(access, route).kind).toBe("denied");
  expect(personal.mock.calls.every(([r]) => r.action === "status" || r.action === "exclusive")).toBe(true);
});

it("makes no hosted call, approval or fallback in personal mode", async () => {
  await draw();
  await opened(ownId(a, user));
  expect(syncBackendAvailable()).toBe(false);
  await fullSync();
  expect(hosted).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Connect");
  expect(button("Move it to my account")).toBeUndefined();
  expect(h.admin).not.toHaveBeenCalled();
  expect(h.web).not.toHaveBeenCalled();
});

it("rejects a mixed desktop before either package is invoked", async () => {
  await restart("own", true);
  await until(() => !!button("Try again"));
  expect(renders).toEqual([]);
  expect(hosted).not.toHaveBeenCalled();
  expect(personal).not.toHaveBeenCalled();
});

it("keeps local lesson and unsent answers across expiry, key replacement and reauthentication", async () => {
  await draw();
  await opened(ownId(a, user));
  const first = access;
  const review = await appendMarkKnown({ concept: "mine" });
  await act(async () => typeAnswer("unfinished"));
  native = owner(a, "disconnected");
  await act(async () => { await status(); });
  await act(async () => { await configure(ownSnapshot()!, a, fixtureKey(2)); });
  await act(async () => { await signIn(ownSnapshot()!, email, "invented"); });
  expect(first.isCurrent?.()).toBe(true);
  expect(mounts).toEqual([ownId(a, user)]);
  expect(host.textContent).toContain("unfinished");
  expect(await loadAllRaw()).toEqual([review]);
});

it("masks Settings before the snapshot goes and blocks entry after failed sign-out", async () => {
  await draw();
  await opened(ownId(a, user));
  const first = access;
  const denied = Promise.withResolvers<unknown>();
  personal.mockImplementationOnce(async r => {
    expect(r.action).toBe("signOut");
    expect(host.textContent).not.toContain("account");
    return denied.promise;
  });
  const shown = ownSnapshot()!;
  let result!: Promise<unknown>;
  await act(async () => { result = signOut(shown).catch(e => e); });
  expect(first.isCurrent?.()).toBe(false);
  expect(invalidated).toContain(ownId(a, user));
  expect(ownSnapshot()).toBeNull();
  expect(host.textContent).not.toContain("account");
  await act(async () => { denied.resolve({ ok: false, error: "storage" }); await result; });
  expect(host.textContent).toContain("Could not sign out. Try again.");
  expect(mounts).toEqual([ownId(a, user)]);
  await act(async () => button("Try again")!.click());
  await opened("anonymous");
  expect(mounts).toEqual([ownId(a, user), "anonymous"]);
});

it("keeps Settings closed and answers intact if the mounted boundary cannot quiet sync", async () => {
  await draw();
  const account = ownId(a, user);
  await opened(account);
  const saved = await appendMarkKnown({ concept: "first" });
  const old = access;
  const drain = Promise.withResolvers<void>();
  vi.mocked(quiesceSyncForAccountChange).mockReturnValueOnce(drain.promise);
  let result!: Promise<unknown>;
  await act(async () => { result = signOut(ownSnapshot()!).catch(e => e); });
  expect(old.isCurrent?.()).toBe(false);
  expect(host.textContent).not.toContain("account");
  expect(ownSnapshot()).toBeNull();
  await act(async () => { drain.reject(Error("unavailable")); await result; });
  expect(host.textContent).toContain("Could not sign out. Try again.");
  expect(personal.mock.calls.some(([r]) => r.action === "signOut")).toBe(false);
  expect(getActiveAccountId()).toBe(account);
  await restart("own");
  await opened(account);
  expect(await loadAllRaw()).toEqual([saved]);
  expect(old.isCurrent?.()).toBe(false);
});

it("does not render a late boot owner during sign-out", async () => {
  const pending = Promise.withResolvers<unknown>();
  personal.mockReturnValueOnce(pending.promise);
  await draw();
  await act(async () => { await signOut(); });
  await act(async () => pending.resolve(ok(owner())));
  await opened("anonymous");
  expect(mounts).toEqual(["anonymous"]);
});

it("opens only the exact queue for A to B to A on different origins with the same UUID", async () => {
  await draw();
  await opened(ownId(a, user));
  const old = access;
  const first = await appendMarkKnown({ concept: "first" });
  async function switchTo(origin: string) {
    await act(async () => { await configure(ownSnapshot()!, origin, fixtureKey(), async () => true); });
    await opened("anonymous");
    await act(async () => { await signIn(ownSnapshot()!, email, "invented"); });
    await opened(ownId(origin, user));
  }
  await switchTo(b);
  expect(await loadAllRaw()).toEqual([]);
  await appendMarkKnown({ concept: "second" });
  await switchTo(a);
  expect(old.isCurrent?.()).toBe(false);
  expect(await loadAllRaw()).toEqual([first]);
  expect(hosted).not.toHaveBeenCalled();
});

it("keeps hosted to personal to hosted queues apart without opposite calls, consent or approval", async () => {
  await restart("hosted");
  await opened(user);
  const hostedAnswer = await appendMarkKnown({ concept: "hosted" });
  expect(personal).not.toHaveBeenCalled();
  const before = hosted.mock.calls.length;
  await restart("own");
  await opened(ownId(a, user));
  expect(await loadAllRaw()).toEqual([]);
  await appendMarkKnown({ concept: "personal" });
  expect(hosted.mock.calls.length).toBe(before);
  const ownCalls = personal.mock.calls.length;
  await restart("hosted");
  await opened(user);
  expect(await loadAllRaw()).toEqual([hostedAnswer]);
  expect(personal.mock.calls.length).toBe(ownCalls);
  expect(hosted.mock.calls.every(([r]) => ["exclusive", "status"].includes(String(r.action)))).toBe(true);
  expect(button("Move it to my account")).toBeUndefined();
  expect(values.has("polku-guest-move-v1:omalang")).toBe(false);
});

it("pins the displayed email and project for the automatic question and a later Settings move", async () => {
  const answer = await appendMarkKnown({ concept: "guest" });
  await draw();
  await until(() => !!button("Leave it here"));
  expect(host.textContent).toContain(email);
  expect(host.textContent).toContain(a);
  expect(renders).toEqual([]);
  await act(async () => button("Leave it here")!.click());
  await opened(ownId(a, user));
  await until(() => controls?.moveStatus === "progress");
  expect(await loadAllRaw()).toEqual([]);
  await act(async () => { await controls!.move(); });
  expect(await loadAllRaw()).toEqual([answer]);
  expect(getActiveAccountId()).toBe(ownId(a, user));
});

it("resumes Start fresh from guest by committing another guest generation before deletion", async () => {
  await appendMarkKnown({ concept: "guest" });
  await closeEventStore();
  values.set(START_FRESH_MARKER_KEY, JSON.stringify({ v: 1, startedAt: "2026-12-26T10:00:00.000Z", names: [] }));
  native = owner(a, "guest");
  const before = native.generation;
  await draw();
  await until(() => h.replace.mock.calls.length === 1);
  expect(native.generation).not.toBe(before);
  expect(personal.mock.calls.map(([r]) => r.action)).toContain("signOut");
  expect(values.has(START_FRESH_MARKER_KEY)).toBe(false);
  expect(await indexedDB.databases()).toEqual([]);
  expect(renders).toEqual([]);
});

it("keeps a resumed Start fresh closed until quieting succeeds on explicit retry", async () => {
  await appendMarkKnown({ concept: "guest" });
  await closeEventStore();
  values.set(START_FRESH_MARKER_KEY, JSON.stringify({ v: 1, startedAt: "2026-12-26T10:00:00.000Z", names: [] }));
  const first = native;
  const drain = vi.mocked(quiesceSyncForAccountChange);
  // A6 drains before inventory, then the boundary drains before native denial.
  drain.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("failed"));
  await draw();
  await until(() => host.textContent.includes("Could not sign out."));
  expect(native === first).toBe(true);
  expect(values.has(START_FRESH_MARKER_KEY)).toBe(true);
  expect((await indexedDB.databases()).length).toBeGreaterThan(0);
  expect(renders).toEqual([]);
  await act(async () => button("Try again")!.click());
  await until(() => h.replace.mock.calls.length === 1);
  expect(values.has(START_FRESH_MARKER_KEY)).toBe(false);
  expect(await indexedDB.databases()).toEqual([]);
  expect(renders).toEqual([]);
});

it("recovers an interrupted guest move into its recorded project before mounting another owner", async () => {
  const answer = await appendMarkKnown({ concept: "waiting" });
  await closeEventStore();
  const journal = "polku-guest-move-v1:omalang";
  values.set(journal, JSON.stringify({ v: 1, begun: "claim", account: ownId(b, user) }));
  await draw();
  await opened(ownId(a, user));
  expect(await loadAllRaw()).toEqual([]);
  expect(values.has(journal)).toBe(false);
  native = owner(b);
  await restart("own");
  await opened(ownId(b, user));
  expect(await loadAllRaw()).toEqual([answer]);
  expect(hosted).not.toHaveBeenCalled();
});

it("does not open guest on a missing lock and hides Settings on loss of status", async () => {
  native.held = false;
  await draw();
  await until(() => !!button("Try again"));
  expect(renders).toEqual([]);
  native.held = true;
  await act(async () => button("Try again")!.click());
  await opened(ownId(a, user));
  native.held = false;
  await act(async () => { await expect(status()).rejects.toThrow(); });
  expect(host.textContent).not.toContain("account");
  expect(ownSnapshot()).toBeNull();
  expect(access.isCurrent?.()).toBe(false);
  expect(mounts).toEqual([ownId(a, user)]);
});
