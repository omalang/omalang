// @vitest-environment node
// Real React, SyncBoot, installedConnection and installedNetwork. The two
// native handlers and the not-yet-joined sync backend use memory only.
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Request, State } from "@/lib/installedConnectionTypes";
import type { AccountLocalStateTransitionOptions } from "@/lib/accountLocalState";
import { InstalledMoveError } from "@/lib/installedMoveLock";
import { bound, call, message, refresh, snapshot } from "@/lib/installedConnection";
import { accountChanges, getActiveAccountId, setActiveAccountId } from "@/lib/localNamespace";
import { AccountLocalStateBoundary, useAccountLocalAccess, type AccountLocalAccess } from "./AccountLocalStateBoundary";
import { AccountSettings } from "./AccountSettings";
import SyncBoot from "./SyncBoot";

const h = vi.hoisted(() => ({
  web: vi.fn(), native: vi.fn<(request: Request) => Promise<unknown>>(),
  available: true, platform: "ios", route: "/settings", path: "up", wipe: false, owed: false,
  transition: vi.fn<(account: string, options: AccountLocalStateTransitionOptions) => Promise<void>>(),
  scan: vi.fn(), offer: vi.fn(), move: vi.fn(), admit: vi.fn(), fullSync: vi.fn(),
  sync: (_status: { status: string }) => {}, written: () => {},
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => h.platform, isPluginAvailable: () => true },
  registerPlugin: () => ({ call: ({ request }: { request: Request }) => h.native(request) }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => h.route, useSearchParams: () => new URLSearchParams("reference=fi"), useRouter: h.web }));
vi.mock("@/lib/account", () => ({
  accountsConfigured: h.web, getSession: h.web, getProfile: h.web, storedSessionAccountId: h.web,
  onAuthStateChange: h.web, signOut: h.web, hasStoredAuthSession: h.web,
}));
vi.mock("@/lib/accountLocalState", async () => ({
  InstalledMoveError: (await import("@/lib/installedMoveLock")).InstalledMoveError,
  transitionAccountLocalState: h.transition, installedMoveStatus: h.scan, moveInstalledGuest: h.move,
  offerInstalledGuest: h.offer, guestMoveOwed: () => h.owed, guestMoveBegun: () => false,
}));
vi.mock("@/lib/grammarReferenceLinks", () => ({ referenceBuildEnabled: () => true }));
vi.mock("@/lib/accountCourse", () => ({ accountCourseKnown: () => false, admitAccountCourse: h.admit }));
vi.mock("@/lib/oldCourseNotes", () => ({ forgetOldCourseNotes: h.web }));
vi.mock("@/lib/guestAccess", () => ({ guestAccessEnabled: h.web }));
vi.mock("@/lib/alphaEntry", () => ({ alphaEntry: h.web }));
vi.mock("@/lib/polku1136/deletionRecovery", () => ({}));
vi.mock("./AccountSettingsRow", () => ({ AccountSettingsRow: h.web }));
vi.mock("./AlphaStillOpen", () => ({ AlphaStillOpen: h.web }));
vi.mock("./DeletionRecoveryPanel", () => ({ DeletionRecoveryPanel: h.web }));
vi.mock("./BootShell", () => ({ BootShell: () => <>Loading</> }));
vi.mock("./StartFreshResume", () => ({ StartFreshResume: () => <>Resuming wipe</> }));
vi.mock("@/lib/events", () => ({ healOutOfRangeEventTimestamps: async () => ({ repaired: 0 }) }));
vi.mock("@/lib/scheduler", () => ({ subscribeDerivationRevision: (fn: () => void) => { h.written = fn; return () => {}; } }));
vi.mock("@/lib/offline/firstInteractive", () => ({ whenFirstInteractive: () => () => {} }));
vi.mock("./SyncErrorNotice", () => ({ syncNoticeText: () => "" }));
vi.mock("@/lib/sync", () => ({
  fullSync: h.fullSync, syncBackendAvailable: () => h.available && !!bound() && snapshot().phase !== "disconnected",
  releaseQuarantinedOnce: async () => {},
  subscribeSyncStatus: (fn: typeof h.sync) => {
    // The boundary subscribes before the child.
    const before = h.sync;
    h.sync = state => { before(state); fn(state); };
    return () => { h.sync = before; };
  },
}));

// A small host for react-dom in the node test environment.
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
  focus() { focused = this; }
  all(): ElementStub[] { return [this, ...this.children.flatMap(child => child.all())]; }
  handler(): () => void {
    const key = Object.keys(this).find(name => name.startsWith("__reactProps"))!;
    return (Reflect.get(this, key) as { onClick: () => void }).onClick;
  }
  click() { this.handler()(); }
}

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const guest = {
  account: null, device: null, accountHint: null, phase: "guest", generation: id(1), store: "system",
  last: null, notice: null, expires: null, code: null, step: null, remainingMs: null,
} as const;
const a = { ...guest, phase: "connected", account: id(2), device: id(3), generation: id(4),
  accountHint: "a…z@example.test", last: "2026-12-25T02:03:04.000Z" } as const;
