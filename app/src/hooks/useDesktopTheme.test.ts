import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useSyncExternalStore } from "react";
import { storeFollowSystemTheme, useDesktopTheme, useFollowSystemTheme } from "./useDesktopTheme";

const product = vi.hoisted(() => ({ id: "omalang" }));
vi.mock("@/lib/product", () => ({ PRODUCT: product }));
vi.mock("react", () => ({
  useEffect: vi.fn(),
  useSyncExternalStore: vi.fn((_subscribe, snapshot: () => boolean | null) => snapshot()),
}));

const KEY = "polku-desktop-system-theme";

function setup(protocol = "polku:", host = "localhost", platform = "Linux x86_64") {
  const values = new Map<string, string>();
  const window = Object.assign(new EventTarget(), {
    location: { protocol, host },
    navigator: { platform },
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  const link = { href: "", id: "", rel: "", remove: vi.fn() };
  const append = vi.fn();
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", { createElement: vi.fn(() => link), head: { append } });
  return { window, values, link, append };
}

function mount(path = "/settings"): void | (() => void) {
  useDesktopTheme(path);
  return vi.mocked(useEffect).mock.calls.at(-1)?.[0]();
}

beforeEach(() => {
  vi.clearAllMocks();
  product.id = "omalang";
});
afterEach(() => vi.unstubAllGlobals());

describe("desktop system theme", () => {
  it("adds one same-origin stylesheet and removes it when the effect is cleaned up", () => {
    const { append, link } = setup();
    expect(useFollowSystemTheme()).toBe(true);
    const remove = mount();
    expect(append).toHaveBeenCalledExactlyOnceWith(link);
    expect(link).toMatchObject({
      id: "polku-system-theme",
      href: "/__desktop/theme.css",
      rel: "stylesheet",
    });
    remove?.();
    expect(link.remove).toHaveBeenCalledOnce();
  });

  it.each([
    ["https:", "example.com", "Linux x86_64"],
    ["https:", "polku.localhost", "Win32"],
    ["polku:", "localhost", "MacIntel"],
  ])("has no setting or stylesheet on %s %s %s", (scheme, host, platform) => {
    const { append, values } = setup(scheme, host, platform);
    expect(useFollowSystemTheme()).toBeNull();
    storeFollowSystemTheme(false);
    mount();
    expect(values.size).toBe(0);
    expect(append).not.toHaveBeenCalled();
  });

  it("persists opting out on this device and notifies the mounted hook", () => {
    const { values, append } = setup();
    useFollowSystemTheme();
    const update = vi.fn();
    const subscribe = vi.mocked(useSyncExternalStore).mock.calls.at(-1)?.[0];
    const unsubscribe = subscribe?.(update);
    storeFollowSystemTheme(false);
    expect(update).toHaveBeenCalledOnce();
    expect(values.get(KEY)).toBe("off");
    expect(useFollowSystemTheme()).toBe(false);
    mount();
    expect(append).not.toHaveBeenCalled();
    unsubscribe?.();
    storeFollowSystemTheme(true);
    expect(update).toHaveBeenCalledOnce();
    expect(values.has(KEY)).toBe(false);
    expect(useFollowSystemTheme()).toBe(true);
  });

  it("has no switch or stylesheet in the YKIPolku Linux shell", () => {
    product.id = "ykipolku";
    const { append } = setup();
    expect(useFollowSystemTheme()).toBeNull();
    mount();
    expect(append).not.toHaveBeenCalled();
  });

  it("leaves the reset page in the product's default colours", () => {
    const { append } = setup();
    mount("/settings/reset-appearance");
    expect(append).not.toHaveBeenCalled();
  });
});
