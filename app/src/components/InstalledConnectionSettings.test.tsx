// @vitest-environment node
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { AccountLocalStateBoundary } from "./AccountLocalStateBoundary";
import { AccountSettings } from "./AccountSettings";
import { message } from "@/lib/installedConnection";
import type { State } from "@/lib/installedConnectionTypes";

vi.mock("next/navigation", () => ({ usePathname: () => "/settings", useRouter: () => ({}) }));
vi.mock("@/lib/account", async original => ({
  ...await original<typeof import("@/lib/account")>(), accountsConfigured: () => false,
}));

let browser: Browser;
let html: string;
let script: string;
const guest = {
  account: null, device: null, accountHint: null, phase: "guest", generation: "10000000-0000-4000-8000-000000000001",
  store: "system", last: null, notice: null, expires: null, code: null, step: null, remainingMs: null,
} as const;
const owner = {
  ...guest, phase: "connected", account: "10000000-0000-4000-8000-000000000002",
  device: "10000000-0000-4000-8000-000000000003", generation: "10000000-0000-4000-8000-000000000004",
  accountHint: "<…>@example.test", last: "2026-12-25T02:03:04.000Z",
} as const;

// Only the document is fulfilled. No service, browser storage or real plugin.
const stubs: Record<string, string> = {
  "next/navigation": 'module.exports = { usePathname: () => "/settings", useRouter: window.web }',
  "@capacitor/core": `module.exports = {
    Capacitor: { isNativePlatform: () => true, getPlatform: () => "android", isPluginAvailable: () => true },
    registerPlugin: () => ({ call: ({request}) => window.native(request) })
  }`,
  "@/hooks/useNextBuild": "module.exports = { useNextBuild: () => window.nextBuild }",
  "@/lib/account": "module.exports = new Proxy({}, { get: () => window.web })",
  "@/lib/accountLocalState": `module.exports = {
    transitionAccountLocalState: async id => { window.local = id; },
    installedMoveStatus: async () => "none"
  }`,
  "@/lib/localNamespace": `module.exports = {
    getActiveAccountId: () => window.local, accountChanges: () => 1, ANONYMOUS_ACCOUNT_ID: "anonymous"
  }`,
  "@/lib/accountCourse": "module.exports = { accountCourseKnown: () => true }",
  "@/lib/scheduler": "module.exports = { subscribeDerivationRevision: () => () => {} }",
  "@/lib/sync": "module.exports = { subscribeSyncStatus: () => () => {}, syncBackendAvailable: () => true }",
  "@/lib/grammarReferenceLinks": "module.exports = { referenceBuildEnabled: () => false }",
  "./BootShell": 'module.exports = { BootShell: () => "Loading" }',
};
for (const name of ["@/lib/guestAccess", "@/lib/oldCourseNotes", "@/lib/alphaEntry", "@/lib/polku1136/deletionRecovery",
  "@/components/AccountSettingsRow", "@/components/AlphaStillOpen", "@/components/DeletionRecoveryPanel", "./StartFreshResume"]) {
  stubs[name] = "module.exports = {}";
}

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_POLKU_STATIC_EXPORT", "1");
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  html = renderToString(<AccountLocalStateBoundary><p>Static settings</p><AccountSettings /></AccountLocalStateBoundary>);
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import { hydrateRoot } from "react-dom/client";
      import { AccountSettings } from "./src/components/AccountSettings";
      import { AccountLocalStateBoundary, useAccountLocalAccess } from "./src/components/AccountLocalStateBoundary";
      import { refresh } from "./src/lib/installedConnection";
      window.refresh = refresh;
      function Private() {
        window.seen.push(useAccountLocalAccess().accountId);
        return <AccountSettings />;
      }
      hydrateRoot(document.getElementById("root"), <AccountLocalStateBoundary><p>Static settings</p><Private /></AccountLocalStateBoundary>,
        { onRecoverableError: error => window.problems.push(String(error)) });
    ` },
    bundle: true, write: false, jsx: "automatic", outdir: "unused",
    alias: { "@": "./src" },
    define: { "process.env": JSON.stringify({ NEXT_PUBLIC_POLKU_STATIC_EXPORT: "1", NEXT_PUBLIC_POLKU_PRODUCT: "omalang", NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES: "fi" }),
      "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [{ name: "installed", setup(run) {
      run.onResolve({ filter: /.*/ }, ({ path }) => path in stubs ? { path, namespace: "fixture" } : undefined);
      run.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: stubs[path] }));
    } }],
  });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath() });
}, 20000);

afterAll(async () => { await browser?.close(); vi.unstubAllEnvs(); });

declare const fixture: {
  seen: string[]; problems: string[]; ready: () => void; state: State; refresh: () => Promise<State>;
};

async function visit(nextBuild: boolean, state: State) {
  const page = await browser.newPage({ timezoneId: "Europe/Helsinki" });
  page.setDefaultTimeout(4000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="root">' + html + "</div>" })
    : route.abort());
  await page.goto("https://localhost/settings");
  await page.evaluate(({ nextBuild, state }) => {
    const wait = Promise.withResolvers<void>();
    Object.assign(window, {
      fixture: window, nextBuild, state, seen: [], problems: [], ready: wait.resolve,
      web: () => { fixture.problems.push("website call"); },
      native: async ({ action, claim }: { action: string; claim?: boolean }) => {
        if (action !== "status" && !(action === "poll" && claim === false)) fixture.problems.push(action);
        await wait.promise;
        return { ok: true, value: fixture.state };
      },
    });
  }, { nextBuild, state });
  await page.addScriptTag({ content: script });
  await expect.poll(async () => [errors, await page.locator("#root").innerText()]).toEqual([[], "Loading"]);
  expect(await page.evaluate(() => fixture.seen)).toEqual([]);
  expect(await page.getByRole("button").count()).toBe(0);
  await page.evaluate(() => fixture.ready());
  await page.getByRole("heading", { name: "Account", exact: true }).waitFor();
  return page;
}

async function change(page: Page, state: State) {
  await page.evaluate(async state => { fixture.state = state; await fixture.refresh(); }, state);
}
const actions = (page: Page) => page.getByRole("button").allTextContents();

it.each([true, false])("hydrates without a guest flash and shows only installed actions in layout %s", async next => {
  expect(html).not.toContain(owner.accountHint);
  expect(html).not.toContain("Connect");
  const page = await visit(next, owner);
  try {
    expect(await page.evaluate(() => fixture.problems)).toEqual([]);
    expect(await page.evaluate(() => [...new Set(fixture.seen)])).toEqual([owner.account]);
    const status = page.getByRole("status");
    expect(await status.count()).toBe(1);
    expect(await status.innerText()).toContain("Connected");
    expect(await status.innerText()).toContain("Your account: " + owner.accountHint);
    expect(await status.innerText()).toContain("Device: " + owner.device);
    expect(await status.innerText()).toContain("Last used: " + await page.evaluate(last => new Date(last).toLocaleString(), owner.last));
    expect(await status.innerText()).not.toContain(owner.account);
    expect(await actions(page)).toEqual(["Sync now", "Sign out"]);
    await change(page, { ...owner, phase: "offline", notice: "paused", store: "memory" });
    for (const code of ["offline", "paused", "memory"] as const) expect(await status.innerText()).toContain(message(code));
    expect(await actions(page)).toEqual(["Try again", "Sign out"]);
    await change(page, { ...owner, phase: "disconnected", accountHint: null, notice: "proof-failed", generation: owner.device });
    expect(await status.innerText()).toContain("Connect this device again.");
    expect(await status.innerText()).not.toContain(owner.accountHint);
    expect(await status.innerText()).toContain(owner.device);
    expect(await actions(page)).toEqual(["Sign out"]);
    await change(page, { ...guest, phase: "locked", notice: "locked" });
    await page.getByText(message("locked")).waitFor();
    expect(await status.innerText()).not.toContain(owner.device);
    expect(await status.innerText()).not.toContain("Last used");
    expect(await actions(page)).toEqual(["Try again", "Sign out"]);
    await change(page, { ...guest, generation: owner.account });
    expect(await status.innerText()).toContain("You’re learning on this device.");
    expect(await status.innerText()).toContain("Only approve a code you started here. A connected device can change or reset your progress.");
    expect(await actions(page)).toEqual(["Connect"]);
    await change(page, {
      ...guest, phase: "pending", generation: "10000000-0000-4000-8000-000000000005",
      code: "01ABCXYZ", step: "approval", expires: "2026-12-26T00:30:00.000Z", remainingMs: 1800000,
    });
    const code = page.getByText("01ABCXYZ", { exact: true });
    await code.waitFor();
    expect(await code.evaluate(node => getComputedStyle(node).userSelect)).toBe("text");
    expect(await status.innerText()).toContain("Check all eight characters on the approval card.");
    expect(await actions(page)).toEqual(["Cancel"]);
    expect(await page.locator("a, input, textarea").count()).toBe(0);
    expect(await page.evaluate(() => fixture.problems)).toEqual([]);
  } finally { await page.close(); }
});