const b = { ...a, account: id(5), generation: id(6), device: id(7) } as const;
const offline = { ...a, phase: "offline", accountHint: null } as const;
const locked = { ...guest, phase: "locked", generation: id(8), notice: "locked" } as const;
const denied = { ...a, accountHint: null, phase: "disconnected", generation: id(9), notice: "unavailable" } as const;
let sequence = 100;
const approval = () => ({ ...guest, phase: "pending", generation: id(++sequence), code: "ABCD1234",
  remainingMs: 1800000, expires: "2026-12-26T00:30:00.000Z", step: "approval" } as const);
const ok = (value: unknown) => ({ ok: true, value });
let state: State;
let root: Root;
let host: ElementStub;
let focused: ElementStub | null;
let access: AccountLocalAccess;
let typeAnswer: (value: string) => void;
let mounted: string[];
let invalidated: string[];
let order: string[];
let visibility: string;
const text = () => host.textContent;
const buttons = () => host.all().filter(n => n.tagName === "BUTTON");
const button = (label: string) => buttons().find(n => n.textContent === label)!;
const press = async (label: string) => act(async () => button(label).click());
const actions = () => h.native.mock.calls.map(([r]) => r.action);
const polls = () => h.native.mock.calls.flatMap(([r]) => r.action === "poll" ? [r.claim] : []);
const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const fire = (type: string) => { window.dispatchEvent(new Event(type)); };
function visibilityChange(next: string) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}
const update = async (next: State) => act(async () => { state = next; await refresh(); });
function Lesson() {
  const local = useAccountLocalAccess();
  access = local;
  const [answer, setAnswer] = useState("");
  typeAnswer = setAnswer;
  useEffect(() => {
    mounted.push(local.accountId!);
    order.push("mount");
    const off = local.onInvalidate!(() => invalidated.push(local.accountId!));
    return () => { order.push("unmount"); off(); };
  }, [local]);
  return <p>{answer}</p>;
}
async function draw(settings = true) {
  await act(async () => root.render(<AccountLocalStateBoundary>
    <SyncBoot /><Lesson />{settings && <AccountSettings />}
  </AccountLocalStateBoundary>));
}
async function open(next: State, settings = true) { state = next; await draw(settings); }
async function navigate(path: string) { h.route = path; await draw(); }

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2045, 1, 1), toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  vi.resetAllMocks();
  Object.assign(h, { available: true, path: "up", platform: "ios", route: "/settings", wipe: false, owed: false, sync: () => {} });
  mounted = []; invalidated = []; order = []; focused = null; visibility = "visible";
  setActiveAccountId("anonymous");
  h.transition.mockImplementation(async (account, options) => {
    order.push("transition");
    if (options.isCurrent?.()) setActiveAccountId(account);
  });
  h.native.mockImplementation(async () => ok(state));
  h.fullSync.mockResolvedValue(undefined);
  h.scan.mockResolvedValue("none");
  vi.stubEnv("NEXT_PUBLIC_POLKU_STATIC_EXPORT", "1");
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", h.web);
  vi.stubGlobal("navigator", { onLine: true });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9, activeElement: null,
    createElement: (tag: string) => new ElementStub(tag),
    createTextNode: (text: string) => new ElementStub("text", text),
  });
  Object.defineProperty(doc, "visibilityState", { get: () => visibility });
  vi.stubGlobal("document", doc);
  const win = Object.assign(new EventTarget(), {
    document, location: new URL("capacitor://localhost/settings"), HTMLIFrameElement: class {},
    localStorage: { getItem: () => h.wipe ? "confirmed" : null },
    webkit: { messageHandlers: {
      omalangPath: { postMessage: () => ({ v: 1, path: h.path }) },
      omalangInstalled: { postMessage: ({ request }: { request: Request }) => h.native(request) },
    } },
  });
  Object.assign(win, { top: win });
  vi.stubGlobal("window", win);
  host = new ElementStub("div");
  root = createRoot(host as unknown as HTMLElement);
});

