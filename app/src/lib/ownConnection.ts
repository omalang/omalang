import { Capacitor, registerPlugin } from "@capacitor/core";
import type { PersonalPort, LocalSnapshot } from "./installedIdentity";
import type { Row } from "./installedConnectionTypes";
import type { WireEvent } from "./events";
import { accountChanges, canonicalOwnOrigin, getActiveAccountId, ownId } from "./localNamespace";

const copy = {
  settings: "Use the Project URL and Publishable key.",
  installation: "Check the installation and try again.",
  app: "Update the app",
  database: "Update the database",
  session: "Sign in again to sync",
  memory: "This device will need approval again after a restart.",
  locked: "Unlock the system key store or connect again.",
  lost: "Connect this device again.",
  storage: "Could not save this account.",
  denial: "Could not sign out. Try again.",
  different: "Sign out before switching accounts.",
  changed: "The account changed. Try again.",
  busy: "Close the other app window and try again.",
  offline: "Saved on this device",
  invalid: "Some progress couldn’t sync. It’s saved here.",
  retry: "Sync couldn’t connect. Try again later.",
} as const;
type Code = keyof typeof copy;
export class OwnError extends Error {
  readonly code: Code;
  readonly index?: number;
  constructor(code: Code, index?: number) {
    super(copy[code]);
    this.code = code;
    this.index = index;
  }
}
function fail(code: Code): never { throw new OwnError(code); }
export function ownMessage(error: unknown): string {
  return error instanceof OwnError ? copy[error.code] : copy.retry;
}

export type OwnState = LocalSnapshot<"own"> & Readonly<{
  origin: string | null;
  userId: string | null;
  texts: boolean;
  notice: string | null;
}>;
type Gate = "cold" | "ready" | "changing" | "denial" | "storage";
type Fields = Record<string, unknown>;
type Args = { request: Fields };
type Plugin = { call(args: Args): Promise<unknown> };
type Shell = Window & {
  __OMALANG_INSTALLED_V1__?: boolean;
  __TAURI_INTERNALS__?: { invoke(command: string, args: Args): Promise<unknown> };
};
type Route = "desktop" | "android" | "blocked";
let android: Plugin | undefined;

function route(): Route | null {
  if (typeof window === "undefined" || process.env.NEXT_PUBLIC_POLKU_PRODUCT !== "omalang" ||
      process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT !== "1" || process.env.POLKU_PREVIEW === "1" ||
      process.env.NEXT_PUBLIC_POLKU_PREVIEW_FEATURES === "1" || process.env.NEXT_PUBLIC_OMALANG_SAMPLE === "1" ||
      process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return null;
  try {
    const win = window as Shell;
    if (win.top !== win) return null;
    const { protocol, hostname, port, username, password } = new URL(win.location.href);
    if (port || username || password) return null;
    const marker = Object.getOwnPropertyDescriptor(win, "__OMALANG_OWN_V1__");
    const mobile = Capacitor.isNativePlatform();
    // isPluginAvailable alone also accepts a JS implementation. Require
    // Capacitor's native registration in the package's plugin headers.
    const headers = (Capacitor as { PluginHeaders?: { name: string }[] }).PluginHeaders;
    const plugin = mobile && Capacitor.getPlatform() === "android" &&
      headers?.some(h => h.name === "OwnSync");
    if (plugin && protocol === "https:" && hostname === "localhost") {
      return !marker && !win.__OMALANG_INSTALLED_V1__ && !headers?.some(h => h.name === "InstalledConnection") &&
        !Capacitor.isPluginAvailable("InstalledConnection") &&
        Capacitor.isPluginAvailable("OwnSync") ? "android" : "blocked";
    }
    if (!marker || !((protocol === "polku:" && hostname === "localhost") ||
        (protocol === "https:" && hostname === "polku.localhost"))) return null;
    return !mobile && marker.value === true && !marker.configurable && !marker.writable &&
      !win.__OMALANG_INSTALLED_V1__ && typeof win.__TAURI_INTERNALS__?.invoke === "function" ? "desktop" : "blocked";
  } catch {
    return null;
  }
}

const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const object = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Fields, ...keys: string[]) =>
  keys.length === Object.keys(v).length && keys.every(k => Object.hasOwn(v, k));
