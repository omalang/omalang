import { PRODUCT, type ProductTheme } from "./product";
import { accountOwnedStorageKey } from "./localNamespace";
import { NEXT_BUILD_ATTRIBUTE, NEXT_BUILD_STORAGE_KEY } from "./nextBuild";
import { THEME_COLOR_BOOT_SCRIPT, syncThemeColor } from "./themeColor";
import { localStore } from "./safeStorage";
import { commitSyncedSetting, readTabSetting, SETTING_STORAGE_KEYS, usesAccountSettings } from "./syncSettings";
import { APPEARANCE_POLICY } from "./appearance/policy";
import { resolveMode } from "./appearance/resolve";
import { clearStoredMode, currentResolution, deviceDark, onResetPage, setColorScheme } from "./appearance/runtime";
import {
  normalizeCapShare,
  OFFLINE_SETTINGS_DEFAULTS,
  type OfflineSettings,
} from "./offline/offlineSettingsValues";
import { OFFLINE_ENABLED_DEFAULT } from "./offline/defaults";

/** Loaded on change: the offline database stays out of first load. */
function writeOfflineSetting(key: keyof OfflineSettings, value: number | boolean): Promise<void> {
  return import("./offline/offlineSettings").then((settings) => settings.writeOfflineSetting(key, value));
}

/**
 * User settings.
 *
 * - "Desired retention" (ts-fsrs `request_retention`), 0.70-0.97, default
 *   0.90 (ts-fsrs's own `default_request_retention`). Persisted in
 *   localStorage so it survives reloads; scheduler.ts reads it whenever it
 *   (re)builds its FSRS instance and fully re-replays the event log under
 *   the new value on change (see scheduler.ts `invalidate()` — there is no
 *   incremental update, changing the scheduling parameter must re-derive
 *   every concept's card state from the same events).
 * - "Forgiving case": whether typed answers match
 *   case-insensitively. ON by default — phone keyboards auto-capitalize.
 *   Diacritics strict, except per-language rules (answerCheck.ts).
 * - Review session mode: flip | mc | typed | mix,
 *   default "mix". Persisted preference behind the SessionStartSheet's
 *   segmented picker; the session URL carries the actual choice (&rmode=)
 *   and falls back to this preference when absent (e.g. Library launches).
 */

// ACCOUNT data: these values alter replayed scheduling state and must follow
// the learner. Anonymous keys remain byte-for-byte compatible with legacy mode.
const RETENTION_STORAGE_KEY = "language-app-desired-retention";
export const DEFAULT_RETENTION = 0.9;
export const MIN_RETENTION = 0.7;
export const MAX_RETENTION = 0.97;

type Listener = (r: number) => void;
const listeners = new Set<Listener>();

function clamp(r: number): number {
  if (!Number.isFinite(r)) return DEFAULT_RETENTION;
  return Math.min(MAX_RETENTION, Math.max(MIN_RETENTION, r));
}

/** Read the persisted desired-retention value, defaulting to 0.90. */
export function getStoredRetention(): number {
  if (typeof window === "undefined") return DEFAULT_RETENTION;
  const stored = Number(
    localStore().getItem(accountOwnedStorageKey(RETENTION_STORAGE_KEY))
  );
  if (!stored) return DEFAULT_RETENTION;
  return clamp(stored);
}

/** Persist a new desired-retention value and notify subscribers (scheduler.ts
 *  invalidates its FSRS instance + replay cache in response). */
export function setStoredRetention(next: number): void {
  if (typeof window === "undefined") return;
  const clamped = clamp(next);
  localStore().setItem(
    accountOwnedStorageKey(RETENTION_STORAGE_KEY),
    String(clamped)
  );
  for (const l of listeners) l(clamped);
}

