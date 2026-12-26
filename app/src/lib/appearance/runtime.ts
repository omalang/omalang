/**
 * The appearance while the app is open: read what is stored, resolve it with
 * the product's policy (resolve.ts, the same function the boot script runs),
 * and show it by setting attributes on <html>. A change never remounts
 * anything: typed text, the caret and focus stay.
 *
 * Stored on the device, never on the account:
 *   mode        language-app-theme   "light" | "dark"; absent = follow the device
 *   appearance  polku-appearance     {"v":1,"id":"<appearance id>"}
 *               or {"v":1,"id":"language"}: the palette of the course language
 *   fonts       polku-fonts          {"v":1,"preset":"book","target":"serif","meaning":"sans"}
 *               the "Reading font" preset and the two advanced faces, stored apart
 *   course      polku-course         the course language code, a copy for the boot script
 *   scenery     polku-scenery        "off"; absent = on
 *   advanced    polku-advanced       "on"; absent = off
 *
 * When storage is blocked, a choice lasts for the page session: it is held in
 * this module and lost on reload.
 */
import { isDesktopShell } from "../desktopShell";
import { localStore } from "../safeStorage";
import { syncThemeColor } from "../themeColor";
import {
  ADVANCED_STORAGE_KEY,
  APPEARANCE_STORAGE_KEY,
  COURSE_RECORD_KEY,
  FONTS_STORAGE_KEY,
  FONT_PRESETS,
  LANGUAGE_THEME,
  MODE_STORAGE_KEY,
  RESET_APPEARANCE_PATH,
  SCENERY_STORAGE_KEY,
  isAppearanceId,
  type AppearanceId,
  type FontKind,
  type FontPair,
  type FontPreset,
  type Mode,
} from "./ids";
import { APPEARANCE_POLICY } from "./policy";
import { resolveAppearance, type AppearancePolicy, type AppearanceResolution } from "./resolve";

/** Window event: something about the appearance on <html> changed. */
export const APPEARANCE_CHANGE_EVENT = "polku-appearance-change";
/** The app's existing theme event; every mode control already listens to it. */
const THEME_CHANGE_EVENT = "polku-theme-change";

const WATCHED_KEYS = [
  MODE_STORAGE_KEY,
  APPEARANCE_STORAGE_KEY,
  FONTS_STORAGE_KEY,
  COURSE_RECORD_KEY,
  SCENERY_STORAGE_KEY,
  ADVANCED_STORAGE_KEY,
] as const;
type WatchedKey = (typeof WATCHED_KEYS)[number];

/** Choices held for the page session when a write to storage throws. */
const session = new Map<WatchedKey, string | null>();

function read(key: WatchedKey): string | null {
  if (session.has(key)) return session.get(key) ?? null;
  try {
    return localStore().getItem(key);
  } catch {
    return null;
  }
}

function write(key: WatchedKey, value: string | null): void {
  try {
    if (value === null) localStore().removeItem(key);
    else localStore().setItem(key, value);
    session.delete(key);
  } catch {
    session.set(key, value);
  }
}

/** true in Omalang's own window on desktop Linux, as useDesktopTheme.ts's eligible() sees it. */
function onDesktopLinux(): boolean {
  if (typeof window === "undefined") return false;
  return (
    isDesktopShell() &&
    typeof window.navigator?.platform === "string" &&
    window.navigator.platform.startsWith("Linux")
  );
}

/** true or false when the device states a preference; null when it gives none. */
export function deviceDark(): boolean | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  try {
    return !!window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return null;
  }
}