const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const uuid = (v: unknown): v is string => typeof v === "string" &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v) && v !== "00000000-0000-0000-0000-000000000000";
const keyValid = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 256 && /^sb_publishable_[A-Za-z0-9_-]+$/.test(v);
const emailValid = (v: unknown): v is string => typeof v === "string" && v.length <= 254 &&
  /^[!-?A-~]+@[A-Za-z0-9.-]+$/.test(v) && canonicalOwnOrigin("https://" + v.split("@")[1]) !== null;
const small = 64 * 1024;
const progress = 8 * 1024 * 1024;
const texts = 3 * 1024 * 1024;

// Snapshot plain JSON before any await. Reject accessors, sparse arrays,
// hidden properties and non-wire data instead of invoking a serializer on them.
function wire(input: unknown, cap: number): unknown {
  let left = cap;
  function visit(v: unknown, depth: number): unknown {
    if (--left < 0 || depth > 24) fail("invalid");
    if (typeof v === "string") {
      if ((left -= v.length) < 0 || /[\uD800-\uDFFF]/u.test(v)) fail("invalid");
      return v;
    }
    if (v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return v;
    if (typeof v !== "object") fail("invalid");
    const array = Array.isArray(v);
    const proto = Object.getPrototypeOf(v);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) fail("invalid");
    const out: Fields = array ? [] as unknown as Fields : Object.create(null);
    const keys = Reflect.ownKeys(v);
    if (keys.length > left || (array && keys.length !== v.length + 1)) fail("invalid");
    let i = 0;
    for (const k of keys) {
      if (array && k === "length") continue;
      if (typeof k !== "string" || (array && k !== String(i++))) fail("invalid");
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (!d?.enumerable || !("value" in d)) fail("invalid");
      if (!array) visit(k, depth + 1);
      out[k] = visit(d.value, depth + 1);
    }
    return out;
  }
  try {
    const value = visit(input, 0);
    if (size(value) > cap) fail("invalid");
    return value;
  } catch { fail("invalid"); }
}

type Boundary = { mask(): void; quiesce(): Promise<void> };
type Session = {
  shell: Window; doc: Document; route: Route; port: PersonalPort;
  gate: Gate; state: OwnState | null; key: string | null; texts?: boolean;
  listeners: Set<() => void>; boundary?: Boundary; retired: Set<string>; epoch: number;
  reading?: Promise<OwnState>; writing?: number; bindings: WeakSet<OwnBinding>;
};
let selected: Session | undefined;

function session(): Session | null {
  if (typeof window === "undefined") return null;
  if (selected && selected.shell === window && selected.doc === window.document) return selected;
  const kind = route();
  if (!kind) return null;
  const s: Session = {
    shell: window, doc: window.document, route: kind, gate: "cold", state: null, key: null,
    listeners: new Set(), retired: new Set(), bindings: new WeakSet(), epoch: 0,
    port: Object.freeze({
      snapshot: () => live(s, s.epoch) && s.gate === "ready" ? s.state : null,
      subscribe(fn: () => void) { s.listeners.add(fn); return () => { s.listeners.delete(fn); }; },
      status: () => refresh(s),
      exclusive: async (generation: string) => {
        const state = ready(s);
        if (state.generation !== generation) fail("changed");
        const result = await invoke(s, s.epoch, { action: "exclusive", generation });
        return ready(s) === state && object(result) && exact(result, "held") && result.held === true;
      },
      signOut: (generation: string) => signOut(ready(s, generation)),
    }),
  };
  selected = s;
  return s;
}

