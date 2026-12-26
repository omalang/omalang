import { Capacitor } from "@capacitor/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAppearanceBootScript } from "./appearance/boot";
import { APPEARANCE_POLICY } from "./appearance/policy";
import { isDesktopShell } from "./desktopShell";
import { isNativeShell, NATIVE_SHELL_ATTRIBUTE } from "./nativeShell";

const site = { protocol: "https:", host: "omalang.example" };
const mobile = { protocol: "https:", host: "localhost" };

const PLACES = [
  { name: "the website", native: false, location: site, page: {} },
  { name: "a local web server", native: false, location: { protocol: "http:", host: "localhost:3000" }, page: {} },
  { name: "the app's address in a browser", native: false, location: mobile, page: {} },
  { name: "a web view of another iPhone app", native: false, location: site, page: { webkit: { messageHandlers: {} } } },
  { name: "Android", native: true, location: mobile, page: { androidBridge: { postMessage() {} } } },
  { name: "iPhone", native: true, location: { protocol: "capacitor:", host: "localhost" }, page: { webkit: { messageHandlers: { bridge: {} } } } },
  { name: "Mac and Linux", native: true, location: { protocol: "polku:", host: "localhost" }, page: {} },
  { name: "Windows", native: true, location: { protocol: "https:", host: "polku.localhost" }, page: {} },
  { name: "the website with the iPhone bridge", native: false, capacitor: true, location: site, page: { webkit: { messageHandlers: { bridge: {} } } } },
  { name: "the website with the Android bridge", native: false, capacitor: true, location: site, page: { androidBridge: { postMessage() {} } } },
  { name: "another port on localhost with the Android bridge", native: false, capacitor: true, location: { protocol: "https:", host: "localhost:3000" }, page: { androidBridge: { postMessage() {} } } },
  { name: "another port on localhost with the iPhone bridge", native: false, capacitor: true, location: { protocol: "capacitor:", host: "localhost:3000" }, page: { webkit: { messageHandlers: { bridge: {} } } } },
];

function stubPlace({ location, page }: (typeof PLACES)[number]) {
  const window = { location, ...page };
  vi.stubGlobal("window", window);
  // @capacitor/core reads the bridge from the global object itself.
  for (const [name, value] of Object.entries(page)) vi.stubGlobal(name, value);
}

describe("isNativeShell", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(PLACES)("$name: $native, as the shells' own checks say", (place) => {
    stubPlace(place);
    expect(isNativeShell()).toBe(place.native);
    const shells = Capacitor.isNativePlatform() || isDesktopShell();
    if ("capacitor" in place && place.capacitor) {
      expect(shells).toBe(true);
      expect(shells).not.toBe(place.native);
    } else {
      expect(shells).toBe(place.native);
    }
  });

  it("is false with no window or no address", () => {
    vi.stubGlobal("window", undefined);
    expect(isNativeShell()).toBe(false);
    vi.stubGlobal("window", {});
    expect(isNativeShell()).toBe(false);
  });

  it.each(PLACES)("says the same in the dev channel's first-paint script: $name", (place) => {
    vi.stubEnv("NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", "1");
    stubPlace(place);
    const marks: string[] = [];
    vi.stubGlobal("document", { documentElement: { setAttribute: (name: string) => marks.push(name) } });
    new Function(buildAppearanceBootScript(APPEARANCE_POLICY))();
    expect(marks.includes(NATIVE_SHELL_ATTRIBUTE)).toBe(place.native);
  });

  it("is in no other build's first-paint script", () => {
    const script = () => buildAppearanceBootScript(APPEARANCE_POLICY);
    vi.stubEnv("NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", "0");
    expect(script()).not.toContain(NATIVE_SHELL_ATTRIBUTE);
    vi.stubEnv("NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", "1");
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRIVATE_ALPHA", "1");
    expect(script()).not.toContain(NATIVE_SHELL_ATTRIBUTE);
  });
});
