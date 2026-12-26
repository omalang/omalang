/**
 * The phone's bottom bar at large text, in a browser with the real TabBar and its real styles: every label is
 * whole inside its own tab at 100 %, 130 % and 200 %, one row stays one row wherever the labels fit, and the
 * page keeps the bar's whole height free.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const appRoot = fileURLToPath(new URL("../../", import.meta.url));
let browser: Browser;
let script: string;
let styles: string;
let staticMarkup: string;

const nextStubs = {
  name: "next-stubs",
  setup(b: { onResolve: Function; onLoad: Function }) {
    b.onResolve({ filter: /^next\/(navigation|link)$/ }, (a: { path: string }) => ({ path: a.path, namespace: "next-stub" }));
    b.onLoad({ filter: /.*/, namespace: "next-stub" }, (a: { path: string }) => ({
      loader: "jsx",
      resolveDir: appRoot,
      contents: a.path === "next/link"
        ? "export default function Link({ prefetch, transitionTypes, children, ...rest }) { return <a {...rest}>{children}</a>; }"
        : `export const useRouter = () => ({ prefetch() {} }), usePathname = () => "/settings", useSearchParams = () => new URLSearchParams();`,
    }));
  },
};

const bundleDefine = {
  "process.env.NODE_ENV": JSON.stringify("production"),
  "process.env.NEXT_PUBLIC_POLKU_PRODUCT": JSON.stringify("omalang"),
  "process.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES": JSON.stringify("fi,sv"),
  "process.env": "{}",
};

beforeAll(async () => {
  const shared = {
    absWorkingDir: appRoot,
    plugins: [nextStubs],
    alias: { "@": "./src" },
    loader: { ".css": "local-css" as const },
    bundle: true,
    write: false,
    jsx: "automatic" as const,
    define: bundleDefine,
  };
  const live = await build({
    ...shared,
    stdin: {
      resolveDir: appRoot,
      loader: "tsx",
      contents: `
        import "./src/app/appearance/roles-retro.css";
        import "./src/app/appearance/roles-storybook.css";
        import { flushSync } from "react-dom";
        import { createRoot } from "react-dom/client";
        import { TabBar } from "./src/components/TabBar";
        flushSync(() => createRoot(document.getElementById("root")).render(<TabBar boot />));
      `,
    },
    outfile: "bar.js",
  });
  const painted = await build({
    ...shared,
    stdin: {
      resolveDir: appRoot,
      loader: "tsx",
      contents: `
        import { renderToStaticMarkup } from "react-dom/server";
        import { TabBar } from "./src/components/TabBar";
        export const html = renderToStaticMarkup(<TabBar boot />);
      `,
    },
    outfile: "boot.js",
    format: "iife",
    globalName: "BootBar",
  });
  script = live.outputFiles!.find((file) => file.path.endsWith(".js"))!.text;
  styles = live.outputFiles!.find((file) => file.path.endsWith(".css"))!.text;
  const bootScript = painted.outputFiles!.find((file) => file.path.endsWith(".js"))!.text;
  const page = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath() }).then(async (launched) => {
    browser = launched;
    return launched.newPage();
  });
  await page.setContent("<!doctype html><html><body></body></html>");
  await page.addScriptTag({ content: bootScript + "\nwindow.staticMarkup = BootBar.html;" });
  staticMarkup = await page.evaluate(() => (window as unknown as { staticMarkup: string }).staticMarkup);
  await page.close();
}, 20_000);
afterAll(async () => { await browser?.close(); });

function pageHtml(look: string, zoom: number, body: string) {
  return `<!doctype html><html data-next-build data-look-family="${look}" style="font: ${zoom * 0.16}px ${look === "retro" ? "monospace" : "sans-serif"}"><style>*, ::before, ::after { box-sizing: border-box; margin: 0 } a, button { font: inherit }</style>${body}</html>`;
}

function shippedFace(family: string, weight: number, file: string) {
  const data = readFileSync(new URL(`../../public/fonts/${file}`, import.meta.url)).toString("base64");
  return `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};src:url(data:font/woff2;base64,${data}) format("woff2");}`;
}