/** Subscribe to desired-retention changes. Returns an unsubscribe function. */
export function subscribeRetention(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/* ------------------------------------------------------------------------ */
/* Already-known scheduling                   */
/* ------------------------------------------------------------------------ */

export const ALREADY_KNOWN_SCHEDULING_OPTIONS = [
  "30",
  "90",
  "180",
  "365",
  "never",
] as const;
export type AlreadyKnownScheduling =
  (typeof ALREADY_KNOWN_SCHEDULING_OPTIONS)[number];
export const DEFAULT_ALREADY_KNOWN_SCHEDULING: AlreadyKnownScheduling =
  "90";

const ALREADY_KNOWN_SCHEDULING_STORAGE_KEY =
  "language-app-already-known-scheduling";
type AlreadyKnownSchedulingListener = (tier: AlreadyKnownScheduling) => void;
const alreadyKnownSchedulingListeners =
  new Set<AlreadyKnownSchedulingListener>();

export function parseAlreadyKnownScheduling(
  raw: string | null
): AlreadyKnownScheduling | null {
  if (raw === "mature") return "90";
  if (raw === "long") return "180";
  return raw &&
    (ALREADY_KNOWN_SCHEDULING_OPTIONS as readonly string[]).includes(raw)
    ? (raw as AlreadyKnownScheduling)
    : null;
}

export function getStoredAlreadyKnownScheduling(): AlreadyKnownScheduling {
  if (typeof window === "undefined") return DEFAULT_ALREADY_KNOWN_SCHEDULING;
  const storageKey = accountOwnedStorageKey(
    ALREADY_KNOWN_SCHEDULING_STORAGE_KEY
  );
  const raw = localStore().getItem(storageKey);
  const resolved =
    parseAlreadyKnownScheduling(raw) ?? DEFAULT_ALREADY_KNOWN_SCHEDULING;
  if (raw !== null && raw !== resolved) {
    localStore().setItem(storageKey, resolved);
  }
  return resolved;
}

export function setStoredAlreadyKnownScheduling(
  tier: AlreadyKnownScheduling
): void {
  if (typeof window === "undefined") return;
  localStore().setItem(
    accountOwnedStorageKey(ALREADY_KNOWN_SCHEDULING_STORAGE_KEY),
    tier
  );
  for (const listener of alreadyKnownSchedulingListeners) listener(tier);
}

export function subscribeAlreadyKnownScheduling(
  listener: AlreadyKnownSchedulingListener
): () => void {
  alreadyKnownSchedulingListeners.add(listener);
  return () => alreadyKnownSchedulingListeners.delete(listener);
}

/* ------------------------------------------------------------------------ */
/* Forgiving case                                 */
/* ------------------------------------------------------------------------ */

const FORGIVING_CASE_STORAGE_KEY = SETTING_STORAGE_KEYS.forgiving_case;
export const DEFAULT_FORGIVING_CASE = true;

type ForgivingCaseListener = (on: boolean) => void;
const forgivingCaseListeners = new Set<ForgivingCaseListener>();

/** Read the persisted "Forgiving case" toggle. Default ON: phone keyboards
 *  auto-capitalize, so case-sensitive matching would fail honest answers.
 *  When OFF, typed comparisons are case-sensitive. Diacritics strict,
 *  except per-language rules (answerCheck.ts). */
export function getStoredForgivingCase(): boolean {
  if (typeof window === "undefined") return DEFAULT_FORGIVING_CASE;
  const key = usesAccountSettings() ? accountOwnedStorageKey(FORGIVING_CASE_STORAGE_KEY) : FORGIVING_CASE_STORAGE_KEY;
  const stored = readTabSetting("forgiving_case", () => localStore().getItem(key) ?? localStore().getItem(FORGIVING_CASE_STORAGE_KEY));
  if (stored === null) return DEFAULT_FORGIVING_CASE;
  return stored !== "false";
}

/** Persist the "Forgiving case" toggle and notify subscribers. */
export function setStoredForgivingCase(next: boolean, sync = true): void | Promise<void> {
  if (typeof window === "undefined") return;
  const key = usesAccountSettings() ? accountOwnedStorageKey(FORGIVING_CASE_STORAGE_KEY) : FORGIVING_CASE_STORAGE_KEY;
  const apply = () => {
    localStore().setItem(key, String(next));
    for (const l of forgivingCaseListeners) l(next);
  };
  if (sync && usesAccountSettings()) {
    return commitSyncedSetting({ key: "forgiving_case", value: next }, () => localStore().getItem(key) === String(next), apply);
  }
  apply();
}

/** Subscribe to "Forgiving case" changes. Returns an unsubscribe function. */
export function subscribeForgivingCase(listener: ForgivingCaseListener): () => void {
  forgivingCaseListeners.add(listener);
  return () => forgivingCaseListeners.delete(listener);
}

/* ------------------------------------------------------------------------ */
/* Sentence mirror consent                                      */
/* ------------------------------------------------------------------------ */

export const SENTENCE_MIRROR_ENABLED_PREFIX = "sentence-mirror-enabled:";

type SentenceMirrorEnabledListener = (on: boolean) => void;
const sentenceMirrorEnabledListeners = new Map<string, Set<SentenceMirrorEnabledListener>>();

/** Read the persisted per-language sentence mirror toggle. Default OFF. */
export function getStoredSentenceMirrorEnabled(lang: string): boolean {
  if (typeof window === "undefined") return false;
  return localStore().getItem(`${SENTENCE_MIRROR_ENABLED_PREFIX}${lang}`) === "true";
}

const sentenceMirrorWrites = new Map<string, Promise<void>>();

/** Writes the mirrored row after any earlier write for this language. Rejects if this write fails. */
export function persistSentenceMirrorEnabled(lang: string, on: boolean): Promise<void> {
  const key = `${SENTENCE_MIRROR_ENABLED_PREFIX}${lang}`;
  const previous = sentenceMirrorWrites.get(key) ?? Promise.resolve();
  const write = previous
    .then(() => import("./offline/offlineDb"))
    .then(({ offlineDb }) => offlineDb())
    .then(db => db.put("settings", { key, value: on }))
    .then(() => undefined);
  sentenceMirrorWrites.set(key, write.catch(() => undefined));
  return write;
}

/** Persist the per-language sentence mirror toggle and notify that language. */
export function setStoredSentenceMirrorEnabled(lang: string, on: boolean): void {
  if (typeof window === "undefined") return;
  const key = `${SENTENCE_MIRROR_ENABLED_PREFIX}${lang}`;
  localStore().setItem(key, String(on));
  const listeners = sentenceMirrorEnabledListeners.get(lang);
  if (listeners) {
    for (const listener of [...listeners]) listener(on);
  }
  void persistSentenceMirrorEnabled(lang, on).catch(() => undefined);
}

/** Subscribe to sentence mirror changes for one language. */
export function subscribeSentenceMirrorEnabled(
  lang: string,
  listener: SentenceMirrorEnabledListener
): () => void {
  let listeners = sentenceMirrorEnabledListeners.get(lang);
  if (!listeners) {
    listeners = new Set();
    sentenceMirrorEnabledListeners.set(lang, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && sentenceMirrorEnabledListeners.get(lang) === listeners) {
      sentenceMirrorEnabledListeners.delete(lang);
    }
  };
}

/* ------------------------------------------------------------------------ */
/* Show part of speech                            */
/* ------------------------------------------------------------------------ */

const SHOW_POS_STORAGE_KEY = "language-app-show-pos";
export const DEFAULT_SHOW_POS = true;

/** "Part of speech should always be visible on the cards. It's a perfectly
 *  valid hint. As all things, able to be turned off but visible by
 *  default." Cards read this at render; a toggle applies immediately on the
 *  next card. */
export function getStoredShowPos(): boolean {
  if (typeof window === "undefined") return DEFAULT_SHOW_POS;
  const stored = localStore().getItem(SHOW_POS_STORAGE_KEY);
  if (stored === null) return DEFAULT_SHOW_POS;
  return stored !== "false";
}

export function setStoredShowPos(next: boolean): void {
  if (typeof window === "undefined") return;
  localStore().setItem(SHOW_POS_STORAGE_KEY, String(next));
}

/* ------------------------------------------------------------------------ */
/* Theme   */
/* ------------------------------------------------------------------------ */

export type Theme = ProductTheme;
export const DEFAULT_THEME: Theme = PRODUCT.defaultTheme;

/** Stable storage contract shared by the settings UI and theme boot helper. */
export const THEME_STORAGE_KEY = "language-app-theme";

/** Resolve a persisted choice against the active product's default. */
export function resolveStoredTheme(
  stored: string | null,
  productDefault: Theme
): Theme {
  return stored === "dark" || stored === "light" ? stored : productDefault;
}

/**
 * Disable view transitions in WebKit because tab transitions can crash the web process.
 * The engine is read from what only WebKit exposes: navigator.vendor "Apple
 * Computer, Inc." and GestureEvent. Without document.startViewTransition,
 * React commits the navigation plainly, as in browsers without the API.
 */
export const WEBKIT_VIEW_TRANSITIONS_OFF = `try{if(/^Apple/.test(navigator.vendor||"")||"GestureEvent"in window)document.startViewTransition=undefined}catch(e){}`;

/**
 * The inline <head> script that runs before first paint: the theme class, the
 * always-present <html data-next-build>, best-effort cleanup of the retired
 * device override, and no view transitions on WebKit. Each part has its own
 * try, so blocked storage costs only what it must.
 */
export function buildThemeBootScript(
  productDefault: Theme,
  _options: { nextBuildEnv?: boolean } = {}
): string {
  void _options;
  const theme = `try{var t=localStorage.getItem("${THEME_STORAGE_KEY}")||"${productDefault}";if(t!=="dark"&&t!=="light")t="${productDefault}";document.documentElement.classList.toggle("dark",t==="dark")}catch(e){}`;
  const nextBuild = `try{document.documentElement.setAttribute("${NEXT_BUILD_ATTRIBUTE}","")}catch(e){}try{localStorage.removeItem("${NEXT_BUILD_STORAGE_KEY}")}catch(e){}`;
  return theme + nextBuild + THEME_COLOR_BOOT_SCRIPT + WEBKIT_VIEW_TRANSITIONS_OFF;
}

/**
 * The mode that should show: the stored choice; else the device, where the
 * product follows it; else the product's default mode. One rule, shared with
 * the script that runs before first paint (lib/appearance/resolve.ts). On the
 * server it is the product default.
 */
export function getStoredTheme(): Theme {
  if (typeof window === "undefined") return DEFAULT_THEME;
  return currentResolution().mode;
}

/**
 * "Follow the device": remove the stored mode and show what the rule gives
 * with nothing stored. The key's absence is the choice, so an older client and
 * a rollback read it as "not set".
 */
export function clearStoredTheme(): void {
  if (typeof window === "undefined") return;
  clearStoredMode();
}

/** Resolve the theme that the boot script has already applied to <html>.
 *  Client controls use the DOM as the source of truth so their icon always
 *  describes the action available from the theme the user can currently see. */
export function getResolvedTheme(): Theme {
  if (typeof document === "undefined") return DEFAULT_THEME;
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/** Window event: the theme on <html> changed, so every theme control reads it
 *  again (useTheme, through subscribeTheme). */
export const THEME_CHANGE_EVENT = "polku-theme-change";

/** Show a theme on <html> without storing it, and announce the change.
 *  setStoredTheme's second half; the Reader's page colour uses it alone when
 *  storage fails, so the page still changes and every control still hears.
 *
 *  On the reset page the mode is the product's default, whatever a control
 *  asks for: what shows there is what the resolver gives. */
export function applyTheme(next: Theme): void {
  if (typeof document === "undefined") return;
  const shown: Theme = onResetPage() ? currentResolution().mode : next;
  document.documentElement.classList.toggle("dark", shown === "dark");
  setColorScheme(document.documentElement, shown);
  syncThemeColor();
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  }
}

/** The header and Reader store an override only until a tap returns to the
 *  mode the product would show on its own. Settings uses storeMode for an
 *  explicit choice, even when it matches the device.
 *
 *  On the reset page nothing is stored and the page keeps the product's
 *  default mode: that page must stay readable, and a mode stored there would
 *  be a choice the learner never saw applied. */
export function setStoredTheme(next: Theme): void {
  if (typeof window === "undefined") return;
  if (!onResetPage()) {
    const automatic = resolveMode(null, deviceDark(), APPEARANCE_POLICY).mode;
    if (next === automatic) localStore().removeItem(THEME_STORAGE_KEY);
    else localStore().setItem(THEME_STORAGE_KEY, next);
  }
  applyTheme(next);
}

/** Flip the currently applied theme, persist it through the stable storage
 *  contract, and return the newly applied value (on the reset page: the
 *  unchanged default mode). */
export function toggleTheme(): Theme {
  const next: Theme = getResolvedTheme() === "dark" ? "light" : "dark";
  setStoredTheme(next);
  return onResetPage() ? getResolvedTheme() : next;
}

/**
 * Follow the theme on <html> (useSyncExternalStore's subscribe, in useTheme):
 * `onChange` runs after every change announced by setStoredTheme, toggleTheme
 * or applyTheme, and when another tab stores a theme, which this tab then
 * shows too (as a reload would). Returns the unsubscribe.
 */
export function subscribeTheme(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    // A removal in another tab ("follow the device") resolves like any change.
    const mode = getStoredTheme();
    document.documentElement.classList.toggle("dark", mode === "dark");
    setColorScheme(document.documentElement, mode);
    syncThemeColor();
    onChange();
  };
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/* ------------------------------------------------------------------------ */
/* Review session mode                            */
/* ------------------------------------------------------------------------ */

export const REVIEW_MODE_OPTIONS = ["flip", "mc", "typed", "mix"] as const;
export type ReviewSessionMode = (typeof REVIEW_MODE_OPTIONS)[number];
export const DEFAULT_REVIEW_MODE: ReviewSessionMode = "mix";

const REVIEW_MODE_STORAGE_KEY = "language-app-review-mode";

/** Coerce an arbitrary string (e.g. an ?rmode= URL param) to a valid review
 *  session mode, or null if it isn't one. */
export function parseReviewMode(raw: string | null): ReviewSessionMode | null {
  return raw && (REVIEW_MODE_OPTIONS as readonly string[]).includes(raw)
    ? (raw as ReviewSessionMode)
    : null;
}

/** Read the persisted review-mode preference, defaulting to "mix" (each
 *  appearance re-rolls flip/mc/typed uniformly — see the review engine in
 *  src/app/session/[lessonId]/SessionPageClient.tsx). */
export function getStoredReviewMode(): ReviewSessionMode {
  if (typeof window === "undefined") return DEFAULT_REVIEW_MODE;
  return (
    parseReviewMode(localStore().getItem(REVIEW_MODE_STORAGE_KEY)) ??
    DEFAULT_REVIEW_MODE
  );
}

/** Persist the review-mode preference for next session start. */
export function setStoredReviewMode(mode: ReviewSessionMode): void {
  if (typeof window === "undefined") return;
  localStore().setItem(REVIEW_MODE_STORAGE_KEY, mode);
}

/* ------------------------------------------------------------------------ */
/* Offline settings                                        */
/* ------------------------------------------------------------------------ */

const OFFLINE_CAP_SHARE_STORAGE_KEY = "polku-offline-cap-share";
const OFFLINE_PREFETCH_ENABLED_STORAGE_KEY = "polku-offline-prefetch-enabled";
const OFFLINE_ALLOW_MOBILE_DATA_STORAGE_KEY = "polku-offline-allow-mobile-data";
const OFFLINE_ENABLED_STORAGE_KEY = "polku-offline-enabled";
const OFFLINE_ENABLED_CHANNEL = "polku-offline-enabled";

type OfflineCapShareListener = (value: number) => void;
type OfflineBooleanListener = (value: boolean) => void;

const offlineCapShareListeners = new Set<OfflineCapShareListener>();
const offlinePrefetchEnabledListeners = new Set<OfflineBooleanListener>();
const offlineAllowMobileDataListeners = new Set<OfflineBooleanListener>();
const offlineEnabledListeners = new Set<OfflineBooleanListener>();

let offlineEnabledChannelInstance: BroadcastChannel | null | undefined;

function offlineEnabledChannel(): BroadcastChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    return null;
  }
  if (offlineEnabledChannelInstance === undefined) {
    offlineEnabledChannelInstance = new BroadcastChannel(OFFLINE_ENABLED_CHANNEL);
    offlineEnabledChannelInstance.onmessage = (event) => {
      const data = event.data as { type?: unknown; value?: unknown } | null;
      if (data?.type === "offline-enabled" && typeof data.value === "boolean") {
        for (const listener of offlineEnabledListeners) listener(data.value);
      }
    };
  }
  return offlineEnabledChannelInstance;
}

