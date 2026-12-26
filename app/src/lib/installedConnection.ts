import { Capacitor, registerPlugin } from "@capacitor/core";
import type { Bound, ErrorCode, Reply, Request, State } from "./installedConnectionTypes";

const cannotSend = "The app couldn’t send this request.";
const copy: Record<ErrorCode, string> = {
  "bad-request": cannotSend,
  method: cannotSend,
  "too-large": cannotSend,
  media: cannotSend,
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

function errorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && Object.hasOwn(copy, value);
}

export function message(code: ErrorCode): string {
  return errorCode(code) ? copy[code] : copy.retry;
}

type Args = { request: Request };
type Plugin = { call(args: Args): Promise<unknown> };
type WebKitHandler = { postMessage(message: unknown): unknown };
type Shell = Window & {
  __OMALANG_INSTALLED_V1__?: boolean;
  __TAURI_INTERNALS__?: { invoke(command: string, args: Args): Promise<unknown> };
  webkit?: {
    messageHandlers?: {
      omalangInstalled?: WebKitHandler;
      omalangPath?: WebKitHandler;
    };
  };
};
type Route = "ios" | "android" | "linux";
let android: Plugin | undefined;

function webkitHandler(name: "omalangInstalled" | "omalangPath"): WebKitHandler | null {
  try {
    if (typeof window === "undefined") return null;
    const handler = (window as Shell).webkit?.messageHandlers?.[name];
    if (handler === null || (typeof handler !== "object" && typeof handler !== "function") ||
        typeof handler.postMessage !== "function") return null;
    return handler;
  } catch {
    return null;
  }
}