afterEach(async () => {
  await act(async () => root.unmount());
  expect(h.web).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("enters installed before the website fast path, opens a known owner offline and preserves the lesson through withdrawal", async () => {
  h.path = "down";
  const status = Promise.withResolvers<unknown>();
  h.native.mockReturnValueOnce(status.promise);
  await open(offline);
  expect(actions()).toEqual(["status"]);
  expect(mounted).toEqual([]);
  expect(text()).not.toContain("Connect");
  expect(h.fullSync).not.toHaveBeenCalled();
  await act(async () => status.resolve(ok(offline)));
  expect(mounted).toEqual([a.account]);
  expect(h.admit).toHaveBeenCalledWith(accountChanges());
  expect(text()).toContain("Connect to check your sign-in address before moving progress.");
  const first = access;
  await act(async () => typeAnswer("unfinished typing"));
  h.path = "up";
  await act(async () => fire("omalang:installed-path"));
  expect(snapshot().phase).toBe("offline");
  await update(a);
  await update({ ...a, last: "2026-12-26T09:00:00.000Z", notice: "paused" });
  await update({ ...a, phase: "offline" });
  await update(denied);
  expect(access).toBe(first);
  expect(access.isCurrent?.()).toBe(true);
  expect(invalidated).toEqual([]);
  expect(h.transition).toHaveBeenCalledTimes(1);
  expect(mounted).toEqual([a.account]);
  expect(text()).toContain("unfinished typing");
  expect(text()).toContain(message("unavailable"));
  expect(text()).not.toContain(a.accountHint);
  expect(text()).toContain("Sign out here before connecting again.");
  expect(buttons().map(n => n.textContent)).toEqual(["Sign out"]);
});

it("signs out offline, hides the owner immediately and keeps the remote notice across Settings mounts", async () => {
  h.path = "down";
  await open(offline);
  const end = Promise.withResolvers<unknown>();
  h.native.mockReturnValueOnce(end.promise);
  const first = access;
  await press("Sign out");
  expect(first.isCurrent?.()).toBe(false);
  expect(text()).not.toContain(a.device);
  expect(mounted).toEqual([a.account]);
  await act(async () => end.resolve(ok({ ...guest, notice: "remote" })));
  await draw(false);
  await draw();
  expect(text()).toContain(message("remote"));
  expect(mounted).toEqual([a.account, "anonymous"]);
  expect(invalidated).toEqual([a.account]);
  expect(order).toEqual(["transition", "mount", "unmount", "transition", "mount"]);
  expect(actions()).toEqual(["status", "signOut"]);
});

it("keeps a failed local sign-out gated until one explicit retry succeeds", async () => {
  await open(a);
  h.native.mockResolvedValueOnce({ ok: false, error: "storage" });
  await press("Sign out");
  expect(text()).toContain(message("storage"));
  expect(text()).not.toContain(a.device);
  state = guest;
  await press("Try again");
  expect(actions().filter(action => action === "signOut")).toHaveLength(2);
  expect(access.accountId).toBe("anonymous");
});

it("hides identity when locked, opens guest and makes exactly one local unlock attempt per press", async () => {
  h.path = "down";
  await open(a);
  await update(locked);
  expect(text()).toContain(message("locked"));
  expect(text()).not.toContain(a.device);
  expect(text()).not.toContain(a.accountHint);
  expect(text()).not.toContain("Your account");
  expect(text()).not.toContain("Last used");
  expect(access.accountId).toBe("anonymous");
  await advance(32000);
  expect(actions()).toEqual(["status", "status", "status"]); // initial, path loss, locked
  const unlock = Promise.withResolvers<unknown>();
  h.native.mockReturnValueOnce(unlock.promise);
  const retry = button("Try again");
  await act(async () => { retry.click(); retry.click(); });
  expect(actions()).toHaveLength(4);
  await act(async () => unlock.resolve(ok(locked)));
  state = { ...offline, generation: id(24) };
  await press("Try again");
  expect(actions()).toHaveLength(5);
  expect(access.accountId).toBe(a.account);
  expect(text()).not.toContain(a.accountHint);
});

it("owns one timer across Settings mounts, waits while hidden, coalesces return and publishes collection before claiming", async () => {
  const wait = approval();
  await open(guest);
  state = wait;
  await act(async () => { const start = button("Connect"); start.click(); start.click(); });
  expect(actions()).toEqual(["status", "start"]);
  expect(text()).toContain("Approve within 30:00");
  await draw(false);
  await advance(5000);
  await draw();
  expect(polls()).toEqual([false]);
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => visibilityChange("hidden"));
  expect(vi.getTimerCount()).toBe(0);
  await advance(1794000); // yes one second before the approval deadline
  state = { ...wait, code: null, step: "collection", remainingMs: 599001, expires: "2026-12-26T00:39:59.000Z" };
  await advance(1000);
  const probe = Promise.withResolvers<unknown>();
  const claim = Promise.withResolvers<unknown>();
  h.native.mockImplementation(async request => request.action === "poll" ? request.claim ? claim.promise : probe.promise : ok(state));
  await act(async () => { visibilityChange("visible"); fire("focus"); fire("focus"); fire("omalang:native-resume"); });
  expect(text()).toContain("Checking approval…");
  expect(text()).not.toContain(wait.code);
  expect(polls()).toEqual([false, false]);
  await act(async () => probe.resolve(ok(state)));
  expect(text()).toContain("Approved. Connecting within 10:00");
  expect(text()).not.toContain("Check all eight");
  expect(polls()).toEqual([false, false, true]);
  await act(async () => { fire("focus"); fire("omalang:native-resume"); });
  await advance(600000);
  expect(polls()).toEqual([false, false, true]);
  await act(async () => claim.resolve(ok(a)));
  expect(mounted).toEqual(["anonymous", a.account]);
  expect(text()).toContain("Connected");
});

it("never replays an ambiguous claim even when the status after dispatch still says collection", async () => {
  const wait = approval();
  state = { ...wait, code: null, step: "collection", remainingMs: 122000 };
  h.native.mockImplementation(async request => request.action === "poll" && request.claim ? { ok: false, error: "retry" } : ok(state));
  await draw();
  expect(polls()).toEqual([false, true]);
  await advance(40000);
  await act(async () => { fire("focus"); fire("omalang:native-resume"); });
  expect(polls()).toEqual([false, true]);
  expect(text()).not.toContain(wait.code);
  await update({ ...guest, notice: "retry" });
  expect(button("Connect")).toBeDefined();
  expect(text()).toContain(message("retry"));
});

it.each([true, false])("uses the five then ten second cadence after successive Android failures without a browser event (online=%s)", async onLine => {
  vi.stubGlobal("navigator", { onLine });
  h.platform = "android";
  window.location.href = "https://localhost/";
  const wait = approval();
  await open(guest);
  state = wait;
  await press("Connect");
  expect(text()).toContain("Check all eight characters on the approval card.");
  expect(text()).toContain("Keep this app open while waiting for approval.");
  expect(text()).toContain(wait.code);
  let failures = 2;
  h.native.mockImplementation(async r => r.action === "poll" && failures-- > 0 ? { ok: false, error: "retry" } : ok(state));
  await advance(4999);
  expect(polls()).toEqual([]);
  expect(text()).toContain("Approve within 29:56");
  await advance(10001);
  expect(polls()).toHaveLength(3);
  expect(text()).toContain(wait.code);
  await advance(105000);
  expect(polls()).toHaveLength(24);
  await advance(9999);
  expect(polls()).toHaveLength(24);
  await advance(1);
  expect(polls()).toHaveLength(25);
});

it.each([true, false])("ignores browser online=%s, sends nothing on a down iPhone path, probes once on recovery, cancels locally", async onLine => {
  vi.stubGlobal("navigator", { onLine });
  h.path = "down";
  const wait = approval();
  await open(wait);
  await advance(120000);
  expect(text()).toContain("You’re offline. We’ll check when you’re back.");
  expect(text()).not.toContain(wait.code);
  expect(polls()).toEqual([]);
  h.path = "up";
  await act(async () => { fire("omalang:installed-path"); fire("focus"); fire("omalang:native-resume"); });
  expect(polls()).toEqual([false]);
  expect(text()).toContain(wait.code);
  h.path = "down";
  await act(async () => fire("omalang:installed-path"));
  state = guest;
  await press("Cancel");
  expect(actions().at(-1)).toBe("cancel");
  await advance(120000);
  expect(polls()).toEqual([false]);
  expect(button("Connect")).toBeDefined();
});

it("checks local zero once on a recovered document and only the server expires the code", async () => {
  const wait = { ...approval(), remainingMs: 1001 };
  await open(wait);
  expect(polls()).toEqual([false]);
  expect(text()).toContain("Approve within 0:02");
  state = { ...wait, remainingMs: 0 };
  await advance(1001);
  expect(text()).toContain("Checking approval…");
  expect(text()).not.toContain(wait.code);
  expect(polls()).toEqual([false, false]);
  await advance(9999);
  expect(polls()).toHaveLength(2);
  state = { ...guest, notice: "expired" };
  h.native.mockResolvedValueOnce({ ok: false, error: "expired" });
  await advance(1);
  expect(text()).toContain("This code expired. Start again.");
  expect(button("Connect")).toBeDefined();
  expect(actions()).not.toContain("start");
});

it("does not claim a probe that crossed a hidden interval, even on a late return after both deadlines", async () => {
  const wait = approval();
  const late = Promise.withResolvers<unknown>();
  h.native.mockImplementation(async r => r.action === "poll" ? late.promise : ok(state));
  await open(wait);
  await act(async () => visibilityChange("hidden"));
  await act(async () => late.resolve(ok({ ...wait, code: null, step: "collection", remainingMs: 100 })));
  await advance(2500000);
  expect(polls()).toEqual([false]);
  state = { ...guest, notice: "expired" };
  h.native.mockImplementation(async r => r.action === "poll" ? { ok: false, error: "expired" } : ok(state));
  await act(async () => visibilityChange("visible"));
  expect(polls()).not.toContain(true);
  expect(text()).toContain(message("expired"));
});

it("cancels a consuming wait immediately and discards its late completion", async () => {
  const wait = { ...approval(), step: "collection", code: null, remainingMs: 4000 } as const;
  const late = Promise.withResolvers<unknown>();
  h.native.mockImplementation(async r => r.action === "poll" && r.claim ? late.promise : ok(state));
  await open(wait);
  expect(polls()).toEqual([false, true]);
  await advance(4000);
  expect(text()).toContain("Checking approval…");
  state = guest;
  await press("Cancel");
  await act(async () => late.resolve(ok(a)));
  expect(text()).not.toContain(a.accountHint);
  expect(mounted).toEqual(["anonymous"]);
  expect(actions().at(-1)).toBe("cancel");
});

it("never repeats a timed-out start and reopens guest after eviction", async () => {
  await open(guest);
  h.native.mockResolvedValueOnce({ ok: false, error: "retry" });
  await press("Connect");
  await advance(60000);
  expect(actions()).toEqual(["status", "start", "status"]);
  expect(text()).toContain(message("retry"));
  state = { ...approval(), store: "memory" };
  await press("Connect");
  expect(text()).toContain(message("memory"));
  await update({ ...guest, generation: id(32) });
  expect(button("Connect")).toBeDefined();
  expect(text()).not.toContain("Approve within");
  expect(polls()).toHaveLength(0);
});

it("blocks on failed local status and retries once, without initializing a busy second window", async () => {
  h.native.mockResolvedValueOnce({ ok: false, error: "busy" });
  await open(a);
  expect(text()).toContain(message("busy"));
  h.native.mockResolvedValueOnce({ ok: false, error: "retry" });
  await press("Try again");
  expect(text()).toContain(message("storage"));
  expect(h.transition).not.toHaveBeenCalled();
  expect(mounted).toEqual([]);
  await press("Try again");
  expect(mounted).toEqual([a.account]);
  expect(actions()).toEqual(["status", "status", "status"]);
});

it("resumes a confirmed Start fresh before choosing a namespace", async () => {
  h.wipe = true;
  await open(a);
  expect(text()).toContain("Resuming wipe");
  expect(actions()).toEqual([]);
  expect(h.transition).not.toHaveBeenCalled();
});

it.each(["/privacy", "/terms", "/grammar"])("preserves the public %s page while status is unresolved", async route => {
  h.route = route;
  h.native.mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(<AccountLocalStateBoundary><p>public document</p></AccountLocalStateBoundary>));
  expect(text()).toContain("public document");
  expect(h.transition).not.toHaveBeenCalled();
});

