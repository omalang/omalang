import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ANDROID_UPDATE_TEXT, type AndroidUpdateSnapshot } from "@/lib/androidUpdate";
import {
  AndroidUpdateHome,
  AndroidUpdateHomeView,
  AndroidUpdateSettings,
  AndroidUpdateSettingsView,
} from "./AndroidUpdate";

declare global {
  interface Window {
    harness: {
      mountSettings(look: "lakeland" | "classic", withHome?: boolean): Promise<void>;
      mountHome(current?: boolean): Promise<void>;
      mountMarker(reviewMode: boolean): Promise<void>;
      start(installedCode: number, pending?: boolean): Promise<void>;
    };
    update: any;
    fakeNative?: boolean;
    fakeOnline?: boolean;
    networkAttempts?: number;
    installedCode?: number;
    intentLog: {
      getInfo: number;
      fetchLatest: Array<{ cancel?: boolean } | null>;
      openDownloadPage: number;
    };
    latestReply?: unknown;
    latestPending?: boolean;
    resolvePending?: (value: unknown) => void;
    openReply?: unknown;
    fakePlugin?: unknown;
    fakeRegisterPlugin?: (name: string) => unknown;
    dispose?: () => void;
  }
}

function source(relativePath: string): string {
  return readFileSync(join(process.cwd(), "src", relativePath), "utf8");
}

function snapshot(over: Partial<AndroidUpdateSnapshot> = {}): AndroidUpdateSnapshot {
  return {
    available: true,
    installedCode: 100200,
    on: true,
    opened: true,
    lastAutoAt: null,
    dismissedCode: null,
    offerCode: null,
    manualCode: null,
    manualBusy: false,
    manualMessage: null,
    actionMessage: null,
    ...over,
  };
}

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

describe("Android update views without the plugin", () => {
  it.each([
    ["lakeland", { look: "lakeland" as const }],
    ["classic", { look: "classic" as const }],
  ])("Settings renders no text, button or storage access on the website (%s)", (_name, props) => {
    const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal("window", { localStorage: storage });
    const fetchSpy = vi.fn(() => { throw new Error("network denied"); });
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const html = renderToStaticMarkup(
        <AndroidUpdateSettingsView snapshot={snapshot({ available: false })} classes={{ container: "x" }} {...props} />,
      );
      expect(html).toBe("");
      expect(renderToStaticMarkup(<AndroidUpdateSettings look={props.look} />)).toBe("");
      expect(renderToStaticMarkup(<AndroidUpdateHome current />)).toBe("");
      expect(storage.getItem).not.toHaveBeenCalled();
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Home renders nothing unless the plugin is available", () => {
    expect(renderToStaticMarkup(<AndroidUpdateHomeView snapshot={snapshot({ available: false, offerCode: 100201 })} current />)).toBe("");
  });
});