function route(): Route | null {
  try {
    if (typeof window === "undefined" || window.top !== window ||
        process.env.NEXT_PUBLIC_POLKU_PRODUCT !== "omalang" ||
        process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT !== "1" ||
        process.env.POLKU_PREVIEW === "1" ||
        process.env.NEXT_PUBLIC_POLKU_PREVIEW_FEATURES === "1" ||
        process.env.NEXT_PUBLIC_OMALANG_SAMPLE === "1" ||
        process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return null;
    const { protocol, hostname, port, username, password } = new URL(window.location.href);
    if (hostname !== "localhost" || port || username || password) return null;
    const native = Capacitor.isNativePlatform();
    const platform = Capacitor.getPlatform();
    if (protocol === "capacitor:" && native && platform === "ios" &&
        webkitHandler("omalangInstalled") !== null) {
      return "ios";
    }
    if (protocol === "https:" && native && platform === "android" &&
        Capacitor.isPluginAvailable("InstalledConnection")) {
      return "android";
    }
    const win = window as Shell;
    if (protocol === "polku:" && !(native && platform === "ios") &&
        win.__OMALANG_INSTALLED_V1__ === true &&
        typeof win.__TAURI_INTERNALS__?.invoke === "function") return "linux";
  } catch {
    // A missing or inaccessible bridge never selects a different transport.
  }
  return null;
}

export function installedPlatform(): "ios" | "android" | "linux" | null {
  return route();
}

export function isInstalled(): boolean {
  return route() !== null;
}

const ZERO = "00000000-0000-0000-0000-000000000000";
const MAX_BYTES = 1048576;
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
type Fields = Record<string, unknown>;

function object(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exact(value: Fields, ...keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// Snapshot plain JSON data before validation. Never execute getters or toJSON,
// silently drop non-wire fields, or let a queued caller mutate validated input.
function ipcCopy(input: unknown): unknown {
  let left = MAX_BYTES;
  function checkString(s: string) {
    left -= s.length;
    if (left < 0 || /[\uD800-\uDFFF]/u.test(s)) throw Error();
  }
  function visit(value: unknown, depth: number): unknown {
    if (--left < 0) throw Error();
    if (typeof value === "string") checkString(value);
    if (value === null || typeof value === "boolean" || typeof value === "string" ||
        (typeof value === "number" && Number.isFinite(value))) return value;
    if (typeof value !== "object" || depth > 24) throw Error();
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw Error();
    const keys = Reflect.ownKeys(value);
    if (keys.length > left || (array && keys.length !== value.length + 1)) throw Error();
    const result: Fields = array ? [] as unknown as Fields : Object.create(null);
    let index = 0;
    for (const key of keys) {
      if (array && key === "length") continue;
      if (typeof key !== "string" || (array && key !== String(index++))) throw Error();
      if (!array) checkString(key);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) throw Error();
      result[key] = visit(descriptor.value, depth + 1);
    }
    return result;
  }
  const value = visit(input, 1);
  if (bytes(value) > MAX_BYTES) throw Error();
  return value;
}

function uuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
}

function time(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d\d-\d\dT[0-9]{2}:[0-9]{2}:[0-9]{2}\.\d{3}Z$/.test(v) &&
    Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
}

function count(v: unknown, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
}

function cursor(v: unknown): v is string {
  return typeof v === "string" && /^(0|[1-9]\d{0,18})$/.test(v) &&
    (v.length < 19 || v <= "9223372036854775807");
}

function source(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
}

function event(v: unknown, device: string): v is Fields & { id: string } {
  return object(v) && v.device === device && typeof v.id === "string" &&
    /^[0-9A-HJKMNP-TV-Z]{26}$/.test(v.id) && bytes(v) <= 8192;
}

function hint(v: unknown): boolean {
  if (v === null) return true;
  if (typeof v !== "string" || encoder.encode(v).length > 259) return false;
  const parts = /^(…|[!-?A-~]…[!-?A-~]?)@([a-z0-9.-]+)$/.exec(v);
  if (!parts) return false;
  const [, local, domain] = parts;
  const shortestInput = local.length === 3 ? 4 : local.length;
  return domain.length <= 253 && shortestInput + 1 + domain.length <= 254 &&
    domain.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function requestValid(r: unknown): r is Request {
  if (!object(r) || r.v !== 1) return false;
  if (r.action === "status") return exact(r, "v", "action");
  if (!uuid(r.generation)) return false;
  const fields = ["v", "action", "generation"];
  switch (r.action) {
    case "start": case "cancel": case "signOut": case "exclusive":
      return exact(r, ...fields);
    case "poll":
      return exact(r, ...fields, "claim") && typeof r.claim === "boolean";
    case "push": case "pull": case "resume":
      if (!uuid(r.account) || !uuid(r.device)) return false;
      fields.push("account", "device");
      if (r.action === "resume") return exact(r, ...fields);
      if (r.action === "pull") return exact(r, ...fields, "after") && cursor(r.after);
      if (!exact(r, ...fields, "source", "events") || !source(r.source) ||
          !Array.isArray(r.events) || !r.events.length || r.events.length > 100 ||
          bytes(r.events) > 786432) return false;
      const ids = new Set<string>();
      for (const item of r.events) {
        if (!event(item, r.source) || ids.has(item.id)) return false;
        ids.add(item.id);
      }
      return true;
    default: return false;
  }
}

const stateKeys = [
  "phase", "account", "accountHint", "device", "generation", "store",
  "last", "code", "step", "expires", "remainingMs", "notice",
] as const;

function stateValid(s: unknown): s is State {
  if (!object(s) || !exact(s, ...stateKeys) || !uuid(s.generation) || s.generation === ZERO ||
      (s.store !== "system" && s.store !== "memory") ||
      (s.notice !== null && !errorCode(s.notice))) return false;
  const anonymous = s.account === null && s.accountHint === null && s.device === null && s.last === null;
  if (s.phase === "pending") {
    if (!anonymous || !time(s.expires) ||
        (s.notice !== null && s.notice !== "offline" && s.notice !== "paused" && s.notice !== "retry")) return false;
    if (s.step === "approval") {
      return typeof s.code === "string" && /^[0-9A-HJKMNP-TV-Z]{8}$/.test(s.code) &&
        count(s.remainingMs, 1800000);
    }
    return s.step === "collection" && s.code === null && count(s.remainingMs, 600000);
  }
  if (s.step !== null || s.expires !== null || s.remainingMs !== null || s.code !== null) return false;
  if (s.phase === "guest" || s.phase === "locked") return anonymous;
  if (!uuid(s.account) || !uuid(s.device) || !time(s.last)) return false;
  if (s.phase === "disconnected") return s.accountHint === null;
  return (s.phase === "connected" || s.phase === "offline") && hint(s.accountHint);
}

function matches(value: Fields | State, b: Bound): boolean {
  return value.account === b.account && value.device === b.device && value.generation === b.generation;
}

function pullValid(v: Fields, r: Extract<Request, { action: "pull" }>): boolean {
  if (!exact(v, "account", "device", "generation", "rows", "through", "more", "last") ||
      !cursor(v.through) || typeof v.more !== "boolean" || !Array.isArray(v.rows) ||
      v.rows.length > 100 || BigInt(v.through) < BigInt(r.after) ||
      (v.more && v.through === r.after)) return false;
  let previous = r.after;
  for (const row of v.rows) {
    if (!object(row) || !exact(row, "id", "user_id", "instance", "device_id", "event_ulid", "payload") ||
        row.user_id !== r.account || row.instance !== "omalang" || !source(row.device_id) ||
        !event(row.payload, row.device_id) || row.payload.id !== row.event_ulid ||
        !cursor(row.id) || BigInt(row.id) <= BigInt(previous) || BigInt(row.id) > BigInt(v.through)) return false;
    previous = row.id;
  }
  return true;
}

function successValid(v: unknown, r: Request): boolean {
  switch (r.action) {
    case "exclusive": return object(v) && exact(v, "held") && typeof v.held === "boolean";
    case "push": case "pull":
      if (!object(v) || !matches(v, r) || !time(v.last)) return false;
      return r.action === "pull" ? pullValid(v, r) :
        exact(v, "account", "device", "generation", "inserted", "last") && count(v.inserted, r.events.length);
    case "status": return stateValid(v);
    case "resume":
      return stateValid(v) && matches(v, r) && (v.phase === "connected" || v.phase === "offline");
    case "cancel": case "signOut":
      return stateValid(v) && v.phase === "guest" && v.generation !== r.generation;
    case "start":
      return stateValid(v) && v.phase === "pending" && v.step === "approval" && v.generation !== r.generation;
    case "poll":
      return stateValid(v) && (v.phase === "pending" ? v.generation === r.generation :
        r.claim && v.phase === "connected" && v.generation !== r.generation);
  }
}

function replyValid(v: unknown, r: Request): v is Reply {
  if (!object(v)) return false;
  if (v.ok === true) return exact(v, "ok", "value") && successValid(v.value, r);
  if (v.ok !== false || !errorCode(v.error)) return false;
  switch (v.error) {
    case "budget":
      return (r.action === "push" || r.action === "pull") && exact(v, "ok", "error", "serverNow", "resetAt") &&
        time(v.serverNow) && time(v.resetAt) && v.resetAt > v.serverNow;
    case "unsupported": case "invalid-event":
      return r.action === "push" && exact(v, "ok", "error", "index") && count(v.index, r.events.length - 1);
    default: return exact(v, "ok", "error");
  }
}

const inert: State = Object.freeze({
  phase: "guest", generation: ZERO, store: "memory", account: null, device: null, accountHint: null,
  last: null, code: null, step: null, expires: null, remainingMs: null, notice: null,
});
const changed = Object.freeze({ ok: false, error: "changed" } as const);
const forbidden = Object.freeze({ ok: false, error: "forbidden" } as const);
const retry = Object.freeze({ ok: false, error: "retry" } as const);
const listeners = new Set<() => void>();
let state: State = inert;
let page: Document | undefined;
let shell: Window | undefined;
let transport: ReturnType<typeof route> = null;

function samePage(): boolean {
  return typeof window !== "undefined" && shell === window && page === window.document &&
    transport !== null && route() === transport;
}

export function snapshot(): State {
  return samePage() ? state : inert;
}

export function subscribe(fn: () => void): () => void {
  const listener = () => fn();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: State) {
  if (stateKeys.every(key => state[key] === next[key])) return;
  state = Object.freeze(next);
  for (const listener of listeners) listener();
}

// Epoch fences changes of authority. The sequence orders concurrent state
// reads within one epoch without interrupting a drain on ordinary renewal.
let epoch = 0;
let sequence = 0;
let published = 0;
let lastStatusFailure = 0;
let barred: string | null = null;
let confirmed: string | null = null;
const retired = new Set<string>();

export function bound(): Bound | null {
  const { account, device, generation } = snapshot();
  return account && device && generation !== barred ? { account, device, generation } : null;
}

export function current(b: Bound): boolean {
  const active = bound();
  return active !== null && matches(active, b);
}

function forgetHint() {
  if (state.accountHint !== null) publish({ ...state, accountHint: null });
}

function visibility() {
  confirmed = null;
  if (samePage() && page?.visibilityState === "visible") {
    void refresh().catch(() => { /* An unsuccessful status already suppressed consent. */ });
  }
}

function attach(kind: NonNullable<ReturnType<typeof route>>) {
  if (shell === window && page === window.document && kind === transport) return;
  page?.removeEventListener("visibilitychange", visibility);
  ++epoch;
  shell = window;
  page = window.document;
  transport = kind;
  state = inert;
  retired.clear();
  barred = confirmed = null;
  page?.addEventListener("visibilitychange", visibility);
}

function active(s: State): s is Extract<State, { phase: "connected" | "offline" }> {
  return s.phase === "connected" || s.phase === "offline";
}

function accept(next: State, order: number): Reply<"status"> {
  if (order < published || retired.has(next.generation) || next.generation === barred) return changed;
  if (next.generation !== state.generation) {
    retired.add(state.generation);
    ++epoch;
    confirmed = barred = null;
  } else {
    if (next.account !== state.account || next.device !== state.device ||
        (next.phase !== state.phase && !(active(next) && active(state))) ||
        (state.step === "collection" && next.step === "approval")) return changed;
  }
  published = order;
  if (next.step !== "collection") confirmed = null;
  publish(next);
  return { ok: true, value: state };
}

function invoke<R extends Request>(request: R): Promise<Reply<R["action"]>>;
async function invoke(request: Request): Promise<Reply> {
  try {
    let raw: unknown;
    if (transport === "android") {
      android ??= registerPlugin<Plugin>("InstalledConnection");
      raw = await android.call({ request });
    } else if (transport === "ios") {
      const handler = webkitHandler("omalangInstalled");
      if (!handler) return retry;
      raw = await handler.postMessage({ request });
    } else if (transport === "linux") {
      const tauri = (window as Shell).__TAURI_INTERNALS__;
      if (typeof tauri?.invoke !== "function") return retry;
      raw = await tauri.invoke("installed_call", { request });
    } else {
      return retry;
    }
    const result = ipcCopy(raw);
    if (replyValid(result, request)) return result;
  } catch {
    // Bridge exceptions and malformed data never escape to the page.
  }
  return retry;
}

async function status(last?: string): Promise<Reply<"status">> {
  const ticket = epoch;
  const order = ++sequence;
  const result = await invoke({ v: 1, action: "status" });
  if (ticket !== epoch || !samePage()) return changed;
  if (order < published) {
    // A newer verified read/renewal already satisfied a receipt's status
    // check. Keep its hint and phase, never publish the older answer.
    if (last && lastStatusFailure < published && result.ok && active(state) &&
        active(result.value) && matches(result.value, state)) return { ok: true, value: state };
    return changed;
  }
  if (!result.ok) {
    lastStatusFailure = published = order;
    forgetHint();
    return result;
  }
  const next = result.value;
  // A receipt can advance last use only for the still-current owner.
  if (last && next.generation === state.generation && active(next) && last > next.last) {
    return accept({ ...next, last }, order);
  }
  return accept(next, order);
}

type Operation = Exclude<Request, { action: "status" }>;

function refusal(r: Operation): Reply | null {
  if (state === inert || r.generation !== state.generation ||
      ("account" in r && !matches(state, r))) return changed;
  if (r.action === "signOut") return null;
  if (barred !== null) return changed;
  switch (r.action) {
    case "exclusive": return null;
    case "start": return state.phase === "guest" ? null : forbidden;
    case "cancel": return state.phase === "pending" ? null : forbidden;
    case "poll":
      return state.phase === "pending" && (!r.claim || confirmed === r.generation) ? null : forbidden;
    default: return active(state) ? null : forbidden;
  }
}

async function perform(r: Operation): Promise<Reply> {
  const ticket = epoch;
  const order = ++sequence;
  if (r.action === "poll") confirmed = null;
  const result = await invoke(r);
  if (!samePage()) return changed;
  if (ticket !== epoch) {
    // Status can observe this very start or claim before its reply arrives.
    // Reuse that single transition, never cross another change or a fence.
    if (ticket + 1 === epoch && (r.action === "start" || (r.action === "poll" && r.claim)) &&
        result.ok && "phase" in result.value && state.generation !== r.generation &&
        state.generation === result.value.generation && state.account === result.value.account &&
        state.device === result.value.device && successValid(state, r)) {
      return { ok: true, value: state };
    }
    return changed;
  }
  if (!result.ok) {
    // A definitive loss of authority must outlive a broken status read.
    if ("account" in r && (result.error === "unavailable" || result.error === "proof-failed")) {
      ++epoch;
      barred = r.generation;
      forgetHint();
    }
    const beforeRefresh = epoch;
    const refreshed = await status();
    return !refreshed.ok && beforeRefresh !== epoch ? changed : result;
  }
  switch (r.action) {
    case "exclusive": return result;
    case "push": case "pull": {
      if (!("last" in result.value) || !result.value.last) return retry;
      const refreshed = await status(result.value.last);
      if (ticket !== epoch || !current(r) || !active(state)) return changed;
      return refreshed.ok ? result : refreshed;
    }
    default: {
      const next = result.value;
      if (!("phase" in next)) return retry;
      // An intervening read cannot supersede a successful lifecycle change.
      // For renewal the generation stays fixed, so read the current phase,
      // hint and last use once instead of replaying a possibly older snapshot.
      if (order < published && r.action === "resume") {
        const latest = await status();
        if (ticket !== epoch || !samePage()) return changed;
        return latest.ok && !successValid(latest.value, r) ? changed : latest;
      }
      const accepted = accept(next, order < published ? ++sequence : order);
      if (accepted.ok && r.action === "poll" && !r.claim && next.step === "collection" && !next.notice) {
        confirmed = next.generation;
      }
      return accepted;
    }
  }
}

let lifecycle: Promise<void> | undefined;
let polling = false;
let fence: "signOut" | "cancel" | undefined;

// Normal lifecycle work runs in order. Cancellation and sign-out must reach
// the native fence immediately, even when a pending claim has not returned.
async function dispatch(request: Request): Promise<Reply> {
  const kind = route();
  if (!kind) return forbidden;
  attach(kind);
  let input: unknown;
  try {
    input = ipcCopy(request);
  } catch {
    return { ok: false, error: "bad-request" };
  }
  if (!requestValid(input)) return { ok: false, error: "bad-request" };
  const r = input;
  if (fence && (fence === "signOut" || r.action !== "signOut")) return changed;
  if (r.action === "status") return status();
  const rejected = refusal(r);
  if (rejected) return rejected;
  if (r.action === "push" || r.action === "pull" || r.action === "exclusive") return perform(r);
  if (r.action === "signOut" || r.action === "cancel") {
    ++epoch;
    confirmed = null;
    fence = r.action;
    if (r.action === "signOut") {
      barred = r.generation;
      forgetHint();
    }
    try {
      return await perform(r);
    } finally {
      if (fence === r.action) fence = undefined;
    }
  }
  if (r.action === "poll" && polling) return { ok: false, error: "busy" };
  if (r.action === "poll") polling = true;
  const ticket = epoch;
  const previous = lifecycle;
  const run = async () => {
    if (previous) await previous;
    if (ticket !== epoch || !samePage()) return changed;
    const stale = refusal(r);
    if (stale) return stale;
    if (r.action === "start") ++epoch;
    return perform(r);
  };
  const result = run();
  const done = result.then(() => {}, () => {});
  lifecycle = done;
  try {
    return await result;
  } finally {
    if (r.action === "poll") polling = false;
    if (lifecycle === done) lifecycle = undefined;
  }
}

export function call<R extends Request>(request: R): Promise<Reply<R["action"]>> {
  return dispatch(request) as Promise<Reply<R["action"]>>;
}

export async function refresh(): Promise<State> {
  if (!isInstalled()) return inert;
  const result = await call({ v: 1, action: "status" });
  if (!result.ok) throw Object.assign(new Error("storage"), { code: "storage" });
  return result.value;
}