it("leaves initial sync to SyncBoot and admits an unconfirmed course before a failed pull settles", async () => {
  await open(a);
  expect(h.fullSync).toHaveBeenCalledTimes(1);
  expect(h.admit).not.toHaveBeenCalled();
  await act(async () => h.sync({ status: "error" }));
  expect(h.admit).toHaveBeenCalledWith(accountChanges());
  await act(async () => { fire("focus"); fire("online"); fire("omalang:native-resume"); });
  expect(h.fullSync).toHaveBeenCalledTimes(1);
  await press("Sync now");
  expect(h.fullSync).toHaveBeenCalledTimes(2);
  expect(actions()).not.toContain("resume");
});

it("rechecks the native owner after path loss and never publishes connected on path restoration", async () => {
  await open(a);
  state = offline;
  h.path = "down";
  await act(async () => fire("omalang:installed-path"));
  expect(snapshot().phase).toBe("offline");
  expect(access.isCurrent?.()).toBe(true);
  expect(text()).toContain(message("offline"));
  h.path = "up";
  await act(async () => fire("omalang:installed-path"));
  expect(snapshot().phase).toBe("offline");
  state = a;
  await press("Try again");
  expect(actions()).toEqual(["status", "status", "resume"]);
  expect(h.fullSync).toHaveBeenCalledTimes(2);
  expect(mounted).toEqual([a.account]);
});