describe("Android update Settings in both layouts", () => {
  it.each(["lakeland", "classic"] as const)("pairs the weekly switch and manual check, with status below (%s)", (look) => {
    const html = renderToStaticMarkup(
      <AndroidUpdateSettingsView
        look={look}
        snapshot={snapshot()}
        classes={{ container: `${look}-container`, row: `${look}-row`, label: `${look}-label`, note: `${look}-note`, switch: `${look}-switch`, button: `${look}-button` }}
      />,
    );
    expect(html).toContain(`data-android-update-settings="${look}"`);
    expect(html).toContain(`${look}-container`);
    expect(text(html)).toContain(ANDROID_UPDATE_TEXT.weekly);
    expect(text(html)).toContain(ANDROID_UPDATE_TEXT.check);
    expect(text(html)).toContain(ANDROID_UPDATE_TEXT.detail);
    expect(html).toMatch(/<button[^>]*role="switch"[^>]*aria-checked="true"[^>]*aria-label="Check for updates weekly"/);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Check for updates<\/button>/);
    expect(html).toContain('role="status" aria-live="polite"');
    expect(html.indexOf("Check for updates weekly")).toBeLessThan(html.indexOf(">Check for updates<"));
    expect(html.indexOf(">Check for updates<")).toBeLessThan(html.indexOf('role="status"'));
    expect(html).not.toContain(ANDROID_UPDATE_TEXT.openDownload);
    expect(html).not.toContain(ANDROID_UPDATE_TEXT.later);
    expect(html).not.toMatch(/<button[^>]*aria-busy/);
  });

  it.each(["lakeland", "classic"] as const)("disables the check button with aria-busy while manual work runs (%s)", (look) => {
    const html = renderToStaticMarkup(
      <AndroidUpdateSettingsView look={look} snapshot={snapshot({ manualBusy: true })} />,
    );
    const button = html.match(/<button[^>]*>Check for updates<\/button>/)?.[0] ?? "";
    expect(button).toContain("disabled");
    expect(button).toContain('aria-busy="true"');
    expect(html).not.toContain("Open download page");
  });

  it("shows each result message, actions and action errors in the polite status line", () => {
    const upToDate = renderToStaticMarkup(
      <AndroidUpdateSettingsView look="lakeland" snapshot={snapshot({ manualMessage: ANDROID_UPDATE_TEXT.upToDate })} />,
    );
    expect(text(upToDate)).toContain(ANDROID_UPDATE_TEXT.upToDate);
    expect(upToDate).not.toContain(ANDROID_UPDATE_TEXT.openDownload);

    const version = renderToStaticMarkup(
      <AndroidUpdateSettingsView look="lakeland" snapshot={snapshot({ manualMessage: "Omalang 0.1.2 is available.", manualCode: 100200 })} />,
    );
    expect(text(version)).toContain("Omalang 0.1.2 is available.");
    expect(text(version)).toContain(ANDROID_UPDATE_TEXT.openDownload);
    expect(text(version)).toContain(ANDROID_UPDATE_TEXT.later);
    expect(version).toContain('data-android-update-notice="100200"');
    expect(version).toContain('role="status" aria-live="polite"');

    const failure = renderToStaticMarkup(
      <AndroidUpdateSettingsView look="classic" snapshot={snapshot({ manualMessage: ANDROID_UPDATE_TEXT.checkFailed })} />,
    );
    expect(text(failure)).toContain(ANDROID_UPDATE_TEXT.checkFailed);

    const saveError = renderToStaticMarkup(
      <AndroidUpdateSettingsView look="classic" snapshot={snapshot({ actionMessage: ANDROID_UPDATE_TEXT.saveFailed })} />,
    );
    expect(text(saveError)).toContain(ANDROID_UPDATE_TEXT.saveFailed);

    const openError = renderToStaticMarkup(
      <AndroidUpdateSettingsView look="classic" snapshot={snapshot({ actionMessage: ANDROID_UPDATE_TEXT.openFailed, manualMessage: "Omalang 0.1.2 is available.", manualCode: 100200 })} />,
    );
    expect(text(openError)).toContain(ANDROID_UPDATE_TEXT.openFailed);
    expect(text(openError)).toContain("Omalang 0.1.2 is available.");
  });

  it("is placed before Known issues in both Beta testing sections, and passes showAndroidUpdate from Home", () => {
    const settings = source("app/settings/SettingsPageClient.tsx");
    expect(settings.match(/<AndroidUpdateSettings/g)).toHaveLength(2);
    const lakeland = settings.indexOf('<LakelandSection title="Beta testing">');
    const classic = settings.indexOf('<Section title="Beta testing">');
    expect(lakeland).toBeGreaterThan(0);
    expect(classic).toBeGreaterThan(lakeland);
    const firstUpdate = settings.indexOf("<AndroidUpdateSettings", lakeland);
    const firstKnown = settings.indexOf('href="/known-issues"', lakeland);
    const secondUpdate = settings.indexOf("<AndroidUpdateSettings", classic);
    const secondKnown = settings.indexOf('href="/known-issues"', classic);
    expect(firstUpdate).toBeGreaterThan(lakeland);
    expect(firstUpdate).toBeLessThan(firstKnown);
    expect(secondUpdate).toBeGreaterThan(classic);
    expect(secondUpdate).toBeLessThan(secondKnown);
    expect(settings).toContain('look="lakeland"');
    expect(settings).toContain('look="classic"');

    const page = source("app/page.tsx");
    expect(page).toContain("showAndroidUpdate={intake === null && !openingLessonOne}");

    const home = source("components/LakelandHome.tsx");
    const offline = home.indexOf("<HomeOfflineNotice />");
    const update = home.indexOf("<AndroidUpdateHome");
    const progress = home.indexOf("data-home-notice={notice}");
    expect(offline).toBeGreaterThan(0);
    expect(update).toBeGreaterThan(offline);
    expect(update).toBeLessThan(progress);
    expect(home).toContain("{showAndroidUpdate && (");
  });
});