/** What should show now, from storage, the device and the product's policy. */
export function currentResolution(policy: AppearancePolicy = APPEARANCE_POLICY): AppearanceResolution {
  const desktopLinux = onDesktopLinux();
  if (typeof window === "undefined") {
    return resolveAppearance(policy, {
      storedMode: null,
      storedAppearance: null,
      storedFonts: null,
      courseLanguage: null,
      deviceDark: null,
      desktopLinux,
    });
  }
  return resolveAppearance(policy, {
    storedMode: read(MODE_STORAGE_KEY),
    storedAppearance: read(APPEARANCE_STORAGE_KEY),
    storedFonts: read(FONTS_STORAGE_KEY),
    storedScenery: read(SCENERY_STORAGE_KEY),
    storedAdvanced: read(ADVANCED_STORAGE_KEY),
    courseLanguage: read(COURSE_RECORD_KEY),
    deviceDark: deviceDark(),
    safePage: onResetPage(),
    desktopLinux,
  });
}

/**
 * The reset page uses product defaults. Every mode control checks for it first. On that
 * page a mode control must not store or show a mode of its own.
 */
export function onResetPage(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (window.location?.pathname ?? "").indexOf(RESET_APPEARANCE_PATH) === 0;
  } catch {
    return false;
  }
}

/** Native controls and scrollbars follow the mode. */
export function setColorScheme(root: HTMLElement, mode: Mode): void {
  if (root.style) root.style.colorScheme = mode;
}

/** Show a resolution on <html> and announce it. Attributes only. */
export function applyResolution(next: AppearanceResolution): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.toggle("dark", next.mode === "dark");
  setColorScheme(root, next.mode);
  if (typeof root.setAttribute === "function") {
    root.setAttribute("data-appearance", next.appearance);
    root.setAttribute("data-look-family", next.lookFamily);
    root.setAttribute("data-font-target", next.fonts.target);
    root.setAttribute("data-font-meaning", next.fonts.meaning);
    root.setAttribute("data-font-uk-text", next.ukTextFont);
    if (next.scenery) root.removeAttribute?.("data-scenery");
    else root.setAttribute("data-scenery", "off");
  }
  syncThemeColor();
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
    window.dispatchEvent(new Event(APPEARANCE_CHANGE_EVENT));
  }
}

/** Resolve again from what is stored and show it. */
export function refreshAppearance(): AppearanceResolution {
  const next = currentResolution();
  applyResolution(next);
  return next;
}

/* ── Mode ───────────────────────────────────────────────────────────────── */

export type ModeChoice = Mode | "device";

/** What the learner chose: light, dark, or to follow the device (nothing stored). */
export function getModeChoice(): ModeChoice {
  const stored = read(MODE_STORAGE_KEY);
  return stored === "light" || stored === "dark" ? stored : "device";
}

/** An explicit mode. It wins until the learner picks "follow the device". */
export function storeMode(mode: Mode): void {
  write(MODE_STORAGE_KEY, mode);
  refreshAppearance();
}

/** Follow the device: the key is removed, so old clients and a rollback read "not set". */
export function clearStoredMode(): void {
  write(MODE_STORAGE_KEY, null);
  refreshAppearance();
}

/* ── Appearance ─────────────────────────────────────────────────────────── */

/** What the learner may store as the appearance: one appearance, or "Language theme". */
export type AppearanceChoice = AppearanceId | typeof LANGUAGE_THEME;