it("rejects a stale retry after B replaces A while waiting, including identical masks", async () => {
  await open({ ...a, phase: "offline" });
  const reply = Promise.withResolvers<unknown>();
  h.native.mockReturnValueOnce(reply.promise);
  const old = access;
  await press("Try again");
  await update(b);
  expect(old.isCurrent?.()).toBe(false);
  expect(mounted).toEqual([a.account, b.account]);
  expect(text()).not.toContain(a.device);
  await act(async () => reply.resolve(ok(a)));
  expect(h.fullSync).toHaveBeenCalledTimes(2);
  expect(access.accountId).toBe(b.account);
  expect(invalidated).toEqual([a.account]);
});

it("does not switch local namespaces on generation replacement, and rejects a pending prompt for the old grant", async () => {
  const answers: unknown[] = [];
  h.transition.mockImplementationOnce(async (account, options) => {
    answers.push(await options.prompt!("progress"));
    expect(options.isCurrent?.()).toBe(true);
    setActiveAccountId(account);
  });
  await open(a);
  expect(text()).toContain(a.accountHint);
  await update({ ...a, accountHint: null });
  expect(answers).toEqual([null]);
  expect(mounted).toEqual([a.account]);
  const old = access;
  await update({ ...a, generation: id(15), device: id(16) });
  expect(access).toBe(old);
  expect(old.isCurrent?.()).toBe(true);
  expect(h.transition).toHaveBeenCalledTimes(1);
});

