import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { settingsAudioCopy } from "./audioCopy";

const app = fileURLToPath(new URL("../../../", import.meta.url));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath();

it("uses the same keyed English Settings copy for every beta UI locale", () => {
  for (const locale of ["fi", "sv", "ru", "uk", "de", "es", "fr", "it"]) {
    expect(settingsAudioCopy(locale)).toEqual(settingsAudioCopy("en"));
  }
});

it.runIf(existsSync(executablePath))("shows one row per studied beta language and refreshes it after installation", async () => {
  const fixtures: Record<string, string> = {
    content: `
      export const LANGUAGE_NAMES = { fi: "Finnish", sv: "Swedish", de: "German" };
      export const PRODUCT_LANGUAGES = ["fi", "sv", "de"];
    `,
    events: `
      export async function loadEventLog() {
        return { reviews: [{ lang: "sv" }, { lang: "fi" }], attempts: [{ lang: "sv" }],
          markKnown: [], grammarAttempts: [], lessonReached: [] };
      }
    `,
    "audio/deviceSpeech": `
      export const isAndroidSpeech = () => window.android;
      export async function installVoice() { window.installs++; }
      export function observeAndroidVoice(lang, receive) {
        const refresh = () => receive(window.installed.has(lang) ? { lang } : null);
        queueMicrotask(refresh);
        document.addEventListener("resume", refresh);
        return () => document.removeEventListener("resume", refresh);
      }
    `,
  };
  const bundle = await build({
    absWorkingDir: app, bundle: true, write: false, jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    stdin: {
      resolveDir: app, loader: "tsx", contents: `
        import { createRoot } from "react-dom/client";
        import { AndroidVoiceNotice } from "./src/app/settings/AndroidVoiceNotice";
        window.installed = new Set();
        window.installs = 0;
        createRoot(document.querySelector("main")).render(
          <AndroidVoiceNotice language="fi" noteClass="note" buttonClass="install" />
        );
      `,
    },
    plugins: [{
      name: "voice-notice-fixtures",
      setup(plugin) {
        plugin.onResolve({ filter: /^@\/lib\/(content|events|audio\/deviceSpeech)$/ }, ({ path }) =>
          ({ path: path.slice("@/lib/".length), namespace: "voice-notice-fixtures" }));
        plugin.onLoad({ filter: /.*/, namespace: "voice-notice-fixtures" }, ({ path }) =>
          ({ contents: fixtures[path] }));
      },
    }],
  });
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    await page.setContent('<html lang="en"><main></main></html>');
    await page.evaluate("window.android = true");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    const notice = (language: string) => page.locator("p").filter({ hasText: `No ${language} voice on this device.` });
    await notice("Swedish").waitFor();
    expect(await notice("Finnish").count()).toBe(1);
    expect(await notice("Swedish").count()).toBe(1);
    expect(await notice("German").count()).toBe(0);
    await notice("Finnish").getByRole("button", { name: "Install voice" }).click();
    expect(await page.evaluate("window.installs")).toBe(1);
    expect(await notice("Finnish").count()).toBe(1);

    await page.evaluate('window.installed.add("fi"); document.dispatchEvent(new Event("resume"));');
    await notice("Finnish").waitFor({ state: "detached" });
    expect(await notice("Swedish").count()).toBe(1);

    const web = await browser.newPage();
    await web.setContent("<main></main>");
    await web.addScriptTag({ content: bundle.outputFiles[0].text });
    await web.evaluate(() => new Promise(requestAnimationFrame));
    expect(await web.locator("main button").count()).toBe(0);
  } finally {
    await browser.close();
  }
});