/** The learner's stored appearance choice, or null when none is stored or it is unknown. */
export function getAppearanceChoice(): AppearanceChoice | null {
  const raw = read(APPEARANCE_STORAGE_KEY);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const { v, id } = value as { v?: unknown; id?: unknown };
    if (v !== 1) return null;
    return id === LANGUAGE_THEME || isAppearanceId(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Pick an appearance, or "Language theme". Mode, fonts and every other choice
 * are left alone. There is one appearance choice: a new pick replaces the old
 * one, a stored choice of a language's colours included.
 */
export function storeAppearance(id: AppearanceChoice): void {
  write(APPEARANCE_STORAGE_KEY, JSON.stringify({ v: 1, id }));
  refreshAppearance();
}

/** Back to the default: the course language's appearance, or the product's. */
export function clearStoredAppearance(): void {
  write(APPEARANCE_STORAGE_KEY, null);
  refreshAppearance();
}

/**
 * The card that Settings checks in the basic list: "Language theme" while the
 * palette comes from the course language (by choice, or by default), else the
 * appearance that shows. A language's colours picked by name are not in that
 * list; they are checked in the advanced mode's list.
 */
export function appearancePick(policy: AppearancePolicy = APPEARANCE_POLICY): AppearanceChoice {
  const shown = currentResolution(policy);
  const followsCourse = shown.sources.appearance === "language" || shown.sources.appearance === "course";
  return followsCourse && Object.keys(policy.languageTheme).length > 0 ? LANGUAGE_THEME : shown.appearance;
}

/**
 * true for a stored choice this version cannot show: an unreadable value, an appearance of another version, or one this
 * product does not offer. The value stays stored until a new pick replaces it.
 */
export function appearanceUnavailable(policy: AppearancePolicy = APPEARANCE_POLICY): boolean {
  if (typeof window === "undefined" || read(APPEARANCE_STORAGE_KEY) === null) return false;
  const choice = getAppearanceChoice();
  if (choice === null) return true;
  if (choice === LANGUAGE_THEME) return Object.keys(policy.languageTheme).length === 0;
  return !(choice in policy.offered);
}

/* ── Fonts ──────────────────────────────────────────────────────────────── */

interface StoredFonts {
  preset?: FontPreset;
  target?: FontKind;
  meaning?: FontKind;
}

const isKind = (value: unknown): value is FontKind => value === "serif" || value === "sans" || value === "mono";
const isPreset = (value: unknown): value is FontPreset => (FONT_PRESETS as readonly unknown[]).includes(value);

/** The stored font values that are readable; an unknown value is dropped, not kept. */
function storedFonts(): StoredFonts {
  const raw = read(FONTS_STORAGE_KEY);
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || (value as { v?: unknown }).v !== 1) return {};
    const { preset, target, meaning } = value as Record<string, unknown>;
    const out: StoredFonts = {};
    if (isPreset(preset)) out.preset = preset;
    if (isKind(target)) out.target = target;
    if (isKind(meaning)) out.meaning = meaning;
    return out;
  } catch {
    return {};
  }
}

/**
 * Set the face for one kind of text (the advanced level). The other kind and
 * the preset stay as stored. A colour choice never changes it.
 */
export function storeFont(kind: keyof FontPair, face: FontKind): void {
  write(FONTS_STORAGE_KEY, JSON.stringify({ v: 1, ...storedFonts(), [kind]: face }));
  refreshAppearance();
}

/** The stored "Reading font" preset, or null when none is stored. */
export function getFontPreset(): FontPreset | null {
  return storedFonts().preset ?? null;
}

/**
 * The "Reading font" preset whose pair shows now, or null when the pair that
 * shows is no preset's (faces picked one by one in the advanced mode).
 */
export function shownFontPreset(policy: AppearancePolicy = APPEARANCE_POLICY): FontPreset | null {
  const { target, meaning } = currentResolution(policy).fonts;
  for (const preset of FONT_PRESETS) {
    const pair = policy.presets[preset];
    if (pair && pair.target === target && pair.meaning === meaning) return preset;
  }
  return null;
}

/**
 * Pick a "Reading font" preset. With the advanced mode off, the advanced
 * faces stay stored, apart from it.
 */
export function storeFontPreset(preset: FontPreset): void {
  // Faces that apply would mask the preset, so the pick replaces them.
  const kept = currentResolution().sources.fonts === "explicit" ? {} : storedFonts();
  write(FONTS_STORAGE_KEY, JSON.stringify({ v: 1, ...kept, preset }));
  refreshAppearance();
}

/** "Use the theme’s font": forget the Reading font preset; faces picked in the advanced mode stay stored. */
export function clearFontPreset(): void {
  const { preset: _drop, ...kept } = storedFonts();
  write(FONTS_STORAGE_KEY, Object.keys(kept).length ? JSON.stringify({ v: 1, ...kept }) : null);
  refreshAppearance();
}