describe("Android update Home notice", () => {
  it("shows a higher offered version only while current, on and not dismissed", () => {
    const shown = renderToStaticMarkup(
      <AndroidUpdateHomeView current snapshot={snapshot({ installedCode: 100100, offerCode: 100200 })} />,
    );
    expect(text(shown)).toContain("Omalang 0.1.2 is available.");
    expect(text(shown)).toContain(ANDROID_UPDATE_TEXT.openDownload);
    expect(text(shown)).toContain(ANDROID_UPDATE_TEXT.later);
    expect(shown).toContain('data-home-android-update="100200"');
    expect(shown).toContain('role="status" aria-live="polite"');

    const sameVersion = renderToStaticMarkup(
      <AndroidUpdateHomeView current snapshot={snapshot({ installedCode: 100200, offerCode: 100201 })} />,
    );
    expect(text(sameVersion)).toContain("A newer version of Omalang is available.");

    expect(renderToStaticMarkup(<AndroidUpdateHomeView current={false} snapshot={snapshot({ offerCode: 100201 })} />)).toBe("");
    expect(renderToStaticMarkup(<AndroidUpdateHomeView current snapshot={snapshot({ offerCode: 100201, on: false })} />)).toBe("");
    expect(renderToStaticMarkup(<AndroidUpdateHomeView current snapshot={snapshot({ installedCode: 100200, offerCode: 100200 })} />)).toBe("");
    expect(renderToStaticMarkup(<AndroidUpdateHomeView current snapshot={snapshot({ offerCode: 100201, dismissedCode: 100201 })} />)).toBe("");
    expect(renderToStaticMarkup(<AndroidUpdateHomeView current snapshot={snapshot({ offerCode: null })} />)).toBe("");
  });

  it("dismissed 99999999 does not hide later higher codes, and a dismissed code stays hidden", () => {
    const later = renderToStaticMarkup(
      <AndroidUpdateHomeView current snapshot={snapshot({ installedCode: 100100, offerCode: 100200, dismissedCode: 99_999_999 })} />,
    );
    expect(text(later)).toContain("Omalang 0.1.2 is available.");
    expect(later).toContain('data-home-android-update="100200"');

    const nextBuild = renderToStaticMarkup(
      <AndroidUpdateHomeView current snapshot={snapshot({ installedCode: 100200, offerCode: 100201, dismissedCode: 99_999_999 })} />,
    );
    expect(text(nextBuild)).toContain("A newer version of Omalang is available.");

    const dismissed = renderToStaticMarkup(
      <AndroidUpdateHomeView current snapshot={snapshot({ installedCode: 100200, offerCode: 100201, dismissedCode: 100201 })} />,
    );
    expect(dismissed).toBe("");
  });

  it("carries action errors in the polite status line", () => {
    const html = renderToStaticMarkup(
      <AndroidUpdateHomeView current snapshot={snapshot({ offerCode: 100201, actionMessage: ANDROID_UPDATE_TEXT.openFailed })} />,
    );
    expect(text(html)).toContain("A newer version of Omalang is available.");
    expect(text(html)).toContain(ANDROID_UPDATE_TEXT.openFailed);
  });
});