const shippedFonts = [
  shippedFace("Manrope", 700, "manrope/Manrope-Bold.woff2"),
  shippedFace("Manrope", 800, "manrope/Manrope-ExtraBold.woff2"),
  shippedFace("JetBrains Mono Narrow", 500, "jetbrains-mono-narrow/JetBrainsMonoOmalang83-Medium.woff2"),
  shippedFace("JetBrains Mono Narrow", 800, "jetbrains-mono-narrow/JetBrainsMonoOmalang83-ExtraBold.woff2"),
].join("");

function shippedHtml(look: string, zoom: number, body: string, faces = shippedFonts) {
  const family = look === "retro" ? "'JetBrains Mono Narrow', monospace" : "Manrope, sans-serif";
  return `<!doctype html><html data-next-build data-look-family="${look}" style="font-size:${zoom * 0.16}px;font-family:${family}"><style>${faces}*, ::before, ::after { box-sizing: border-box; margin: 0 } a, button { font: inherit }</style>${body}</html>`;
}

async function readBarBoxes(page: Page) {
  const tabs = page.locator("nav ul > li > a");
  const count = await tabs.count();
  const seen = [];
  for (let i = 0; i < count; i++) {
    const tab = tabs.nth(i);
    const box = await tab.boundingBox();
    const label = await tab.locator("span").boundingBox();
    seen.push({
      name: (await tab.innerText()).trim(),
      top: box?.y ?? 0,
      whole: !!box && !!label && label.x >= box.x - 0.5 && label.x + label.width <= box.x + box.width + 0.5,
    });
  }
  return {
    names: seen.map((tab) => tab.name),
    cut: seen.filter((tab) => !tab.whole).map((tab) => tab.name),
    rows: new Set(seen.map((tab) => Math.round(tab.top))).size,
  };
}

async function readBar(page: Page, mode: boolean | "paint" = true) {
  return page.evaluate(async (needsHeight) => {
    if (needsHeight !== "paint") {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }
    const bar = document.querySelector("nav ul")!;
    const tabs = [...bar.querySelectorAll<HTMLElement>(":scope > li > a")].map((tab) => {
      const text = document.createRange();
      text.selectNodeContents(tab.querySelector("span")!);
      const label = text.getBoundingClientRect(), box = tab.getBoundingClientRect();
      return { name: tab.textContent, top: box.top, width: box.width, whole: label.left >= box.left && label.right <= box.right && label.bottom <= innerHeight && text.getClientRects().length === 1 };
    });
    const keptValue = document.documentElement.style.getPropertyValue("--app-tabbar-height");
    return {
      names: tabs.map((tab) => tab.name),
      cut: tabs.filter((tab) => !tab.whole).map((tab) => tab.name),
      rows: new Set(tabs.map((tab) => tab.top)).size,
      widths: new Set(tabs.map((tab) => Math.round(tab.width))).size,
      kept: needsHeight === true
        ? keptValue !== "" && parseFloat(keptValue) === bar.getBoundingClientRect().height
        : keptValue === "" || parseFloat(keptValue) === bar.getBoundingClientRect().height,
      height: bar.getBoundingClientRect().height,
    };
  }, mode);
}

/** Label widths on their own, outside the bar, in the same face and size the tabs use. */
async function standaloneLabels(page: Page) {
  return page.evaluate(() => {
    const labels = [...document.querySelectorAll<HTMLElement>("nav ul > li > a > span")];
    return labels.map((label) => {
      const clone = label.cloneNode(true) as HTMLElement;
      clone.style.cssText = "position:absolute;left:-9999px;max-width:none;overflow:visible;width:auto;white-space:nowrap;";
      label.parentElement!.appendChild(clone);
      const text = document.createRange();
      text.selectNodeContents(clone);
      const width = text.getBoundingClientRect().width;
      clone.remove();
      return { name: label.textContent, width };
    });
  });
}