export function personalPort(): PersonalPort | null { return session()?.port ?? null; }
export function ownSnapshot(): OwnState | null {
  const s = session();
  return s?.gate === "ready" ? s.state : null;
}
// Private children must unmount while the outgoing local snapshot can still
// answer synchronous Settings reads. Ordinary subscribers see the fence next.
export function mountOwnBoundary(boundary: Boundary) {
  const s = requireSession();
  if (s.boundary) fail("busy");
  s.boundary = boundary;
  return () => {
    if (s.boundary !== boundary) return;
    s.boundary = undefined;
    if (s.gate === "changing" || s.writing !== undefined) mask(s, "denial");
  };
}
export function ownGate(): Gate { return session()?.gate ?? "cold"; }
function requireSession() { return session() ?? fail("changed"); }
function live(s: Session, ticket: number) {
  return s === selected && typeof window !== "undefined" && s.shell === window && s.doc === window.document &&
    ticket === s.epoch;
}
function check(s: Session, ticket: number) {
  if (!live(s, ticket) || s.route === "blocked" || s.route !== route()) fail("changed");
}
function ready(s: Session, generation?: string) {
  check(s, s.epoch);
  if (!s.state || s.gate !== "ready" || (generation !== undefined && s.state.generation !== generation)) fail("changed");
  return s.state;
}
function notify(s: Session) {
  for (const fn of s.listeners) fn();
}
function mask(s: Session, gate: Exclude<Gate, "ready" | "cold">) {
  if (s.gate === "ready") s.boundary?.mask();
  s.gate = gate;
  s.epoch++;
  s.reading = undefined;
  s.writing = undefined;
  notify(s);
}

// Only a mounted boundary can drain sync. A pending drain leaves the gate
// closed. A failure must never fall through to native writes or reconciliation.
async function quiet(s: Session, ticket: number) {
  const boundary = s.boundary;
  const change = accountChanges();
  try {
    check(s, ticket);
    if (!boundary) fail("denial");
    await boundary.quiesce();
    check(s, ticket);
    if (s.boundary !== boundary || accountChanges() !== change) fail("changed");
  } catch {
    if (!live(s, ticket)) fail("changed");
    mask(s, "denial");
    fail("denial");
  }
}

// The only native envelope. A data reply carries the same generation and
// Auth UUID even for empty pages. No user-supplied transport fields.
async function invoke(s: Session, ticket: number, fields: Fields, cap = small): Promise<unknown> {
  const request = wire({ v: 1, ...fields }, cap) as Fields;
  const change = accountChanges();
  check(s, ticket);
  let reply: unknown;
  try {
    const pending = s.route === "android"
      ? (android ??= registerPlugin<Plugin>("OwnSync")).call({ request })
      : (s.shell as Shell).__TAURI_INTERNALS__!.invoke("own_call", { request });
    reply = wire(await pending, cap);
  } catch {
    check(s, ticket);
    fail("retry");
  }
  check(s, ticket);
  if (change !== accountChanges()) fail("changed");
  if (!object(reply)) fail("retry");
  if (reply.ok === true && exact(reply, "ok", "value")) return reply.value;
  if (reply.ok === false && typeof reply.error === "string" && Object.hasOwn(copy, reply.error)) {
    if (exact(reply, "ok", "error")) fail(reply.error as Code);
    if (fields.action === "ingest_events_v1" && reply.error === "invalid" && Array.isArray(fields.events) &&
        exact(reply, "ok", "error", "index") && integer(reply.index, 0, fields.events.length - 1)) {
      throw new OwnError("invalid", reply.index);
    }
  }
  fail("retry");
}

