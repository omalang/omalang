/**
 * The DEV banner in a browser, with the real first-paint script, the real rule and the real component on one
 * shared markup, as in the static export: the website shows it, the native apps never do, not even before the
 * app's code arrives, and there the space above the page is closed.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DevBanner } from "./DevBanner";

const appRoot = fileURLToPath(new URL("../../", import.meta.url));
let browser: Browser;
let html: (boot: string) => string;
let bootScript: string;
let script: string;

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", "1");
  const [{ buildAppearanceBootScript }, { APPEARANCE_POLICY }] = await Promise.all([import("@/lib/appearance/boot"), import("@/lib/appearance/policy")]);
  const rule = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8").match(/^html\[data-native-shell\].*$/m)?.[0];
  bootScript = buildAppearanceBootScript(APPEARANCE_POLICY);
  const banner = renderToString(<DevBanner />);
  html = (boot) => `<!doctype html><html><head><style>@layer utilities { .flex { display: flex } } body { margin: 0 } main { height: calc(100vh - var(--app-banner-height, 0px)) } ${rule}</style>
    <script>${boot}</script></head><body><div id="root" style="display:contents">${banner}</div><main></main></body></html>`;
  vi.unstubAllEnvs();
  const { outputFiles } = await build({
    absWorkingDir: appRoot,
    stdin: {
      resolveDir: appRoot,
      loader: "tsx",
      contents: `
        import { useEffect } from "react";
        import { hydrateRoot } from "react-dom/client";
        import { DevBanner } from "./src/components/DevBanner";
        window.problems = [];
        function Ready() { useEffect(() => { window.ready = true; }, []); return null; }
        hydrateRoot(document.getElementById("root"), <><DevBanner /><Ready /></>, { onRecoverableError: (error) => window.problems.push(String(error)) });
      `,
    },
    alias: { "@": "./src" },
    bundle: true,
    write: false,
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "process.env.NEXT_PUBLIC_POLKU_PREVIEW_FEATURES": JSON.stringify("1"),
      "process.env": "{}",
    },
  });
  script = outputFiles[0]!.text;
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath() });
}, 20_000);
afterAll(async () => { await browser?.close(); });

async function open(address: string, bridge: "android" | "ios" | null) {
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  // Chromium cannot navigate to capacitor://. Give both real scripts the iPhone's
  // location while the browser still lays out and hydrates the shared markup.
  const capacitor = address.startsWith("capacitor:");
  const atAddress = (source: string) => capacitor ? `(function(location) {
    const window = new Proxy(globalThis, { get(target, key) {
      return key === "location" ? location : target[key];
    } });
    ${source}
  })(new URL(${JSON.stringify(address)}));` : source;
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html(atAddress(bootScript)) }));
  if (bridge === "android") await page.addInitScript(() => { Object.assign(window, { androidBridge: {} }); });
  if (bridge === "ios") await page.addInitScript(() => { Object.assign(window, { webkit: { messageHandlers: { bridge: {} } } }); });
  await page.goto(capacitor ? "https://localhost/" : address);
  const see = () => page.evaluate(() => {
    const main = document.querySelector("main")!.getBoundingClientRect();
    return {
      banner: document.querySelector("[data-dev-banner]")!.getBoundingClientRect().height,
      part: document.documentElement.style.getPropertyValue("--app-banner-height"),
      page: [main.top, main.bottom],
    };
  });
  const before = await see();
  await page.addScriptTag({ content: atAddress(script) });
  await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready);
  const after = await see();
  const problems = await page.evaluate(() => (window as unknown as { problems: string[] }).problems);
  await page.close();
  return { before: before.banner, after, problems };
}

describe("the DEV banner on one shared export", () => {
  it("stands above the page on the website, which makes room for it", async () => {
    expect(await open("https://omalang-dev.example/", null)).toEqual({
      before: 22, after: { banner: 22, part: "22px", page: [22, 800] }, problems: [],
    });
  });

  it("keeps the web banner when the iPhone bridge is present at the Android address", async () => {
    expect(await open("https://localhost/", "ios")).toEqual({
      before: 22, after: { banner: 22, part: "22px", page: [22, 800] }, problems: [],
    });
  });

  it.each([
    ["Android", "https://localhost/", "android"],
    ["iPhone", "capacitor://localhost/", "ios"],
    ["desktop", "https://polku.localhost/", null],
  ] as const)("is never drawn in the %s app, and the page takes its space", async (_, address, bridge) => {
    expect(await open(address, bridge)).toEqual({
      before: 0, after: { banner: 0, part: "", page: [0, 800] }, problems: [],
    });
  });
});