it.each(["progress", "saved"] as const)("asks about %s, records explicit No only, then moves the pinned Settings choice once", async what => {
  h.scan.mockResolvedValue(what);
  const answers: unknown[] = [];
  h.transition.mockImplementationOnce(async (account, options) => {
    answers.push(await options.prompt!(what));
    setActiveAccountId(account);
  });
  await open(a);
  expect(focused?.tagName).toBe("H1");
  expect(text()).toContain(what === "progress" ? "Move this device’s progress to your account?" : "Move what you saved on this device to your account?");
  expect(text()).toContain("Only move progress if you recognise this address and it’s all yours.");
  expect(text()).toContain("Your account: " + a.accountHint);
  expect(text()).not.toContain(a.account);
  expect(mounted).toEqual([]);
  await act(async () => { fire("blur"); fire("popstate"); fire("keydown"); });
  expect(answers).toEqual([]);
  await press("Leave it here");
  expect(answers).toEqual([false]);
  expect(text()).toContain(what === "progress" ? "Progress on this device isn’t in your account." : "Saved items on this device aren’t in your account.");
  const move = Promise.withResolvers<void>();
  h.move.mockReturnValue(move.promise);
  const yes = button("Move it to my account");
  await act(async () => { yes.click(); yes.click(); });
  expect(button("Leave it here").attrs.has("disabled")).toBe(true);
  expect(h.move).toHaveBeenCalledExactlyOnceWith(a.account, expect.any(Function));
  const guard = h.move.mock.calls[0][1] as () => boolean;
  expect(guard()).toBe(true);
  h.scan.mockResolvedValue("none");
  await act(async () => move.resolve());
  expect(h.fullSync).toHaveBeenCalledTimes(2);
  expect(text()).not.toContain("Move it to my account");
  expect(mounted).toEqual([a.account]);
  expect(guard()).toBe(false);
});

it("defers a missing hint, skips reference and legal pages, asks after leaving and keeps the mounted activity hidden and inert", async () => {
  await open(offline);
  expect(h.transition.mock.calls[0][1].offerAnonymousClaim).toBe(false);
  h.scan.mockResolvedValue("saved");
  const answers: unknown[] = [];
  h.offer.mockImplementation(async (_: string, options: AccountLocalStateTransitionOptions) => {
    answers.push(await options.prompt!("saved"));
    h.scan.mockResolvedValue("none");
  });
  await update(a);
  await act(async () => h.written());
  expect(h.offer).not.toHaveBeenCalled();
  await navigate("/privacy");
  await navigate("/grammar");
  await navigate("/settings");
  expect(h.offer).not.toHaveBeenCalled();
  const before = mounted.length;
  await navigate("/lesson");
  expect(h.offer).toHaveBeenCalledTimes(1);
  expect(host.children[0].attrs.has("inert")).toBe(true);
  expect(host.children[0].attrs.has("hidden")).toBe(true);
  expect(focused?.tagName).toBe("H1");
  const pulls = h.fullSync.mock.calls.length;
  await press("Move it to my account");
  expect(answers).toEqual([true]);
  expect(h.fullSync).toHaveBeenCalledTimes(pulls + 1);
  expect(host.children[0].attrs.has("inert")).toBe(false);
  expect(mounted).toHaveLength(before);
});

it.each(["changed", "busy", "unfinished", "storage", "move-failed", "unexpected"] as const)("handles %s during Settings settlement without reusing consent", async code => {
  h.scan.mockResolvedValue("progress");
  h.move.mockRejectedValue(code === "unexpected" ? Error("private") : new InstalledMoveError(code));
  await open(a);
  await press("Move it to my account");
  expect(text()).toContain(message(code === "unexpected" ? "storage" : code));
  expect(text()).not.toContain("private");
  expect(h.move).toHaveBeenCalledTimes(1);
  if (code === "changed") expect(button("Move it to my account")).toBeDefined();
  if (code === "unfinished") expect(text()).toContain("Sign out to finish it here, then connect again.");
  if (code === "move-failed") {
    expect(text()).not.toContain(a.device);
    h.scan.mockResolvedValue("none");
    await press("Try again");
    expect(h.transition).toHaveBeenCalledTimes(2);
  }
});