type Status = { state: OwnState; key: string | null };
function decode(s: Session, raw: unknown): Status {
  if (!object(raw) || !exact(raw, "generation", "phase", "origin", "publicKey", "userId", "device",
    "email", "texts", "held", "notice")) fail("storage");
  const { generation, phase, origin, publicKey, userId, device, email, texts, notice } = raw;
  if (raw.held !== true || !uuid(generation) || s.retired.has(generation) || typeof texts !== "boolean" ||
      (s.texts !== undefined && s.texts !== texts)) fail("storage");
  if (origin === null) {
    if (publicKey !== null) fail("storage");
  } else if (typeof origin !== "string" || canonicalOwnOrigin(origin) !== origin || !keyValid(publicKey)) {
    fail("storage");
  }
  if (notice !== null && notice !== "memory" && notice !== "locked" && notice !== "lost" &&
      notice !== "session" && notice !== "offline") fail("storage");
  if (phase !== "guest" && phase !== "connected" && phase !== "offline" && phase !== "disconnected") fail("storage");
  if (phase === "guest" ? userId !== null || device !== null || email !== null :
    !origin || !uuid(userId) || !uuid(device) || (email !== null && !emailValid(email))) fail("storage");
  const owner = phase === "guest" ? null : Object.freeze({ kind: "own" as const, generation,
    account: ownId(origin as string, userId as string), device: device as string });
  const state: OwnState = Object.freeze({ kind: "own", generation, phase, origin, texts, owner,
    userId: userId as string | null, hint: phase === "disconnected" ? null : email as string | null,
    notice: phase === "disconnected" ? copy.session : notice && copy[notice] });
  return { state, key: publicKey as string | null };
}
function commit(s: Session, next: Status): OwnState {
  const old = s.state;
  if (old && old.generation !== next.state.generation) s.retired.add(old.generation);
  s.texts = next.state.texts;
  s.key = next.key;
  s.gate = "ready";
  s.state = next.state;
  s.writing = undefined;
  notify(s);
  return next.state;
}

async function read(s: Session, ticket: number) {
  const raw = await invoke(s, ticket, { action: "status" });
  check(s, ticket);
  return decode(s, raw);
}
async function refresh(s: Session): Promise<OwnState> {
  if (s.gate === "denial" || s.gate === "changing" || s.writing !== undefined) fail("changed");
  if (s.reading) return s.reading;
  const ticket = s.epoch;
  const task = async () => {
    try {
      const next = await read(s, ticket);
      check(s, ticket);
      const old = s.state;
      const state = next.state;
      // Status can restore at boot or update credentials, never hand over
      // between accounts. Only the fenced operations below can do that.
      if (old && (old.owner?.account !== state.owner?.account || old.origin !== state.origin ||
          (old.generation === state.generation && (old.owner?.device !== state.owner?.device ||
            s.key !== next.key || (old.phase === "disconnected") !== (state.phase === "disconnected"))) ||
          (s.key !== next.key && state.owner && state.phase !== "disconnected"))) fail("storage");
      if (old && s.gate === "ready" && JSON.stringify(old) === JSON.stringify(state)) return old;
      return commit(s, next);
    } catch {
      if (!live(s, ticket)) fail("changed");
      mask(s, "storage");
      fail("storage");
    }
  };
  const pending = task();
  s.reading = pending;
  try { return await pending; } finally { if (s.reading === pending) s.reading = undefined; }
}
export async function status() { return refresh(requireSession()); }

// Every signOut, including an already erased guest on Start fresh recovery,
// must cancel pending native work, commit erasure and return a NEW generation.
async function erase(s: Session, ticket: number, generation?: string) {
  const previous = generation ? { state: s.state!, key: s.key } : await read(s, ticket);
  const before = previous.state.generation;
  check(s, ticket);
  const raw = await invoke(s, ticket, { action: "signOut", generation: before });
  check(s, ticket);
  const next = decode(s, raw);
  if (next.state.phase !== "guest" || next.state.generation === before ||
      next.state.origin !== previous.state.origin || next.key !== previous.key) fail("denial");
  return next;
}
export async function signOut(shown?: OwnState): Promise<OwnState> {
  const s = requireSession();
  if (shown ? s.gate !== "ready" || s.state !== shown : s.gate === "ready") fail("changed");
  if (s.gate === "changing") fail("changed");
  const generation = s.gate === "ready" ? s.state?.generation : undefined;
  mask(s, "changing");
  const ticket = s.epoch;
  await quiet(s, ticket);
  try {
    check(s, ticket);
    const guest = await erase(s, ticket, generation);
    check(s, ticket);
    return commit(s, guest);
  } catch {
    if (!live(s, ticket)) fail("changed");
    mask(s, "denial");
    fail("denial");
  }
}

