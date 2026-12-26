import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * Android's own update notice (weekly, GitHub releases only).
 *
 * Nothing here runs on the website, in the desktop app or on iPhone: the
 * plugin is only attached from the Android shell, at the top HTTPS localhost
 * page, after `Capacitor.isPluginAvailable("AndroidUpdate")` and a valid
 * `getInfo()` reply. The device-local record is plain localStorage JSON; it is
 * never synced, and it is only written once the native plugin is configured.
 */

export const ANDROID_UPDATE_STORAGE_KEY = "omalang.androidUpdates.v1";
export const ANDROID_UPDATE_WEEK_MS = 604_800_000;
/** Native code stops its own fetch at 5 s; the page waits one second longer. */
export const ANDROID_UPDATE_NATIVE_TIMEOUT_MS = 5_000;
export const ANDROID_UPDATE_UI_TIMEOUT_MS = 6_000;
export const ANDROID_UPDATE_MIN_CODE = 1;
export const ANDROID_UPDATE_MAX_CODE = 2_100_000_000;

export const ANDROID_UPDATE_TEXT = {
  weekly: "Check for updates weekly",
  check: "Check for updates",
  detail: "Checks weekly for new downloads on GitHub. Sends no account or study data.",
  checkFailed: "Couldn’t check for updates.",
  upToDate: "Omalang is up to date.",
  newer: "A newer version of Omalang is available.",
  openDownload: "Open download page",
  openFailed: "Couldn’t open the download page.",
  later: "Later",
  saveFailed: "Couldn’t save this change.",
} as const;

export interface AndroidUpdateStored {
  readonly on: boolean;
  readonly opened: boolean;
  readonly lastAutoAt: number | null;
  readonly dismissedCode: number | null;
}

export interface AndroidUpdatePlugin {
  getInfo(): Promise<unknown>;
  fetchLatest(options?: { cancel?: boolean }): Promise<unknown>;
  openDownloadPage(): Promise<unknown>;
}

export interface AndroidUpdateSnapshot {
  readonly available: boolean;
  readonly installedCode: number | null;
  readonly on: boolean;
  readonly opened: boolean;
  readonly lastAutoAt: number | null;
  readonly dismissedCode: number | null;
  readonly offerCode: number | null;
  readonly manualCode: number | null;
  readonly manualBusy: boolean;
  readonly manualMessage: string | null;
  readonly actionMessage: string | null;
}

export const DEFAULT_ANDROID_UPDATE_STATE: AndroidUpdateStored = {
  on: true,
  opened: false,
  lastAutoAt: null,
  dismissedCode: null,
};

const UNAVAILABLE_SNAPSHOT: AndroidUpdateSnapshot = {
  available: false,
  installedCode: null,
  on: DEFAULT_ANDROID_UPDATE_STATE.on,
  opened: DEFAULT_ANDROID_UPDATE_STATE.opened,
  lastAutoAt: DEFAULT_ANDROID_UPDATE_STATE.lastAutoAt,
  dismissedCode: DEFAULT_ANDROID_UPDATE_STATE.dismissedCode,
  offerCode: null,
  manualCode: null,
  manualBusy: false,
  manualMessage: null,
  actionMessage: null,
};

interface ActiveSession {
  readonly plugin: AndroidUpdatePlugin;
  readonly win: Window;
  readonly doc: Document;
  disposed: boolean;
  configured: boolean;
  installedCode: number | null;
  state: AndroidUpdateStored;
  storageBlocked: boolean;
  offerCode: number | null;
  manualCode: number | null;
  manualBusy: boolean;
  manualMessage: string | null;
  actionMessage: string | null;
  listeners: Array<() => void>;
  autoSeq: number;
  autoPending: boolean;
  autoActive: boolean;
  autoTimer: ReturnType<typeof setTimeout> | null;
  manualSeq: number;
  manualActive: boolean;
  manualTimer: ReturnType<typeof setTimeout> | null;
}

type StoredRead =
  | { readonly kind: "valid"; readonly state: AndroidUpdateStored }
  | { readonly kind: "absent" }
  | { readonly kind: "corrupt" }
  | { readonly kind: "blocked" };