export function clearStoredFonts(): void {
  write(FONTS_STORAGE_KEY, null);
  refreshAppearance();
}

/* ── Scenery, advanced mode, reset ──────────────────────────────────────── */

/** Scenery on or off. On stores nothing: the key is removed. */
export function storeScenery(on: boolean): void {
  write(SCENERY_STORAGE_KEY, on ? null : "off");
  refreshAppearance();
}

/**
 * The advanced mode on or off. Turning it off stops the advanced choices from
 * applying and keeps them stored. Turning it on restores them.
 */
export function storeAdvancedMode(on: boolean): void {
  write(ADVANCED_STORAGE_KEY, on ? "on" : null);
  refreshAppearance();
}

/** Whether the advanced mode's switch is on (stored), whatever the product does with it. */
export function getAdvancedMode(): boolean {
  return read(ADVANCED_STORAGE_KEY) === "on";
}

/**
 * Reset appearance: clears the mode, the appearance, the
 * font choices and the advanced values; scenery goes back on and the advanced
 * mode off. The course record, the course and all progress are untouched.
 */
export function resetAppearance(): void {
  write(MODE_STORAGE_KEY, null);
  write(APPEARANCE_STORAGE_KEY, null);
  write(FONTS_STORAGE_KEY, null);
  write(SCENERY_STORAGE_KEY, null);
  write(ADVANCED_STORAGE_KEY, null);
  refreshAppearance();
}

/* ── Course ─────────────────────────────────────────────────────────────── */

/**
 * The course language changed (a switch, a sign-in, a sign-out). The record is
 * a device copy for the boot script, which runs before the app knows the
 * account. Choices are untouched; the default is resolved again, and shows at
 * the switch.
 */
export function recordCourseLanguage(language: string): void {
  if (typeof window === "undefined") return;
  if (read(COURSE_RECORD_KEY) === language) return;
  write(COURSE_RECORD_KEY, language);
  refreshAppearance();
}

/** The course language recorded on this device, or null. */
export function courseLanguage(): string | null {
  if (typeof window === "undefined") return null;
  return read(COURSE_RECORD_KEY);
}

/* ── Following changes ──────────────────────────────────────────────────── */

/** useSyncExternalStore's subscribe: runs after every change on <html>. */
export function subscribeAppearance(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(APPEARANCE_CHANGE_EVENT, onChange);
  return () => window.removeEventListener(APPEARANCE_CHANGE_EVENT, onChange);
}

/** What <html> shows now. The boot script set it before first paint. */
export function shownAppearance(): AppearanceId | null {
  if (typeof document === "undefined") return null;
  const id = document.documentElement.getAttribute("data-appearance");
  return isAppearanceId(id) ? id : null;
}

let installed = false;

/**
 * Installed once at app start (AppBootstrap), not per control:
 *  - the device changes its mode: shown only where the product follows the
 *    device and no mode is stored (the resolver decides);
 *  - another tab changes a choice: shown here in place.
 * Returns the uninstall, for tests.
 */
export function installAppearanceListeners(): () => void {
  if (typeof window === "undefined" || installed) return () => {};
  installed = true;
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && !(WATCHED_KEYS as readonly string[]).includes(event.key)) return;
    refreshAppearance();
  };
  const onDevice = () => {
    refreshAppearance();
  };
  window.addEventListener("storage", onStorage);
  let media: MediaQueryList | null = null;
  try {
    media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    media?.addEventListener?.("change", onDevice);
  } catch {
    media = null;
  }
  return () => {
    installed = false;
    window.removeEventListener("storage", onStorage);
    media?.removeEventListener?.("change", onDevice);
  };
}

/** Test seam: forget the session-held choices. */
export function resetAppearanceSessionForTests(): void {
  session.clear();
  installed = false;
}