/** Inner width of one tab while the bar is held on a single row. */
async function oneRowInner(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector("nav ul") as HTMLElement;
    const two = bar.hasAttribute("data-two-rows");
    bar.removeAttribute("data-two-rows");
    const tab = bar.querySelector<HTMLElement>(":scope > li > a")!;
    const style = getComputedStyle(tab);
    const inner = tab.getBoundingClientRect().width
      - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
    if (two) bar.setAttribute("data-two-rows", "");
    return inner;
  });
}

async function expectedRows(page: Page) {
  const labels = await standaloneLabels(page);
  const inner = await oneRowInner(page);
  return labels.some((label) => label.width > inner) ? 2 : 1;
}

async function open(look: string, width: number, zoom: number) {
  const page = await browser.newPage({ viewport: { width, height: 740 } });
  await page.setContent(pageHtml(look, zoom, `<div id="root"></div>`));
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: script });
  const see = async () => {
    const { height: _height, ...rest } = await readBar(page);
    return rest;
  };
  return { page, see };
}

async function openStatic(look: string, width: number, zoom: number) {
  const page = await browser.newPage({ viewport: { width, height: 740 } });
  await page.setContent(pageHtml(look, zoom, `<style>${styles}</style><div id="root">${staticMarkup}</div>`));
  return page;
}

const whole = { names: ["Home", "Trail", "Library", "Settings"], cut: [], widths: 1, kept: true };