export async function version(shown: OwnState): Promise<number> {
  const s = requireSession();
  return checkVersion(s, shown, () => ready(s) === shown);
}

async function checkVersion(s: Session, shown: OwnState, current: () => boolean): Promise<number> {
  const ticket = s.epoch;
  if (!current() || !shown.origin) fail("changed");
  let reply: unknown;
  try { reply = await invoke(s, ticket, { action: "version", generation: shown.generation }); }
  catch {
    check(s, ticket);
    if (!current()) fail("changed");
    fail("installation");
  }
  check(s, ticket);
  if (!current()) fail("changed");
  if (!object(reply) || !exact(reply, "generation", "version", "min_protocol", "max_protocol") ||
      reply.generation !== shown.generation || !integer(reply.version, 1, 2147483647) ||
      !integer(reply.min_protocol, 0, 2147483647) || !integer(reply.max_protocol, reply.min_protocol, 2147483647)) {
    fail("installation");
  }
  if (reply.min_protocol > 1) fail("app");
  if (reply.max_protocol < 1) fail("database");
  return reply.version;
}

function begin(s: Session, shown: OwnState) {
  if (ready(s) !== shown || s.writing !== undefined) fail("changed");
  s.reading = undefined;
  s.writing = ++s.epoch;
  return s.epoch;
}

export async function configure(shown: OwnState, address: string, publicKey: string,
  confirmSwitch?: (origin: string) => Promise<boolean>): Promise<OwnState> {
  const origin = canonicalOwnOrigin(address);
  if (!origin || !keyValid(publicKey)) fail("settings");
  const s = requireSession();
  if (ready(s) !== shown) fail("changed");
  const switching = !!shown.owner && shown.origin !== origin;
  const change = accountChanges();
  if (switching && (!confirmSwitch || await confirmSwitch(origin) !== true)) fail("different");
  if (change !== accountChanges()) fail("changed");
  let ticket = begin(s, shown);
  let base = shown;
  if (shown.origin !== origin) {
    mask(s, "changing");
    ticket = s.epoch;
    await quiet(s, ticket);
    check(s, ticket);
  }
  if (switching) {
    try {
      const guest = await erase(s, ticket, shown.generation);
      check(s, ticket);
      base = guest.state;
      s.retired.add(shown.generation);
      s.state = base;
    } catch {
      if (!live(s, ticket)) fail("changed");
      mask(s, "denial");
      fail("denial");
    }
  }
  try {
    // Native confirms the exact origin, then stores the public pair atomically.
    const raw = await invoke(s, ticket, { action: "configure", generation: base.generation, origin, publicKey });
    check(s, ticket);
    const next = decode(s, raw);
    if (next.key !== publicKey || next.state.origin !== origin || next.state.userId !== base.userId ||
        (base.owner && publicKey === s.key && next.state.phase !== base.phase) ||
        (next.state.generation === base.generation && (base.origin !== origin || publicKey !== s.key)) ||
        (base.owner && publicKey !== s.key && next.state.phase !== "disconnected")) fail("storage");
    return commit(s, next);
  } catch (error) {
    if (!live(s, ticket)) fail("changed");
    // A lost Save reply may already have invalidated the old credentials.
    // Reconcile from local status before making another request.
    try {
      const current = await read(s, ticket);
      check(s, ticket);
      const originalPair = current.state.origin === base.origin && current.key === s.key;
      const savedPair = current.state.origin === origin && current.key === publicKey;
      if (current.state.userId !== base.userId || (!originalPair && !savedPair) ||
          (current.key !== s.key && base.owner && current.state.phase !== "disconnected") ||
          ((current.key !== s.key || current.state.origin !== base.origin) &&
            current.state.generation === base.generation)) fail("storage");
      commit(s, current);
    } catch {
      if (!live(s, ticket)) fail("changed");
      mask(s, "storage");
    }
    throw error;
  } finally { if (s.writing === ticket) s.writing = undefined; }
}