export function getStoredOfflineCapShare(): number {
  if (typeof window === "undefined") return OFFLINE_SETTINGS_DEFAULTS.capShare;
  const stored = localStore().getItem(OFFLINE_CAP_SHARE_STORAGE_KEY);
  if (stored === null) return OFFLINE_SETTINGS_DEFAULTS.capShare;
  return normalizeCapShare(Number(stored));
}

export function getStoredOfflinePrefetchEnabled(): boolean {
  if (typeof window === "undefined") {
    return OFFLINE_SETTINGS_DEFAULTS.prefetchEnabled;
  }
  const stored = localStore().getItem(OFFLINE_PREFETCH_ENABLED_STORAGE_KEY);
  if (stored === "true") return true;
  if (stored === "false") return false;
  return OFFLINE_SETTINGS_DEFAULTS.prefetchEnabled;
}

export function getStoredOfflineAllowMobileData(): boolean {
  if (typeof window === "undefined") {
    return OFFLINE_SETTINGS_DEFAULTS.allowMobileData;
  }
  const stored = localStore().getItem(OFFLINE_ALLOW_MOBILE_DATA_STORAGE_KEY);
  if (stored === "true") return true;
  if (stored === "false") return false;
  return OFFLINE_SETTINGS_DEFAULTS.allowMobileData;
}