type FetchResult =
  | { readonly kind: "checked"; readonly code: number }
  | { readonly kind: "failure" };

let activeSession: ActiveSession | null = null;
let pendingOpened = false;
let currentSnapshot: AndroidUpdateSnapshot = UNAVAILABLE_SNAPSHOT;
const subscribers = new Set<() => void>();
/** Screens open where an automatic look is allowed (Home, Settings). */
const activeScreens = new Set<"home" | "settings">();

export function isValidAndroidCode(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) &&
    value >= ANDROID_UPDATE_MIN_CODE && value <= ANDROID_UPDATE_MAX_CODE;
}

export function androidVersionName(code: number): string {
  const v = Math.floor(code / 100);
  return [Math.floor(v / 1_000_000), Math.floor(v / 1_000) % 1_000, v % 1_000].join(".");
}

export function androidUpdateMessage(installedCode: number, code: number): string {
  if (code <= installedCode) return ANDROID_UPDATE_TEXT.upToDate;
  if (Math.floor(code / 100) === Math.floor(installedCode / 100)) return ANDROID_UPDATE_TEXT.newer;
  return `Omalang ${androidVersionName(code)} is available.`;
}

export function subscribeAndroidUpdate(listener: () => void): () => void {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

export function getAndroidUpdateSnapshot(): AndroidUpdateSnapshot {
  return currentSnapshot;
}

export function getAndroidUpdateServerSnapshot(): AndroidUpdateSnapshot {
  return UNAVAILABLE_SNAPSHOT;
}

/**
 * Signals an open screen where an automatic look is allowed. Home is only
 * rendered past welcome/intake and lesson launch; Settings has the update
 * controls. Everywhere else no automatic look starts and no timestamp is used.
 */
export function setAndroidUpdateScreenActive(screen: "home" | "settings", active: boolean): void {
  const wasAny = activeScreens.size > 0;
  if (active) activeScreens.add(screen);
  else activeScreens.delete(screen);
  if (!active || wasAny) return;
  const session = activeSession;
  if (!session || session.disposed || !session.configured) return;
  if (session.autoPending) maybeAutoCheck(session);
}

function notify(): void {
  for (const listener of [...subscribers]) {
    try {
      listener();
    } catch {
      // A subscriber never breaks the controller.
    }
  }
}

function unavailable(): void {
  if (currentSnapshot === UNAVAILABLE_SNAPSHOT) return;
  currentSnapshot = UNAVAILABLE_SNAPSHOT;
  notify();
}

function snapshotOf(session: ActiveSession): AndroidUpdateSnapshot {
  return {
    available: session.configured,
    installedCode: session.installedCode,
    on: session.state.on,
    opened: session.state.opened,
    lastAutoAt: session.state.lastAutoAt,
    dismissedCode: session.state.dismissedCode,
    offerCode: session.offerCode,
    manualCode: session.manualCode,
    manualBusy: session.manualBusy,
    manualMessage: session.manualMessage,
    actionMessage: session.actionMessage,
  };
}

function publish(): void {
  if (!activeSession || activeSession.disposed || !activeSession.configured) {
    unavailable();
    return;
  }
  currentSnapshot = snapshotOf(activeSession);
  notify();
}

function orderState(state: AndroidUpdateStored): AndroidUpdateStored {
  return {
    on: state.on,
    opened: state.opened,
    lastAutoAt: state.lastAutoAt,
    dismissedCode: state.dismissedCode,
  };
}

function defaultState(): AndroidUpdateStored {
  return orderState(DEFAULT_ANDROID_UPDATE_STATE);
}

function parseStored(raw: unknown): AndroidUpdateStored | null {
  try {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const object = raw as Record<string, unknown>;
    const keys = Object.keys(object);
    if (keys.length !== 4) return null;
    for (const key of ["on", "opened", "lastAutoAt", "dismissedCode"]) {
      if (!Object.hasOwn(object, key)) return null;
    }
    const { on, opened, lastAutoAt, dismissedCode } = object;
    if (typeof on !== "boolean" || typeof opened !== "boolean") return null;
    if (lastAutoAt !== null && (typeof lastAutoAt !== "number" || !Number.isInteger(lastAutoAt) || lastAutoAt < 0)) return null;
    if (dismissedCode !== null && !isValidAndroidCode(dismissedCode)) return null;
    return { on, opened, lastAutoAt, dismissedCode };
  } catch {
    return null;
  }
}

function readStored(session: ActiveSession): StoredRead {
  try {
    const native = session.win.localStorage;
    if (!native || typeof native.getItem !== "function") return { kind: "blocked" };
    const raw = native.getItem(ANDROID_UPDATE_STORAGE_KEY);
    if (raw === null) return { kind: "absent" };
    if (typeof raw !== "string") return { kind: "corrupt" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { kind: "corrupt" };
    }
    const state = parseStored(parsed);
    return state ? { kind: "valid", state } : { kind: "corrupt" };
  } catch {
    return { kind: "blocked" };
  }
}

function writeStored(session: ActiveSession, state: AndroidUpdateStored): boolean {
  try {
    const native = session.win.localStorage;
    if (!native || typeof native.setItem !== "function" || typeof native.getItem !== "function") return false;
    const text = JSON.stringify(orderState(state));
    native.setItem(ANDROID_UPDATE_STORAGE_KEY, text);
    return native.getItem(ANDROID_UPDATE_STORAGE_KEY) === text;
  } catch {
    return false;
  }
}

function sameStored(a: AndroidUpdateStored, b: AndroidUpdateStored): boolean {
  return a.on === b.on && a.opened === b.opened &&
    a.lastAutoAt === b.lastAutoAt && a.dismissedCode === b.dismissedCode;
}

type FreshRead =
  | { readonly ok: true; readonly state: AndroidUpdateStored; readonly changed: boolean }
  | { readonly ok: false };

/** Reads the device record again instead of trusting the copy held in memory. */
function refreshStored(session: ActiveSession): FreshRead {
  const stored = readStored(session);
  if (stored.kind === "valid") {
    const fresh = orderState(stored.state);
    const changed = !sameStored(session.state, fresh);
    session.state = fresh;
    session.storageBlocked = false;
    return { ok: true, state: fresh, changed };
  }
  if (stored.kind === "absent") {
    const fresh = defaultState();
    const changed = !sameStored(session.state, fresh);
    session.state = fresh;
    session.storageBlocked = false;
    return { ok: true, state: fresh, changed };
  }
  session.storageBlocked = true;
  return { ok: false };
}

type SaveResult =
  | { readonly ok: true; readonly state: AndroidUpdateStored }
  | { readonly ok: false };

/** Re-reads the record, applies only this change on top of it, and confirms the write. */
function saveMerged(session: ActiveSession, patch: Partial<AndroidUpdateStored>): SaveResult {
  const fresh = refreshStored(session);
  if (!fresh.ok) return { ok: false };
  const next = orderState({ ...fresh.state, ...patch });
  if (!writeStored(session, next)) {
    session.storageBlocked = true;
    return { ok: false };
  }
  session.state = next;
  session.storageBlocked = false;
  return { ok: true, state: next };
}

/**
 * The Android shell's environment: top window, HTTPS localhost, native Android,
 * and the native plugin header present. Anything else gets no attachment.
 */
function updateContext(): { win: Window; doc: Document } | null {
  try {
    if (typeof window === "undefined" || typeof document === "undefined") return null;
    if (window.top !== window) return null;
    const location = window.location;
    if (!location || typeof location.href !== "string") return null;
    const url = new URL(location.href);
    if (url.protocol !== "https:" || url.hostname !== "localhost") return null;
    if (url.port !== "" || url.username !== "" || url.password !== "") return null;
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return null;
    if (typeof Capacitor.isPluginAvailable !== "function" || !Capacitor.isPluginAvailable("AndroidUpdate")) return null;
    return { win: window, doc: document };
  } catch {
    return null;
  }
}

function installedCodeFromInfo(raw: unknown): number | null {
  try {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const object = raw as Record<string, unknown>;
    if (object.configured !== true) return null;
    return isValidAndroidCode(object.installedCode) ? object.installedCode : null;
  } catch {
    return null;
  }
}

function parseFetchResult(raw: unknown): FetchResult {
  try {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { kind: "failure" };
    const object = raw as Record<string, unknown>;
    if (object.status === "checked" && isValidAndroidCode(object.code)) {
      return { kind: "checked", code: object.code };
    }
    return { kind: "failure" };
  } catch {
    return { kind: "failure" };
  }
}

function onlineNow(): boolean {
  try {
    return globalThis.navigator?.onLine === true;
  } catch {
    return false;
  }
}

function visibleNow(session: ActiveSession): boolean {
  try {
    return session.doc.visibilityState === "visible";
  } catch {
    return false;
  }
}

function cancelAutomatic(session: ActiveSession, notifyChange = true): void {
  session.autoPending = false;
  if (!session.autoActive && session.autoTimer === null) return;
  const active = session.autoActive;
  session.autoSeq += 1;
  session.autoActive = false;
  if (session.autoTimer !== null) {
    clearTimeout(session.autoTimer);
    session.autoTimer = null;
  }
  if (active) {
    try {
      const cancelled = session.plugin.fetchLatest({ cancel: true });
      void Promise.resolve(cancelled).catch(() => undefined);
    } catch {
      // Cancellation is best effort.
    }
  }
  if (notifyChange && !session.disposed) publish();
}

function applyAutoResult(session: ActiveSession, code: number): void {
  if (session.installedCode === null) return;
  if (code <= session.installedCode) {
    session.offerCode = null;
    session.manualCode = null;
    session.manualMessage = null;
  } else {
    session.offerCode = code;
    if (session.manualCode !== null) {
      session.manualCode = code;
      session.manualMessage = androidUpdateMessage(session.installedCode, code);
    }
  }
  publish();
}

function startAutoFetch(session: ActiveSession): void {
  const seq = ++session.autoSeq;
  session.autoActive = true;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const finish = (result: FetchResult) => {
    if (settled) return;
    settled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (session.disposed || activeSession !== session || session.autoSeq !== seq || !session.autoActive) return;
    session.autoTimer = null;
    session.autoActive = false;
    if (result.kind === "checked") applyAutoResult(session, result.code);
    // Automatic failures stay silent: the attempt timestamp stays recorded.
  };
  timer = setTimeout(() => finish({ kind: "failure" }), ANDROID_UPDATE_UI_TIMEOUT_MS);
  session.autoTimer = timer;
  try {
    const promise = session.plugin.fetchLatest();
    Promise.resolve(promise).then(
      (raw) => finish(parseFetchResult(raw)),
      () => finish({ kind: "failure" }),
    );
  } catch {
    finish({ kind: "failure" });
  }
}

function maybeAutoCheck(session: ActiveSession, openedOverride?: boolean): void {
  if (session.disposed || !session.configured) return;
  session.autoPending = false;
  if (session.autoActive) return;
  if (!visibleNow(session) || !onlineNow()) return;
  const fresh = refreshStored(session);
  if (!fresh.ok) return;
  if (fresh.changed) publish();
  const opened = fresh.state.opened && (openedOverride ?? true);
  if (!opened || !fresh.state.on) return;
  if (session.installedCode === null) return;
  const now = Date.now();
  if (fresh.state.lastAutoAt !== null && !(now - fresh.state.lastAutoAt >= ANDROID_UPDATE_WEEK_MS)) return;
  // Only a due cold start or resume can leave a request for the next allowed screen.
  if (activeScreens.size === 0) {
    session.autoPending = true;
    return;
  }
  const next = orderState({ ...fresh.state, lastAutoAt: now });
  if (!writeStored(session, next)) {
    // Roll back: the in-memory record keeps its old timestamp and no fetch starts.
    session.storageBlocked = true;
    publish();
    return;
  }
  session.state = next;
  session.storageBlocked = false;
  publish();
  startAutoFetch(session);
}

function attachListeners(session: ActiveSession): void {
  const onResume = () => { maybeAutoCheck(session); };
  const onOffline = () => { cancelAutomatic(session); };
  try {
    session.win.addEventListener("omalang:native-resume", onResume);
    session.win.addEventListener("offline", onOffline);
    session.listeners.push(
      () => session.win.removeEventListener("omalang:native-resume", onResume),
      () => session.win.removeEventListener("offline", onOffline),
    );
  } catch {
    // A window without listeners still keeps the configured state.
  }
}

function configureSession(session: ActiveSession, installedCode: number): void {
  session.configured = true;
  session.installedCode = installedCode;
  const stored = readStored(session);
  let openedAtColdStart = false;
  if (stored.kind === "valid") {
    session.state = orderState(stored.state);
    session.storageBlocked = false;
    openedAtColdStart = session.state.opened;
  } else if (stored.kind === "absent") {
    const initial = defaultState();
    session.state = initial;
    session.storageBlocked = !writeStored(session, initial);
    openedAtColdStart = false;
  } else {
    // Corrupt or unreadable storage: defaults for this visit, and no automation.
    session.state = defaultState();
    session.storageBlocked = true;
    openedAtColdStart = false;
  }
  if (pendingOpened) {
    pendingOpened = false;
    if (!session.storageBlocked) {
      const fresh = refreshStored(session);
      if (fresh.ok && !fresh.state.opened) {
        const next = orderState({ ...fresh.state, opened: true });
        if (writeStored(session, next)) {
          session.state = next;
        } else {
          session.storageBlocked = true;
        }
      } else if (!fresh.ok) {
        session.storageBlocked = true;
      }
    }
  }
  attachListeners(session);
  publish();
  // A queued opening is not a cold-start opening for the automatic check.
  maybeAutoCheck(session, openedAtColdStart);
}

function disposeSession(session: ActiveSession): void {
  if (session.disposed) return;
  cancelAutomatic(session, false);
  session.disposed = true;
  if (session.manualTimer !== null) {
    clearTimeout(session.manualTimer);
    session.manualTimer = null;
  }
  session.manualSeq += 1;
  session.manualActive = false;
  session.manualBusy = false;
  for (const remove of session.listeners) {
    try {
      remove();
    } catch {
      // Already gone.
    }
  }
  session.listeners = [];
  if (activeSession === session) activeSession = null;
  unavailable();
}

export function attachAndroidUpdate(): () => void {
  if (activeSession) return () => {};
  const context = updateContext();
  if (!context) return () => {};
  let plugin: AndroidUpdatePlugin | null = null;
  try {
    plugin = registerPlugin<AndroidUpdatePlugin>("AndroidUpdate") ?? null;
  } catch {
    plugin = null;
  }
  if (
    !plugin ||
    typeof plugin.getInfo !== "function" ||
    typeof plugin.fetchLatest !== "function" ||
    typeof plugin.openDownloadPage !== "function"
  ) return () => {};
  const session: ActiveSession = {
    plugin,
    win: context.win,
    doc: context.doc,
    disposed: false,
    configured: false,
    installedCode: null,
    state: defaultState(),
    storageBlocked: false,
    offerCode: null,
    manualCode: null,
    manualBusy: false,
    manualMessage: null,
    actionMessage: null,
    listeners: [],
    autoSeq: 0,
    autoPending: false,
    autoActive: false,
    autoTimer: null,
    manualSeq: 0,
    manualActive: false,
    manualTimer: null,
  };
  activeSession = session;
  let infoPromise: Promise<unknown>;
  try {
    infoPromise = Promise.resolve(plugin.getInfo());
  } catch {
    activeSession = null;
    session.disposed = true;
    pendingOpened = false;
    unavailable();
    return () => {};
  }
  void infoPromise.then((raw) => {
    if (session.disposed || activeSession !== session) return;
    const installed = installedCodeFromInfo(raw);
    if (installed === null) {
      activeSession = null;
      session.disposed = true;
      pendingOpened = false;
      unavailable();
      return;
    }
    configureSession(session, installed);
  }, () => {
    if (session.disposed || activeSession !== session) return;
    activeSession = null;
    session.disposed = true;
    pendingOpened = false;
    unavailable();
  });
  return () => {
    if (session.disposed) {
      if (activeSession === session) activeSession = null;
      return;
    }
    disposeSession(session);
  };
}

export function markAndroidUpdateOpened(): void {
  if (!updateContext()) return;
  const session = activeSession;
  if (!session || session.disposed || !session.configured) {
    pendingOpened = true;
    return;
  }
  const fresh = refreshStored(session);
  if (!fresh.ok) return;
  if (fresh.state.opened) {
    if (fresh.changed) publish();
    return;
  }
  const next = orderState({ ...fresh.state, opened: true });
  if (!writeStored(session, next)) {
    session.storageBlocked = true;
    publish();
    return;
  }
  session.state = next;
  session.storageBlocked = false;
  publish();
}

export function setAndroidUpdateEnabled(next: boolean): void {
  const session = activeSession;
  if (!session || session.disposed || !session.configured) return;
  const saved = saveMerged(session, { on: next });
  if (!saved.ok) {
    session.actionMessage = ANDROID_UPDATE_TEXT.saveFailed;
    publish();
    return;
  }
  session.actionMessage = null;
  if (!saved.state.on) cancelAutomatic(session, false);
  publish();
}

export function checkAndroidUpdates(): void {
  const session = activeSession;
  if (!session || session.disposed || !session.configured) return;
  if (session.autoActive) cancelAutomatic(session, false);
  session.manualSeq += 1;
  if (session.manualTimer !== null) {
    clearTimeout(session.manualTimer);
    session.manualTimer = null;
  }
  const seq = session.manualSeq;
  session.manualActive = true;
  session.manualBusy = true;
  session.manualMessage = null;
  session.actionMessage = null;
  publish();
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const finish = (result: FetchResult) => {
    if (settled) return;
    settled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (session.disposed || activeSession !== session || session.manualSeq !== seq || !session.manualActive) return;
    session.manualTimer = null;
    session.manualActive = false;
    session.manualBusy = false;
    const installed = session.installedCode;
    if (installed === null) {
      session.manualCode = null;
      session.manualMessage = ANDROID_UPDATE_TEXT.checkFailed;
    } else if (result.kind === "checked") {
      if (result.code <= installed) {
        session.offerCode = null;
        session.manualCode = null;
        session.manualMessage = ANDROID_UPDATE_TEXT.upToDate;
      } else {
        session.offerCode = result.code;
        session.manualCode = result.code;
        session.manualMessage = androidUpdateMessage(installed, result.code);
      }
    } else {
      session.manualCode = null;
      session.manualMessage = ANDROID_UPDATE_TEXT.checkFailed;
    }
    publish();
  };
  timer = setTimeout(() => {
    finish({ kind: "failure" });
  }, ANDROID_UPDATE_UI_TIMEOUT_MS);
  session.manualTimer = timer;
  try {
    const promise = session.plugin.fetchLatest();
    Promise.resolve(promise).then(
      (raw) => finish(parseFetchResult(raw)),
      () => finish({ kind: "failure" }),
    );
  } catch {
    finish({ kind: "failure" });
  }
}

export function dismissAndroidUpdate(code: number): void {
  const session = activeSession;
  if (!session || session.disposed || !session.configured || !isValidAndroidCode(code)) return;
  const saved = saveMerged(session, { dismissedCode: code });
  if (!saved.ok) {
    session.actionMessage = ANDROID_UPDATE_TEXT.saveFailed;
    publish();
    return;
  }
  session.offerCode = null;
  session.manualCode = null;
  session.manualMessage = null;
  session.actionMessage = null;
  publish();
}

export async function openAndroidDownloadPage(): Promise<void> {
  const session = activeSession;
  if (!session || session.disposed || !session.configured) return;
  let result: unknown = null;
  try {
    result = await session.plugin.openDownloadPage();
  } catch {
    result = null;
  }
  if (session.disposed || activeSession !== session) return;
  let ok = false;
  try {
    ok = result !== null && typeof result === "object" &&
      !Array.isArray(result) && (result as { ok?: unknown }).ok === true;
  } catch {
    ok = false;
  }
  if (ok) {
    if (session.actionMessage !== null) {
      session.actionMessage = null;
      publish();
    }
  } else {
    session.actionMessage = ANDROID_UPDATE_TEXT.openFailed;
    publish();
  }
}

/** Tests only: forget every module-level latch and listener. */
export function resetAndroidUpdateForTests(): void {
  pendingOpened = false;
  activeScreens.clear();
  subscribers.clear();
  currentSnapshot = UNAVAILABLE_SNAPSHOT;
  if (activeSession) {
    activeSession.disposed = true;
    activeSession = null;
  }
}