// Native must reject a different UUID without changing the saved owner.
// A deliberate switch first signs out, then requires a new password entry.
export async function signIn(shown: OwnState, email: string, password: string): Promise<OwnState> {
  if (!emailValid(email) || typeof password !== "string" || !password ||
      password.length > small || /[\uD800-\uDFFF]/u.test(password)) fail("invalid");
  const s = requireSession();
  if (shown.hint && shown.hint.toLowerCase() !== email.toLowerCase()) fail("different");
  let ticket = begin(s, shown);
  try {
    await version(shown);
    check(s, ticket);
    if (ready(s) !== shown) fail("changed");
    if (!shown.owner) {
      mask(s, "changing");
      ticket = s.epoch;
    }
    await quiet(s, ticket);
    check(s, ticket);
    const pending = invoke(s, ticket, { action: "signIn", generation: shown.generation, email, password });
    password = "";
    const raw = await pending;
    check(s, ticket);
    const next = decode(s, raw);
    if (next.state.origin !== shown.origin || next.key !== s.key || next.state.phase !== "connected" ||
        next.state.generation === shown.generation || !next.state.hint) fail("storage");
    if ((shown.owner && next.state.userId !== shown.userId) ||
        next.state.hint.toLowerCase() !== email.toLowerCase()) {
      mask(s, "denial");
      fail("different");
    }
    return commit(s, next);
  } catch (error) {
    if (!live(s, ticket)) {
      if (error instanceof OwnError && (error.code === "different" || error.code === "denial")) throw error;
      fail("changed");
    }
    if (s.gate === "changing") {
      // A lost password reply can hide a committed sign-in. Read the local
      // result once, never replay the password or invent a guest.
      try {
        const saved = await read(s, ticket);
        check(s, ticket);
        if (saved.key !== s.key || saved.state.origin !== shown.origin ||
            (saved.state.owner && (saved.state.generation === shown.generation ||
              saved.state.hint?.toLowerCase() !== email.toLowerCase()))) fail("storage");
        commit(s, saved);
      } catch {
        if (live(s, ticket)) mask(s, "storage");
      }
    }
    throw error;
  } finally {
    password = "";
    if (s.writing === ticket) s.writing = undefined;
  }
}

export type OwnBinding = Readonly<{ state: OwnState; change: number; epoch: number }>;
function bindable(s: Session) {
  const state = s.state;
  if (s.gate !== "ready" || s.writing !== undefined || !state?.owner || state.phase === "disconnected" ||
      getActiveAccountId() !== state.owner.account || s.route !== route()) return null;
  return state;
}
export function ownBinding(): OwnBinding | null {
  const s = session();
  if (!s) return null;
  const state = bindable(s);
  if (!state) return null;
  const binding = Object.freeze({ state, change: accountChanges(), epoch: s.epoch });
  s.bindings.add(binding);
  return binding;
}
export function ownCurrent(b: OwnBinding): boolean {
  const s = session();
  // A new document can restore the same native generation. Only accept
  // bindings issued here, even when every identity field still matches.
  if (!s?.bindings.has(b) || s.epoch !== b.epoch || accountChanges() !== b.change) return false;
  const now = bindable(s);
  return !!now && now.generation === b.state.generation && now.origin === b.state.origin &&
    now.userId === b.state.userId && now.owner?.account === b.state.owner?.account &&
    now.owner?.device === b.state.owner?.device;
}