describe.each(["storybook", "retro"])("the bottom bar in %s", (look) => {
  it.each([320, 360, 411])("shows every label whole at %i px at every text size", async (width) => {
    for (const zoom of [100, 130, 200] as const) {
      const { page, see } = await open(look, width, zoom);
      const rows = await expectedRows(page);
      expect(await see(), `${zoom} %`).toEqual({ ...whole, rows });
      await page.close();
    }
  });

  it("follows the text size and the width while it is open, and returns to one row", async () => {
    const { page, see } = await open(look, 360, 100);
    const size = (px: number) => page.evaluate((value) => { document.documentElement.style.fontSize = value + "px"; }, px);
    await size(32);
    expect(await see()).toEqual({ ...whole, rows: 2 });
    await page.setViewportSize({ width: 600, height: 740 });
    expect(await see()).toEqual({ ...whole, rows: 1 });
    await page.setViewportSize({ width: 360, height: 740 });
    expect(await see()).toEqual({ ...whole, rows: 2 });
    await size(16);
    expect(await see()).toEqual({ ...whole, rows: 1 });
    await page.close();
  });

  it.each([320, 360, 411])("keeps every label whole from the static paint at %i px, then the script does not jump at 100 or 200 percent", async (width) => {
    for (const zoom of [100, 130, 200] as const) {
      const page = await openStatic(look, width, zoom);
      const before = await readBar(page, false);
      expect(before.cut, `${zoom} % before script`).toEqual([]);
      expect(before.names).toEqual(whole.names);
      if (zoom === 100) expect(before.rows, "100 % stays one row before the script").toBe(1);
      await page.addScriptTag({ content: script });
      const after = await readBar(page);
      expect(after.cut, `${zoom} % after script`).toEqual([]);
      if (zoom === 100 || zoom === 200) expect(after.rows, `${zoom} % row count after the script`).toBe(before.rows);
      if (zoom === 100) {
        expect(after.rows).toBe(1);
        expect(after.height).toBe(before.height);
      }
      await page.close();
    }
  });

  it("keeps every label whole one pixel and a fraction of a pixel on both sides of the fit limit, and stays on one row whenever all four fit", async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
    await page.setContent(pageHtml(look, 100, `<div id="root"></div>`));
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: script });

    const base = await page.evaluate(() => {
      const bar = document.querySelector("nav ul") as HTMLElement;
      bar.removeAttribute("data-two-rows");
      const tab = bar.querySelector<HTMLElement>(":scope > li > a")!;
      const style = getComputedStyle(tab);
      const inner = tab.getBoundingClientRect().width
        - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
      const widths = [...bar.querySelectorAll<HTMLElement>(":scope > li > a > span")].map((label) => {
        const clone = label.cloneNode(true) as HTMLElement;
        clone.style.cssText = "position:absolute;left:-9999px;max-width:none;overflow:visible;width:auto;white-space:nowrap;";
        label.parentElement!.appendChild(clone);
        const text = document.createRange();
        text.selectNodeContents(clone);
        const width = text.getBoundingClientRect().width;
        clone.remove();
        return width;
      });
      return { inner, longest: Math.max(...widths), font: parseFloat(getComputedStyle(document.documentElement).fontSize) };
    });

    // One pixel and a fraction of a pixel on both sides of the width where the longest label just fits.
    for (const delta of [-1, -0.4, 0.4, 1]) {
      const size = base.font * (base.inner + delta) / base.longest;
      await page.evaluate((value) => { document.documentElement.style.fontSize = value + "px"; }, size);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const labels = await standaloneLabels(page);
      const inner = await oneRowInner(page);
      const longest = Math.max(...labels.map((label) => label.width));
      expect(longest, `font ${size}px longest label`).toBeGreaterThan(inner + delta - 0.2);
      expect(longest, `font ${size}px longest label`).toBeLessThan(inner + delta + 0.2);
      const rows = labels.some((label) => label.width > inner) ? 2 : 1;
      const seen = await readBar(page);
      expect(seen.cut, `font ${size}px`).toEqual([]);
      expect(seen.rows, `font ${size}px`).toBe(rows);
      if (rows === 1) expect(seen.widths).toBe(1);
    }
    await page.close();
  });

  it("matches the script's rows on the static page at 100 and 200 percent with the shipped fonts", { timeout: 60_000 }, async () => {
    // Fit widths measured with Manrope and JetBrains Mono Narrow: the first width that holds one row.
    const edges = look === "retro"
      ? { 100: 256, 200: 440 }
      : { 100: 248, 200: 468 };
    for (const zoom of [100, 200] as const) {
      const widths = [320, 360, 411, 480, edges[zoom] - 1, edges[zoom], 591, 592, 593];
      for (const width of widths) {
        const page = await browser.newPage({ viewport: { width, height: 740 } });
        await page.setContent(shippedHtml(look, zoom, `<style>${styles}</style><div id="root">${staticMarkup}</div>`));
        await page.evaluate(async (lookName) => {
          const faces = lookName === "retro"
            ? ['500 16px "JetBrains Mono Narrow"', '800 16px "JetBrains Mono Narrow"', '500 32px "JetBrains Mono Narrow"', '800 32px "JetBrains Mono Narrow"']
            : ["700 16px Manrope", "800 16px Manrope", "700 32px Manrope", "800 32px Manrope"];
          await Promise.all(faces.map((face) => document.fonts.load(face)));
          await document.fonts.ready;
        }, look);
        const before = await readBar(page, false);
        expect(before.cut, `${width}px ${zoom}% before script`).toEqual([]);
        await page.addScriptTag({ content: script });
        const after = await readBar(page);
        expect(after.cut, `${width}px ${zoom}% after script`).toEqual([]);
        expect(after.rows, `${width}px ${zoom}%`).toBe(before.rows);
        expect(after.kept, `${width}px ${zoom}% height`).toBe(true);
        const face = await page.evaluate(() => getComputedStyle(document.querySelector("nav ul span")!).fontFamily);
        expect(face, `${width}px ${zoom}% font`).toContain(look === "retro" ? "JetBrains Mono Narrow" : "Manrope");
        const loaded = await page.evaluate((lookName) => document.fonts.check(lookName === "retro" ? '800 16px "JetBrains Mono Narrow"' : "800 16px Manrope"), look);
        expect(loaded, `${width}px ${zoom}% font loaded`).toBe(true);
        await page.close();
      }
    }
  });

  it("keeps every label whole with script execution off", { timeout: 60_000 }, async () => {
    for (const width of [320, 360, 411, 480]) {
      for (const zoom of [100, 130, 200] as const) {
        const page = await browser.newPage({ viewport: { width, height: 740 }, javaScriptEnabled: false });
        await page.setContent(pageHtml(look, zoom, `<style>${styles}</style><div id="root">${staticMarkup}</div>`));
        const seen = await readBar(page, "paint");
        expect(seen.names).toEqual(whole.names);
        expect(seen.cut, `${width}px ${zoom}%`).toEqual([]);
        if (zoom === 100) expect(seen.rows, `${width}px 100%`).toBe(1);
        expect([1, 2], `${width}px ${zoom}% rows`).toContain(seen.rows);
        await page.close();
      }
    }
  });

  it("keeps two tabs in each script-free row just below the 17 rem limit, and four columns just above it", async () => {
    const tabsPerRow = async (width: number, fontPx: number) => {
      const page = await browser.newPage({ viewport: { width, height: 740 }, javaScriptEnabled: false });
      await page.setContent(`<!doctype html><html data-next-build data-look-family="${look}" style="font-size: ${fontPx}px"><style>*, ::before, ::after { box-sizing: border-box; margin: 0 } a, button { font: inherit }</style><style>${styles}</style><div id="root">${staticMarkup}</div></html>`);
      const counts = await page.evaluate(() => {
        const tops = [...document.querySelectorAll("nav ul > li > a")].map((tab) => Math.round(tab.getBoundingClientRect().top));
        const rows = new Map<number, number>();
        for (const top of tops) rows.set(top, (rows.get(top) ?? 0) + 1);
        return [...rows.values()];
      });
      await page.close();
      return counts;
    };
    expect(await tabsPerRow(397, 23.36), "397 px at 23.36 px").toEqual([2, 2]);
    expect(await tabsPerRow(408, 24), "408 px at 24 px").toEqual([4]);
  });

  it("does not drop from two rows to one when the Retro font arrives at 480 px and 200 percent", async () => {
    if (look !== "retro") return;
    const page = await browser.newPage({ viewport: { width: 480, height: 740 } });
    await page.setContent(shippedHtml(look, 200, `<style>${styles}</style><div id="root">${staticMarkup}</div>`, ""));
    const held = await readBar(page, false);
    await page.addStyleTag({ content: shippedFonts });
    await page.evaluate(async () => {
      await Promise.all([
        document.fonts.load('500 32px "JetBrains Mono Narrow"'),
        document.fonts.load('800 32px "JetBrains Mono Narrow"'),
      ]);
      await document.fonts.ready;
    });
    const arrived = await readBar(page, false);
    await page.addScriptTag({ content: script });
    const live = await readBar(page);
    expect(held.rows, "while the font is held").toBe(2);
    expect(arrived.rows, "after the font arrives").toBe(held.rows);
    expect(live.rows, "after the live component starts").toBe(held.rows);
    expect(held.cut).toEqual([]);
    expect(arrived.cut).toEqual([]);
    expect(live.cut).toEqual([]);
    await page.close();
  });

  it.each([360, 480])("keeps the bar on the bottom edge at %i px, and no ancestor becomes its containing block", async (width) => {
    for (const scripted of [false, true]) {
      const page = await browser.newPage({ viewport: { width, height: 740 }, javaScriptEnabled: scripted });
      await page.setContent(pageHtml(look, 100, `<style>${styles}</style><div id="root">${staticMarkup}</div>`));
      const seen = await page.evaluate(() => {
        const bar = document.querySelector("nav ul")!;
        const ancestors = [];
        for (let node = bar.parentElement; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          ancestors.push({
            containerType: style.containerType,
            contain: style.contain,
            transform: style.transform,
            filter: style.filter,
          });
        }
        return { bottom: bar.getBoundingClientRect().bottom, viewport: window.innerHeight, ancestors };
      });
      expect(seen.bottom, `${width}px scripted=${scripted}`).toBe(seen.viewport);
      for (const ancestor of seen.ancestors) {
        expect(ancestor.containerType).toBe("normal");
        expect(ancestor.contain).toBe("none");
        expect(ancestor.transform).toBe("none");
        expect(ancestor.filter).toBe("none");
      }
      await page.close();
    }
  });
});