it.each([b, { ...a, accountHint: "z…@example.test" }, { ...a, device: id(28), generation: id(29) }, denied])(
  "discards a Settings answer when refresh changes the mask or binding %#", async replacement => {
    h.scan.mockResolvedValue("progress");
    await open(a);
    state = replacement;
    await press("Move it to my account");
    expect(h.move).not.toHaveBeenCalled();
    if (replacement.phase === "disconnected") expect(button("Move it to my account")).toBeUndefined();
  });

it("preserves begun recovery, disables No and refuses a late second answer", async () => {
  const answers: unknown[] = [];
  h.transition.mockImplementationOnce(async (account, options) => {
    answers.push(await options.prompt!("saved"));
    answers.push(await options.askAgain!("saved", true));
    setActiveAccountId(account);
  });
  await open(a);
  await press("Move it to my account");
  expect(text()).toContain(message("move-failed"));
  expect(button("Leave it here").attrs.has("disabled")).toBe(true);
  await press("Leave it here");
  expect(answers).toEqual([true]);
  await press("Try again");
  expect(answers).toEqual([true, true]);
});

it("cancels a delayed question with null on a colliding mask and never moves on the next owner's behalf", async () => {
  h.scan.mockResolvedValue("progress");
  const answers: unknown[] = [];
  h.offer.mockImplementation(async (_: string, options: AccountLocalStateTransitionOptions) => {
    answers.push(await options.prompt!("progress"));
  });
  await open(a);
  await navigate("/next");
  const stale = button("Move it to my account").handler();
  await update(b);
  await act(async () => stale());
  expect(answers).toEqual([null]);
  expect(access.accountId).toBe(b.account);
  expect(h.move).not.toHaveBeenCalled();
});

it.each([true, false])("delivers remote-only progress through SyncBoot to a second profile with browser online=%s", async onLine => {
  vi.stubGlobal("navigator", { onLine });
  type Event = import("@/lib/events").WireEvent;
  const event = { id: "A".repeat(26), type: "review", device: "source_one", ts: a.last } as unknown as Event;
  const remote = new Map<string, Event>();
  const received = new Map<string, Event>();
  const second = { ...a, device: id(27), generation: id(26) };
  h.native.mockImplementation(async request => {
    if (request.action === "status") return ok(state);
    if (request.action !== "push" && request.action !== "pull") throw Error("unexpected native action");
    const { account, generation, device } = request;
    const reply = { account, generation, device, last: a.last };
    if (request.action === "push") {
      const before = remote.size;
      for (const e of request.events) remote.set(e.id, e);
      return ok({ ...reply, inserted: remote.size - before });
    }
    const rows = [...remote.values()].map(payload => ({
      id: "1", user_id: account, instance: "omalang", device_id: payload.device, event_ulid: payload.id, payload,
    }));
    return ok({ ...reply, rows, more: false, through: "1" });
  });
  const errors: string[] = [];
  // Stand in only for piece 7's drain, exercising the real page/native
  // request and reply validation and SyncBoot's mount order on both opens.
  h.fullSync.mockImplementation(async () => {
    const owner = bound()!;
    if (getActiveAccountId() !== owner.account || !access.namespaceReady) errors.push("early sync");
    if (owner.device === a.device) {
      const sent = await call({ v: 1, action: "push", ...owner, source: event.device, events: [event] });
      if (!sent.ok) errors.push("send");
    } else {
      const pulled = await call({ v: 1, action: "pull", ...owner, after: "0" });
      if (!pulled.ok) errors.push("receive");
      else for (const row of pulled.value.rows) received.set(row.event_ulid, row.payload);
    }
  });
  await open(a);
  await press("Sync now");
  expect(remote.size).toBe(1);
  await act(async () => root.unmount());
  setActiveAccountId("anonymous");
  root = createRoot(host as unknown as HTMLElement);
  await open(second);
  expect(errors).toEqual([]);
  expect(actions().filter(action => action === "pull")).toHaveLength(1);
  expect([...received.values()]).toEqual([event]);
});

it("after a failed local cancel retries only cancel, never a probe or claim", async () => {
  const wait = approval();
  await open(wait);
  h.native.mockResolvedValueOnce({ ok: false, error: "storage" });
  await press("Cancel");
  expect(text()).toContain(message("storage"));
  await advance(30000);
  state = guest;
  await press("Try again");
  expect(polls()).toEqual([false]);
  expect(actions().filter(action => action === "cancel")).toHaveLength(2);
  expect(button("Connect")).toBeDefined();
});

it("starts exactly once after a successful path check and never sends while down", async () => {
  h.path = "down";
  await open(guest);
  await press("Connect");
  expect(text()).toContain(message("offline"));
  expect(actions()).toEqual(["status"]);
  h.path = "up";
  state = approval();
  await press("Connect");
  expect(actions()).toEqual(["status", "start"]);
});