type Key = { target_lang: string; support_lang: string; digest: string };
type Expected = Key & { expected_change: string };
type Metadata = { title: string; created_at: string; rights_at: string };
export type OwnHeader = Key & { user_id: string; instance: "omalang"; change: string } &
  ({ deleted: true } | ({ deleted: false; byte_count: number } & Metadata));
type TextReply = { status: "missing" | "limit" } |
  (OwnHeader & { status: "ok" | "deleted" | "duplicate" | "conflict"; source_base64?: string });
type Inputs = {
  ingest_events_v1: { source: string; events: readonly WireEvent[] };
  pull_events_v1: { after: string; limit: number };
  own_put_text: Expected & Metadata & { source_base64: string };
  own_delete_text: Expected;
  own_title: Expected & { title: string };
  own_text_changes: { after: string; limit: number };
  own_get_text: Key & { change: string };
};
type Results = {
  ingest_events_v1: number;
  pull_events_v1: Row[];
  own_put_text: TextReply;
  own_delete_text: TextReply;
  own_title: TextReply;
  own_text_changes: OwnHeader[];
  own_get_text: TextReply;
};
type Action = keyof Inputs;
const cursor = (v: unknown): v is string => typeof v === "string" && /^(0|[1-9]\d{0,18})$/.test(v) &&
  (v.length < 19 || v <= "9223372036854775807");
const source = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
function event(v: unknown, device: string) {
  return object(v) && v.device === device && typeof v.id === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(v.id)
    && typeof v.type === "string" && !!v.type && size(v) <= 8192;
}
const keyFields = ["target_lang", "support_lang", "digest"];
const language = (v: unknown) => typeof v === "string" && v.length <= 32 && /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(v);
const textKey = (v: Fields) => language(v.target_lang) && language(v.support_lang) &&
  typeof v.digest === "string" && /^[0-9a-f]{64}$/.test(v.digest);