export function getStoredOfflineEnabled(): boolean {
  if (typeof window === "undefined") return OFFLINE_ENABLED_DEFAULT;
  const stored = localStore().getItem(OFFLINE_ENABLED_STORAGE_KEY);
  if (stored === "true") return true;
  if (stored === "false") return false;
  return OFFLINE_ENABLED_DEFAULT;
}

export function getStoredOfflineSettings(): OfflineSettings {
  return {
    capShare: getStoredOfflineCapShare(),
    prefetchEnabled: getStoredOfflinePrefetchEnabled(),
    allowMobileData: getStoredOfflineAllowMobileData(),
  };
}

export function setStoredOfflineCapShare(next: number): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeCapShare(next);
  localStore().setItem(OFFLINE_CAP_SHARE_STORAGE_KEY, String(normalized));
  for (const listener of offlineCapShareListeners) listener(normalized);
  void writeOfflineSetting("capShare", normalized).catch(() => {});
}

export function setStoredOfflinePrefetchEnabled(next: boolean): void {
  if (typeof window === "undefined") return;
  localStore().setItem(OFFLINE_PREFETCH_ENABLED_STORAGE_KEY, String(next));
  for (const listener of offlinePrefetchEnabledListeners) listener(next);
  void writeOfflineSetting("prefetchEnabled", next).catch(() => {});
}