it("waits for the local transition before starting SyncBoot and discards a late transition for A", async () => {
  const first = Promise.withResolvers<void>();
  let old: (() => boolean) | undefined;
  h.transition.mockImplementationOnce(async (_account, options) => {
    old = options.isCurrent;
    await first.promise;
  });
  await open(a);
  expect(h.fullSync).not.toHaveBeenCalled();
  expect(mounted).toEqual([]);
  await update(b);
  expect(old?.()).toBe(false);
  await act(async () => first.resolve());
  expect(mounted).toEqual([b.account]);
  expect(h.fullSync).toHaveBeenCalledTimes(1);
});

it.each(["busy", "unfinished", "storage"] as const)("keeps %s work intact and allows study without asking", async code => {
  h.scan.mockResolvedValue(code);
  await open(a);
  expect(h.transition.mock.calls[0][1].offerAnonymousClaim).toBe(false);
  expect(text()).toContain(message(code));
  expect(mounted).toEqual([a.account]);
  expect(button("Move it to my account")).toBeUndefined();
  await navigate("/next");
  expect(h.offer).not.toHaveBeenCalled();
  expect(h.move).not.toHaveBeenCalled();
});

it("blocks an owed journal until Try again finishes recovery", async () => {
  h.owed = true;
  h.transition.mockRejectedValueOnce(new InstalledMoveError("storage"));
  await open(offline);
  expect(text()).toContain(message("move-failed"));
  expect(mounted).toEqual([]);
  h.owed = false;
  await press("Try again");
  expect(mounted).toEqual([a.account]);
});

it("does not commit a refreshed automatic answer to a new device with the identical mask", async () => {
  const answers: unknown[] = [];
  h.transition.mockImplementationOnce(async (account, options) => {
    answers.push(await options.prompt!("progress"));
    setActiveAccountId(account);
  });
  await open(a);
  state = { ...a, device: id(45), generation: id(46) };
  await press("Move it to my account");
  expect(answers).toEqual([null]);
  expect(access.accountId).toBe(a.account);
  expect(h.move).not.toHaveBeenCalled();
});

it("rescans after guest writes and refuses an obsolete Settings button across selection replacement", async () => {
  await open(a);
  expect(button("Move it to my account")).toBeUndefined();
  h.scan.mockResolvedValue("progress");
  await act(async () => h.written());
  const stale = button("Move it to my account").handler();
  h.scan.mockResolvedValue("saved");
  await act(async () => h.written());
  await act(async () => stale());
  expect(h.move).not.toHaveBeenCalled();
  expect(text()).toContain("Saved items on this device aren’t in your account.");
});

it("rechecks a fresh 202 after a non-consuming pause, without overlapping claims", async () => {
  const wait = { ...approval(), step: "collection", code: null, remainingMs: 4800 } as const;
  let once = true;
  h.native.mockImplementation(async request => {
    if (request.action === "poll" && request.claim) {
      if (!once) return ok(a);
      once = false;
      state = { ...wait, notice: "paused" };
      return { ok: false, error: "paused" };
    }
    return ok(state);
  });
  await open(wait);
  expect(text()).toContain(message("paused"));
  expect(polls()).toEqual([false, true]);
  state = wait;
  await advance(4800);
  expect(polls()).toEqual([false, true, false, true]);
  expect(mounted).toEqual(["anonymous", a.account]);
});

it("keeps memory-only use visible, then loses the hint on a fresh process and offers Connect", async () => {
  await open({ ...a, store: "memory" });
  expect(text()).toContain(message("memory"));
  await act(async () => root.unmount());
  root = createRoot(host as unknown as HTMLElement);
  await open(guest);
  expect(text()).not.toContain(a.accountHint);
  expect(text()).not.toContain(a.device);
  expect(button("Connect")).toBeDefined();
});

it.each(["settings", "delayed"])("guards an interrupted %s move even if withdrawal invalidated consent during settlement", async kind => {
  h.scan.mockResolvedValue("progress");
  const commit = Promise.withResolvers<void>();
  h.move.mockReturnValue(commit.promise);
  h.offer.mockImplementation(async (_: string, options: AccountLocalStateTransitionOptions) => {
    if (await options.prompt!("progress")) await commit.promise;
  });
  await open(a);
  if (kind === "delayed") await navigate("/next");
  await press("Move it to my account");
  h.owed = true;
  await update(denied);
  await act(async () => commit.reject(new InstalledMoveError("changed")));
  expect(text()).toContain(message("move-failed"));
  expect(text()).not.toContain(a.device);
  expect(h.fullSync).toHaveBeenCalledTimes(1);
  h.owed = false;
  await press("Try again");
  expect(access.accountId).toBe(a.account);
  expect(text()).toContain(message("unavailable"));
});

it("admits a connected local course when the backend cannot even start a first pull", async () => {
  h.available = false;
  await open(a);
  expect(h.admit).toHaveBeenCalledWith(accountChanges());
  expect(h.fullSync).not.toHaveBeenCalled();
  expect(access.isCurrent?.()).toBe(true);
});