const title = (v: unknown) => typeof v === "string" && !!v.trim() && v.length <= 1024 && [...v].length <= 512;
const date = (v: unknown) => typeof v === "string" && /^\d{4}-\d\d-\d\dT[0-9]{2}:[0-9]{2}:[0-9]{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const body = (v: unknown) => typeof v === "string" && !!v && v.length <= 2796204 && v.length % 4 === 0 &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(v);
function validInput(action: Action, v: unknown): v is Fields {
  if (!object(v)) return false;
  switch (action) {
    case "ingest_events_v1": {
      const device = v.source;
      return exact(v, "source", "events") && source(device) && Array.isArray(v.events) &&
        integer(v.events.length, 1, 500) && size(v.events) <= 1048576 && v.events.every(e => event(e, device));
    }
    case "pull_events_v1": case "own_text_changes":
      return exact(v, "after", "limit") && cursor(v.after) && integer(v.limit, 1, action === "pull_events_v1" ? 500 : 50);
    case "own_get_text":
      return exact(v, ...keyFields, "change") && textKey(v) && cursor(v.change) && v.change !== "0";
    default: {
      if (!textKey(v) || !cursor(v.expected_change)) return false;
      const fields = [...keyFields, "expected_change"];
      if (action === "own_delete_text") return exact(v, ...fields);
      if (!title(v.title)) return false;
      if (action === "own_title") return exact(v, ...fields, "title");
      return exact(v, ...fields, "title", "source_base64", "created_at", "rights_at") &&
        body(v.source_base64) && date(v.created_at) && date(v.rights_at);
    }
  }
}

function header(v: Fields, ...extra: string[]) {
  const fields = [...keyFields, "user_id", "instance", "change", "deleted", ...extra];
  if (!textKey(v) || !cursor(v.change) || v.change === "0") return false;
  if (v.deleted === true) return exact(v, ...fields);
  return v.deleted === false && exact(v, ...fields, "byte_count", "title", "created_at", "rights_at") &&
    integer(v.byte_count, 1, 2097152) && title(v.title) && date(v.created_at) && date(v.rights_at);
}
function validResult(action: Action, input: Fields, result: unknown, user: string) {
  if (action === "ingest_events_v1") return integer(result, 0, (input.events as unknown[]).length);
  const scope = (v: Fields) => v.user_id === user && v.instance === "omalang";
  if (action === "pull_events_v1" || action === "own_text_changes") {
    let previous = input.after as string;
    if (!Array.isArray(result) || result.length > (input.limit as number)) return false;
    for (const row of result) {
      if (!object(row) || !scope(row)) return false;
      const position = action === "pull_events_v1" ? row.id : row.change;
      if (!cursor(position) || BigInt(position) <= BigInt(previous)) return false;
      previous = position;
      if (action === "own_text_changes") {
        if (!header(row)) return false;
      } else if (!exact(row, "id", "user_id", "instance", "device_id", "event_ulid", "payload") ||
          !source(row.device_id) || !event(row.payload, row.device_id) || !object(row.payload) ||
          row.event_ulid !== row.payload.id) return false;
    }
    return true;
  }
  if (!object(result)) return false;
  if (exact(result, "status")) return result.status === "missing" ||
    (action === "own_put_text" && result.status === "limit");
  if (!scope(result) || !keyFields.every(k => input[k] === result[k])) return false;
  if (result.status === "deleted") return result.deleted === true && header(result, "status");
  if (result.deleted !== false) return false;
  if (result.status === "ok" && action === "own_get_text") {
    return header(result, "status", "source_base64") && result.change === input.change && body(result.source_base64);
  }
  return header(result, "status") && ((result.status === "duplicate" && action === "own_put_text") ||
    (result.status === "conflict" && action !== "own_put_text") ||
    (result.status === "ok" && (action === "own_title" || action === "own_put_text")));
}

async function data<A extends Action>(b: OwnBinding, action: A, args: Inputs[A]): Promise<Results[A]> {
  const s = requireSession();
  const personalText = action.startsWith("own_");
  const current = () => ownCurrent(b) && (!personalText || (b.state.texts && s.state?.texts === true));
  if (!current()) fail("changed");
  const cap = personalText ? texts : progress;
  const input = wire(args, cap);
  if (!validInput(action, input)) fail("invalid");
  const { generation, userId } = b.state;
  await checkVersion(s, b.state, current);
  if (!current() || !userId) fail("changed");
  let reply: unknown;
  try {
    reply = await invoke(s, b.epoch, { action, generation, userId, ...input }, cap);
  } catch (error) {
    if (!current()) fail("changed");
    await refresh(s);
    if (!current()) fail("changed");
    throw error;
  }
  if (!current()) fail("changed");
  if (!object(reply) || !exact(reply, "generation", "userId", "result") ||
      reply.generation !== generation || reply.userId !== userId ||
      !validResult(action, input, reply.result, userId)) fail("retry");
  await refresh(s);
  if (!current()) fail("changed");
  return reply.result as Results[A];
}

export const ingestEvents = (b: OwnBinding, args: Inputs["ingest_events_v1"]) => data(b, "ingest_events_v1", args);
export const pullEvents = (b: OwnBinding, args: Inputs["pull_events_v1"]) => data(b, "pull_events_v1", args);
export const putText = (b: OwnBinding, args: Inputs["own_put_text"]) => data(b, "own_put_text", args);
export const deleteText = (b: OwnBinding, args: Inputs["own_delete_text"]) => data(b, "own_delete_text", args);
export const setTitle = (b: OwnBinding, args: Inputs["own_title"]) => data(b, "own_title", args);
export const textChanges = (b: OwnBinding, args: Inputs["own_text_changes"]) => data(b, "own_text_changes", args);
export const getText = (b: OwnBinding, args: Inputs["own_get_text"]) => data(b, "own_get_text", args);