describe("the Learn marker and PlayOrder wiring", () => {
  it("keeps the offered automatic result and PlayOrder wiring in the brief's order", () => {
    const component = source("components/AndroidUpdate.tsx");
    expect(component).toContain("if (!reviewMode) markAndroidUpdateOpened();");
    expect(component).toContain("export function AndroidUpdateLearnOpened({ reviewMode }: { reviewMode: boolean })");

    const session = source("app/session/[lessonId]/SessionPageClient.tsx");
    expect(session.match(/navigation\.scope !== "practice" && \(\n\s*<AndroidUpdateLearnOpened reviewMode=\{navigation\.mode === "review"\} \/>/g)).toHaveLength(2);
    expect(session).not.toContain("!reviewMode");
    expect(session).toContain("runtimeRef.current = runtime;\n    if (learnOpenedRef.current) markAndroidUpdateOpened();");
    expect(session).toContain('props.navigation.scope !== "practice"');
    expect(session).toContain("props.navigation.mode !== \"review\"");
    expect(session).toContain("props.lesson.patternReview !== true");
    expect(session.indexOf("runtimeRef.current = runtime;")).toBeLessThan(session.indexOf("if (learnOpenedRef.current) markAndroidUpdateOpened();"));
    expect(session).toContain("const onOpened = useCallback((runtime: GuidedRuntime) => {");

    const playOrder = source("components/PlayOrderSession.tsx");
    expect(playOrder.indexOf("if (cancelled) return;")).toBeLessThan(playOrder.indexOf("onOpened?.(runtime);"));
  });
});

const appRoot = process.cwd();
const harnessSource = `
  import { act } from "react";
  import { createRoot } from "react-dom/client";
  import { AndroidUpdateLearnOpened, AndroidUpdateHome, AndroidUpdateSettings } from "./src/components/AndroidUpdate";
  import * as update from "./src/lib/androidUpdate";

  window.update = update;
  window.IS_REACT_ACT_ENVIRONMENT = true;
  let root = null;

  function resetRoot() {
    if (root) {
      root.unmount();
      root = null;
    }
    const node = document.getElementById("root");
    node.innerHTML = "";
    root = createRoot(node);
  }

  window.harness = {
    async mountSettings(look, withHome = true) {
      if (root) { await act(async () => { root.unmount(); }); root = null; }
      resetRoot();
      await act(async () => {
        root.render(
          <div style={{ width: "100%", maxWidth: "360px", minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: "1rem", overflowWrap: "anywhere" }}>Beta testing</h2>
            <AndroidUpdateSettings look={look} />
            {withHome && <AndroidUpdateHome current />}
          </div>
        );
      });
    },
    async mountHome(current = true) {
      if (root) { await act(async () => { root.unmount(); }); root = null; }
      resetRoot();
      await act(async () => {
        root.render(<AndroidUpdateHome current={current} />);
      });
    },
    async mountMarker(reviewMode) {
      if (root) { await act(async () => { root.unmount(); }); root = null; }
      resetRoot();
      await act(async () => {
        root.render(<AndroidUpdateLearnOpened reviewMode={reviewMode} />);
      });
    },
    async start(installedCode, pending = false) {
      window.update.resetAndroidUpdateForTests();
      window.installedCode = installedCode;
      window.intentLog = { getInfo: 0, fetchLatest: [], openDownloadPage: 0 };
      window.latestReply = { status: "checked", code: 100201 };
      window.latestPending = pending;
      window.resolvePending = null;
      window.openReply = { ok: true };
      window.fakePlugin = {
        getInfo: () => {
          window.intentLog.getInfo += 1;
          return Promise.resolve({ configured: true, installedCode: window.installedCode });
        },
        fetchLatest: (options) => {
          window.intentLog.fetchLatest.push(options ?? null);
          if (options && options.cancel) return Promise.resolve({ status: "failed" });
          if (window.latestPending) {
            return new Promise((resolve) => { window.resolvePending = resolve; });
          }
          return Promise.resolve(window.latestReply);
        },
        openDownloadPage: () => {
          window.intentLog.openDownloadPage += 1;
          return Promise.resolve(window.openReply);
        },
      };
      window.fakeRegisterPlugin = (name) => name === "AndroidUpdate" ? window.fakePlugin : null;
      window.dispose = window.update.attachAndroidUpdate();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
`;

const capacitorStub = `
  export const Capacitor = {
    isNativePlatform: () => Boolean(window.fakeNative),
    getPlatform: () => "android",
    isPluginAvailable: (name) => Boolean(window.fakeNative) && name === "AndroidUpdate",
  };
  export const registerPlugin = (name) => window.fakeRegisterPlugin ? window.fakeRegisterPlugin(name) : null;
`;

function findChromium(): string | null {
  const fromEnv = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  try {
    const bundled = chromium.executablePath();
    if (bundled && existsSync(bundled)) return bundled;
  } catch {
    // Try the shared cache below.
  }
  const cache = join(process.env.HOME ?? "", ".cache", "ms-playwright");
  if (existsSync(cache)) {
    const dirs = readdirSync(cache).filter((name) => name.startsWith("chromium-")).sort().reverse();
    for (const dir of dirs) {
      const candidate = join(cache, dir, "chrome-linux64", "chrome");
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const chromePath = findChromium();
const browserOrigin = "https://localhost/";

describe.runIf(chromePath !== null)("Android update in a real browser", () => {
  let browser: Browser;
  let script = "";

  beforeAll(async () => {
    const built = await build({
      absWorkingDir: appRoot,
      bundle: true,
      write: false,
      logLevel: "silent",
      outfile: "android-update-browser-test.js",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"development"' },
      stdin: { resolveDir: appRoot, loader: "tsx", contents: harnessSource, sourcefile: "android-update-browser-test.tsx" },
      plugins: [{
        name: "capacitor-stub",
        setup(plugin) {
          plugin.onResolve({ filter: /^@capacitor\/core$/ }, () => ({ path: "capacitor", namespace: "capacitor" }));
          plugin.onLoad({ filter: /.*/, namespace: "capacitor" }, () => ({ contents: capacitorStub }));
        },
      }],
    });
    script = built.outputFiles.find((file) => file.path.endsWith(".js"))?.text ?? "";
    if (!script) throw new Error("browser test bundle is empty");
    browser = await chromium.launch({ executablePath: chromePath!, args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });
  }, 30_000);

  afterAll(async () => { await browser?.close(); });

  async function openPage(options: {
    installedCode?: number;
    stored?: Record<string, unknown> | null;
    pendingStart?: boolean;
    viewport?: { width: number; height: number };
  } = {}) {
    const context: BrowserContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: options.viewport ?? { width: 390, height: 844 },
    });
    await context.route("**/*", (route) => route.request().url() === browserOrigin
      ? route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' })
      : route.abort());
    await context.addInitScript(() => {
      window.fakeNative = true;
      window.fakeOnline = true;
      window.networkAttempts = 0;
      window.Date.now = () => 1_700_000_000_000;
      window.fetch = () => {
        window.networkAttempts = (window.networkAttempts ?? 0) + 1;
        return Promise.reject(new Error("network denied"));
      };
      try {
        Object.defineProperty(Navigator.prototype, "onLine", {
          configurable: true,
          get() { return window.fakeOnline !== false; },
        });
      } catch {
        // The browser uses its own onLine answer.
      }
    });
    const page: Page = await context.newPage();
    page.setDefaultTimeout(5_000);
    await page.goto(browserOrigin);
    await page.addScriptTag({ content: script });
    await page.evaluate(async ({ installedCode, stored, pendingStart }) => {
      localStorage.clear();
      if (stored !== null) localStorage.setItem("omalang.androidUpdates.v1", JSON.stringify(stored));
      await window.harness.start(installedCode, pendingStart);
    }, { installedCode: options.installedCode ?? 100100, stored: options.stored ?? null, pendingStart: options.pendingStart ?? false });
    return { context, page };
  }

  async function close(context: BrowserContext) {
    await context.close();
  }

  it.each(["lakeland", "classic"] as const)("shows both layouts, counts, works by keyboard and opens the download page only on tap (%s)", async (look) => {
    const { context, page } = await openPage({ installedCode: 100100 });
    try {
      await page.evaluate((value) => window.harness.mountSettings(value, true), look);
      const toggle = page.getByRole("switch", { name: ANDROID_UPDATE_TEXT.weekly });
      await toggle.waitFor();
      expect(await page.getByText(ANDROID_UPDATE_TEXT.weekly, { exact: true }).count()).toBe(1);
      expect(await page.getByText(ANDROID_UPDATE_TEXT.detail, { exact: true }).count()).toBe(1);
      expect(await page.getByRole("button", { name: ANDROID_UPDATE_TEXT.check }).count()).toBe(1);
      expect(await page.locator("h1,h2,h3,h4,h5,h6").count()).toBe(1);
      expect(await page.locator("button").count()).toBe(2);
      expect(await page.locator('[role="status"][aria-live="polite"]').count()).toBe(1);
      expect(await page.locator("[data-home-android-update]").count()).toBe(0);

      await page.evaluate(() => {
        window.latestReply = { status: "checked", code: 100200 };
        window.update.checkAndroidUpdates();
      });
      await page.getByText("Omalang 0.1.2 is available.").first().waitFor();
      expect(await page.getByText("Omalang 0.1.2 is available.").count()).toBe(2);
      expect(await page.locator("button").count()).toBe(6);
      expect(await page.locator("[data-home-android-update]").count()).toBe(1);
      expect(await page.evaluate(() => window.intentLog)).toEqual({
        getInfo: 1, fetchLatest: [null], openDownloadPage: 0,
      });

      await page.locator('[data-android-update-settings] button', { hasText: ANDROID_UPDATE_TEXT.openDownload }).click();
      await page.waitForFunction(() => window.intentLog.openDownloadPage === 1);
      expect(await page.getByText(ANDROID_UPDATE_TEXT.openFailed).count()).toBe(0);

      await page.locator('[data-android-update-settings] button', { hasText: ANDROID_UPDATE_TEXT.later }).click();
      await page.waitForFunction(() => document.querySelectorAll("[data-home-android-update]").length === 0);
      expect(await page.locator("[data-android-update-notice]").count()).toBe(0);
      expect(await page.locator("button").count()).toBe(2);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omalang.androidUpdates.v1")!).dismissedCode)).toBe(100200);
      expect(await page.evaluate(() => window.networkAttempts)).toBe(0);
    } finally {
      await close(context);
    }
  });

  it("works from the keyboard at 200% text without overflow", async () => {
    const { context, page } = await openPage({ installedCode: 100100 });
    try {
      await page.evaluate(() => window.harness.mountSettings("lakeland", true));
      const toggle = page.getByRole("switch", { name: ANDROID_UPDATE_TEXT.weekly });
      await toggle.waitFor();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
        document.documentElement.style.margin = "0";
        document.body.style.margin = "0";
        document.body.tabIndex = -1;
        document.body.focus();
      });
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("switch");
      await page.keyboard.press("Space");
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-checked") === "false");
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omalang.androidUpdates.v1")!).on)).toBe(false);

      await page.evaluate(() => { window.latestReply = { status: "checked", code: 100200 }; });
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(ANDROID_UPDATE_TEXT.check);
      await page.keyboard.press("Enter");
      await page.getByText("Omalang 0.1.2 is available.").first().waitFor();
      expect(await page.locator("[data-home-android-update]").count()).toBe(0);

      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(ANDROID_UPDATE_TEXT.openDownload);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.intentLog.openDownloadPage === 1);
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(ANDROID_UPDATE_TEXT.later);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => !document.querySelector("[data-android-update-notice]"));
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omalang.androidUpdates.v1")!).dismissedCode)).toBe(100200);

      await page.evaluate(() => {
        window.latestReply = { status: "checked", code: 100200 };
        window.update.checkAndroidUpdates();
      });
      await page.getByText("Omalang 0.1.2 is available.").first().waitFor();
      await page.evaluate(() => {
        window.update.setAndroidUpdateEnabled(true);
        window.latestReply = { status: "checked", code: 100201 };
        window.update.checkAndroidUpdates();
      });
      await page.locator("[data-home-android-update]").waitFor();
      for (const look of ["lakeland", "classic"] as const) {
        await page.evaluate((value) => window.harness.mountSettings(value, true), look);
        await page.getByText("Omalang 0.1.2 is available.").first().waitFor();
        await page.locator("[data-home-android-update]").waitFor();
        const overflow = await page.evaluate(() => {
          const root = document.getElementById("root");
          if (!root) return { bad: [{ tag: "ROOT", text: "missing", left: 0, right: 0, width: 1 }], scrollWidth: 0, width: window.innerWidth };
          const bad = [...root.querySelectorAll("*")].map((el) => {
            const rect = el.getBoundingClientRect();
            return { tag: el.tagName, text: (el.textContent ?? "").slice(0, 30), left: rect.left, right: rect.right, width: rect.width };
          }).filter((item) => item.width > 0 && (item.left < -1 || item.right > window.innerWidth + 1));
          return { bad, scrollWidth: document.documentElement.scrollWidth, width: window.innerWidth };
        });
        expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.width);
        expect(overflow.bad).toEqual([]);
      }
    } finally {
      await close(context);
    }
  });

  it("off during each fetch: cancels the automatic one, keeps the manual one, and hides Home", async () => {
    const { context, page } = await openPage({
      installedCode: 100100,
      stored: { on: true, opened: true, lastAutoAt: null, dismissedCode: null },
      pendingStart: true,
    });
    try {
      await page.evaluate(() => window.harness.mountSettings("lakeland", true));
      const toggle = page.getByRole("switch", { name: ANDROID_UPDATE_TEXT.weekly });
      await toggle.waitFor();
      // Mounting Home/Settings is what allows the automatic look to start.
      await page.waitForFunction(() => window.intentLog.fetchLatest.length === 1 && typeof window.resolvePending === "function");

      await toggle.click();
      await page.waitForFunction(() => document.querySelector('[role="switch"]')?.getAttribute("aria-checked") === "false");
      expect(await page.evaluate(() => window.intentLog.fetchLatest)).toEqual([null, { cancel: true }]);
      await page.evaluate(() => window.resolvePending?.( { status: "checked", code: 100201 } ));
      await page.waitForTimeout(30);
      expect(await page.locator("[data-home-android-update]").count()).toBe(0);
      expect(await page.evaluate(() => window.update.getAndroidUpdateSnapshot().offerCode)).toBeNull();

      await toggle.click();
      await page.waitForFunction(() => document.querySelector('[role="switch"]')?.getAttribute("aria-checked") === "true");
      await page.waitForTimeout(20);
      expect(await page.evaluate(() => window.intentLog.fetchLatest.length)).toBe(2);

      await page.evaluate(() => { window.latestPending = true; });
      await page.getByRole("button", { name: ANDROID_UPDATE_TEXT.check }).click();
      await page.waitForFunction(() => window.intentLog.fetchLatest.length === 3 && typeof window.resolvePending === "function");
      await toggle.click();
      await page.waitForFunction(() => document.querySelector('[role="switch"]')?.getAttribute("aria-checked") === "false");
      expect(await page.evaluate(() => window.intentLog.fetchLatest)).toEqual([null, { cancel: true }, null]);
      expect(await page.evaluate(() => window.intentLog.fetchLatest.some((call) => call && call.cancel))).toBe(true);
      await page.evaluate(() => {
        window.latestPending = false;
        window.resolvePending?.( { status: "checked", code: 100200 } );
      });
      await page.getByText("Omalang 0.1.2 is available.").first().waitFor();
      expect(await page.locator("[data-home-android-update]").count()).toBe(0);
      expect(await page.evaluate(() => window.update.getAndroidUpdateSnapshot().manualCode)).toBe(100200);
    } finally {
      await close(context);
    }
  });

  it("dismissed 99999999 then 100200, then 100201 over 100200", async () => {
    const first = await openPage({ installedCode: 100100 });
    try {
      const { page } = first;
      await page.evaluate(() => window.harness.mountSettings("classic", true));
      await page.evaluate(() => {
        window.latestReply = { status: "checked", code: 99999999 };
        window.update.checkAndroidUpdates();
      });
      await page.getByText("Omalang 0.999.999 is available.").first().waitFor();
      expect(await page.getByText("Omalang 0.999.999 is available.").count()).toBe(2);
      await page.locator('[data-home-android-update] button', { hasText: ANDROID_UPDATE_TEXT.later }).click();
      await page.waitForFunction(() => document.querySelectorAll("[data-home-android-update]").length === 0);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omalang.androidUpdates.v1")!).dismissedCode)).toBe(99_999_999);

      await page.evaluate(() => {
        window.latestReply = { status: "checked", code: 100200 };
        window.update.checkAndroidUpdates();
      });
      await page.getByText("Omalang 0.1.2 is available.").first().waitFor();
      expect(await page.getByText("Omalang 0.1.2 is available.").count()).toBe(2);
      expect(await page.locator("[data-home-android-update]").count()).toBe(1);
    } finally {
      await close(first.context);
    }

    const second = await openPage({ installedCode: 100200 });
    try {
      const { page } = second;
      await page.evaluate(() => window.harness.mountSettings("lakeland", true));
      await page.evaluate(() => {
        window.latestReply = { status: "checked", code: 100201 };
        window.update.checkAndroidUpdates();
      });
      await page.getByText("A newer version of Omalang is available.").first().waitFor();
      expect(await page.getByText("A newer version of Omalang is available.").count()).toBe(2);
    } finally {
      await close(second.context);
    }
  });

  it("a review does not count as the first opened lesson; a Learn does", async () => {
    const { context, page } = await openPage({ installedCode: 100100 });
    try {
      await page.evaluate(() => window.harness.mountMarker(true));
      await page.waitForTimeout(20);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omalang.androidUpdates.v1")!).opened)).toBe(false);
      await page.evaluate(() => window.harness.mountMarker(false));
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("omalang.androidUpdates.v1")!).opened === true);
      expect(await page.evaluate(() => window.intentLog.fetchLatest.length)).toBe(0);
    } finally {
      await close(context);
    }
  });

  it("coming back during a lesson starts no look; Home makes it up", async () => {
    const { context, page } = await openPage({
      installedCode: 100200,
      stored: { on: true, opened: true, lastAutoAt: null, dismissedCode: null },
      pendingStart: true,
    });
    try {
      expect(await page.evaluate(() => window.intentLog.fetchLatest.length)).toBe(0);
      await page.evaluate(() => window.dispatchEvent(new Event("omalang:native-resume")));
      await page.waitForTimeout(20);
      expect(await page.evaluate(() => window.intentLog.fetchLatest.length)).toBe(0);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omalang.androidUpdates.v1")!).lastAutoAt)).toBeNull();

      await page.evaluate(() => window.harness.mountHome(true));
      await page.waitForFunction(() => window.intentLog.fetchLatest.length === 1);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omalang.androidUpdates.v1")!).lastAutoAt)).toBe(1_700_000_000_000);
    } finally {
      await close(context);
    }
  });

  it("Settings and Home show the same offer and both clear on an automatic equal or lower result", async () => {
    const { context, page } = await openPage({ installedCode: 100201 });
    try {
      await page.evaluate(() => window.harness.mountSettings("lakeland", true));
      await page.evaluate(() => {
        window.latestReply = { status: "checked", code: 100300 };
        window.update.checkAndroidUpdates();
      });
      await page.getByText("Omalang 0.1.3 is available.").first().waitFor();
      expect(await page.getByText("Omalang 0.1.3 is available.").count()).toBe(2);
      expect(await page.locator("[data-android-update-notice]").count()).toBe(1);
      expect(await page.locator("[data-home-android-update]").count()).toBe(1);

      await page.evaluate(() => {
        window.update.markAndroidUpdateOpened();
        window.latestReply = { status: "checked", code: 100201 };
        window.dispatchEvent(new Event("omalang:native-resume"));
      });
      await page.waitForFunction(() =>
        document.querySelectorAll("[data-home-android-update]").length === 0 &&
        document.querySelectorAll("[data-android-update-notice]").length === 0);
      expect(await page.evaluate(() => window.update.getAndroidUpdateSnapshot())).toMatchObject({
        offerCode: null, manualCode: null, manualMessage: null,
      });
    } finally {
      await close(context);
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