export function setStoredOfflineAllowMobileData(next: boolean): void {
  if (typeof window === "undefined") return;
  localStore().setItem(OFFLINE_ALLOW_MOBILE_DATA_STORAGE_KEY, String(next));
  for (const listener of offlineAllowMobileDataListeners) listener(next);
  void writeOfflineSetting("allowMobileData", next).catch(() => {});
}

export function setStoredOfflineEnabled(next: boolean): void {
  if (typeof window === "undefined") return;
  localStore().setItem(OFFLINE_ENABLED_STORAGE_KEY, String(next));
  for (const listener of offlineEnabledListeners) listener(next);
  void import("./offline/offlineSettings").then((s) => s.writeOfflineEnabled(next)).catch(() => {});
  const channel = offlineEnabledChannel();
  if (channel !== null) {
    try {
      channel.postMessage({ type: "offline-enabled", value: next });
    } catch {
      // Broadcast failures never block the local write.
    }
  }
}

export function subscribeOfflineCapShare(
  listener: OfflineCapShareListener
): () => void {
  offlineCapShareListeners.add(listener);
  return () => offlineCapShareListeners.delete(listener);
}

export function subscribeOfflinePrefetchEnabled(
  listener: OfflineBooleanListener
): () => void {
  offlinePrefetchEnabledListeners.add(listener);
  return () => offlinePrefetchEnabledListeners.delete(listener);
}

export function subscribeOfflineAllowMobileData(
  listener: OfflineBooleanListener
): () => void {
  offlineAllowMobileDataListeners.add(listener);
  return () => offlineAllowMobileDataListeners.delete(listener);
}

export function subscribeOfflineEnabled(
  listener: OfflineBooleanListener
): () => void {
  offlineEnabledChannel();
  offlineEnabledListeners.add(listener);
  return () => offlineEnabledListeners.delete(listener);
}
