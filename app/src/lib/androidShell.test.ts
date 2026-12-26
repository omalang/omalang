import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installAndroidShell } from "./androidShell";
import { APPEARANCE_CHANGE_EVENT, storeAppearance, storeMode } from "./appearance/runtime";
import { DEV_MARK_COLOR } from "./devMark";
import { applyTheme, THEME_CHANGE_EVENT } from "./settings";

const { getPlatform, isNativePlatform, setStyle } = vi.hoisted(() => ({
  getPlatform: vi.fn(),
  isNativePlatform: vi.fn(),
  setStyle: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform, isNativePlatform },
  registerPlugin: (name: string) => name === "SystemBars" ? { setStyle } : undefined,
}));

const LOOKS = [
  ["storybook", "light", false, "#f3f6ec"],
  ["storybook", "dark", true, "#0e1a14"],
  ["gruvbox", "light", false, "#fbf1c7"],
  ["gruvbox", "dark", true, "#282828"],
] as const;

let dispose: (() => void) | undefined;

beforeEach(() => {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  const stored = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
  vi.stubGlobal("document", {
    documentElement: {
      style: {},
      classList: {
        contains: (name: string) => classes.has(name),
        toggle: (name: string, enabled: boolean) => enabled ? classes.add(name) : classes.delete(name),
      },
      getAttribute: (name: string) => attributes.get(name) ?? null,
      setAttribute: (name: string, value: string) => { attributes.set(name, value); },
      removeAttribute: (name: string) => { attributes.delete(name); },
    },
    head: {
      querySelector: vi.fn().mockReturnValue({ name: "theme-color", content: DEV_MARK_COLOR }),
    },
    elementFromPoint: vi.fn(),
    querySelector: vi.fn().mockReturnValue(null),
    querySelectorAll: vi.fn().mockReturnValue([]),
  });
  getPlatform.mockReturnValue("android");
  isNativePlatform.mockReturnValue(true);
  setStyle.mockClear();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function showLook(appearance: "storybook" | "gruvbox", mode: "light" | "dark"): void {
  storeAppearance(appearance);
  storeMode(mode);
}

it("asks without layout, closes the top modal through cancel and falls through when no modal is open", () => {
  function modal() {
    return Object.assign(new EventTarget(), {
      open: true,
      closest(selector: string) {
        expect(selector).toBe("dialog[open]:modal");
        return this.open ? this : null;
      },
      close() { this.open = false; },
    });
  }
  const top = modal();
  const lower = modal();
  const cancel = vi.fn((event: Event) => {
    event.preventDefault();
    top.open = false;
  });
  top.addEventListener("cancel", cancel);
  // DOM order differs from top-layer order: `top` comes first in the DOM but is shown over `lower`.
  const openModals = () => [top, lower].filter((dialog) => dialog.open);
  vi.mocked(document.querySelectorAll).mockImplementation((selector: string) => {
    expect(selector).toBe("dialog[open]:modal");
    return openModals() as unknown as NodeListOf<Element>;
  });
  vi.mocked(document.querySelector).mockImplementation((selector: string) => {
    expect(selector).toBe("dialog[open]:modal");
    return (openModals()[0] ?? null) as unknown as Element | null;
  });
  vi.mocked(document.elementFromPoint).mockImplementation(() =>
    (top.open ? top : lower.open ? lower : null) as unknown as Element | null);
  dispose = installAndroidShell();
  expect(window.__omalangHasModal?.()).toBe(true);
  expect(window.__omalangHasModal?.()).toBe(true);
  expect(document.elementFromPoint).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  expect(top.open).toBe(true);
  // Two stacked modals: the hit test picks the one on top.
  expect(window.__omalangBack?.()).toBe(true);
  expect(document.elementFromPoint).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
  expect(lower.open).toBe(true);
  // One modal left: it closes without another hit test.
  expect(window.__omalangHasModal?.()).toBe(true);
  expect(window.__omalangBack?.()).toBe(true);
  expect(lower.open).toBe(false);
  expect(document.elementFromPoint).toHaveBeenCalledOnce();
  expect(window.__omalangHasModal?.()).toBe(false);
  expect(window.__omalangBack?.()).toBe(false);
  dispose?.();
  dispose = undefined;
  expect(window.__omalangHasModal).toBeUndefined();
  expect(window.__omalangBack).toBeUndefined();
});

it("syncs the resolved theme to Android on startup and mode changes", () => {
  applyTheme("dark");
  dispose = installAndroidShell();
  storeMode("light");
  applyTheme("dark");
  expect(setStyle.mock.calls).toEqual([
    [{ dark: true, color: "#0e1a14" }],
    [{ dark: false, color: "#f3f6ec" }],
    [{ dark: false, color: "#f3f6ec" }],
    [{ dark: true, color: "#0e1a14" }],
  ]);
});

it.each(LOOKS)("sends the %s %s page color at start", (appearance, mode, dark, color) => {
  showLook(appearance, mode);
  dispose = installAndroidShell();
  expect(setStyle.mock.calls).toEqual([[{ dark, color }]]);
});

it.each(LOOKS)("sends the %s %s page color after a look change", (appearance, mode, dark, color) => {
  showLook(appearance === "storybook" ? "gruvbox" : "storybook", mode);
  dispose = installAndroidShell();
  setStyle.mockClear();
  storeAppearance(appearance);
  expect(setStyle.mock.calls.at(-1)).toEqual([{ dark, color }]);
});

it.each(LOOKS)("sends the %s %s page color after a light/dark change", (appearance, mode, dark, color) => {
  showLook(appearance, mode === "light" ? "dark" : "light");
  dispose = installAndroidShell();
  setStyle.mockClear();
  storeMode(mode);
  expect(setStyle.mock.calls.at(-1)).toEqual([{ dark, color }]);
});

it("sends the look's color in the development version, not the orange DEV color", () => {
  vi.stubEnv("NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", "1");
  showLook("gruvbox", "dark");
  dispose = installAndroidShell();
  expect(setStyle.mock.calls).toEqual([[{ dark: true, color: "#282828" }]]);
  expect(setStyle.mock.calls[0]?.[0]).not.toEqual(expect.objectContaining({ color: DEV_MARK_COLOR }));
});

it("sends nothing after cleanup", () => {
  showLook("storybook", "light");
  dispose = installAndroidShell();
  dispose?.();
  dispose = undefined;
  setStyle.mockClear();
  storeAppearance("gruvbox");
  storeMode("dark");
  applyTheme("light");
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  window.dispatchEvent(new Event(APPEARANCE_CHANGE_EVENT));
  expect(setStyle).not.toHaveBeenCalled();
});

it.each([["web", false], ["ios", true]])("leaves the %s shell alone", (platform, native) => {
  getPlatform.mockReturnValue(platform);
  isNativePlatform.mockReturnValue(native);
  expect(installAndroidShell()).toBeUndefined();
  applyTheme("dark");
  expect(setStyle).not.toHaveBeenCalled();
  expect(window.__omalangBack).toBeUndefined();
  expect(window.__omalangHasModal).toBeUndefined();
});
