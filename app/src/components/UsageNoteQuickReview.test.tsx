import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import tailwind from "@tailwindcss/postcss";
import postcss from "postcss";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUICK_REVIEW_DWELL_MS } from "@/lib/sessionFeedback";

const browserPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath();
const note = "also das Barock";
const member = { nid: "barock", en: "baroque", target: "Barock", pos: "noun", syns: [], extras: { forms: { article: "der" } }, usage_note_en: note };

describe.runIf(existsSync(browserPath))("usage notes on the classic cards", () => {
  let browser: Browser;
  let bundle: string;
  let styles: string;

  beforeAll(async () => {
    const appRoot = fileURLToPath(new URL("../../", import.meta.url));
    const { outputFiles } = await build({
      absWorkingDir: appRoot,
      stdin: {
        resolveDir: appRoot,
        loader: "tsx",
        contents: `
          import { useState } from "react";
          import { createRoot } from "react-dom/client";
          import { McExercise, TypedExercise, GenderExercise } from "./src/components/GauntletCard";
          import { PaceProvider } from "./src/components/Pace";
          import { ReviewCard } from "./src/components/ReviewCard";
          const member = ${JSON.stringify(member)};
          const lesson = { id: "art", title: "Art", theme: "art", r: 1, c: 1, order: 1, seq: 1, members: [member] };
          const noop = () => undefined;
          function Fixture() {
            const [advanced, setAdvanced] = useState(false);
            const onResult = () => setAdvanced(true);
            if (advanced) return <p>Next word</p>;
            const card = document.body.dataset.card;
            if (card === "review") {
              return [member, { ...member, nid: "control", usage_note_en: undefined }].map(word => (
                <ReviewCard key={word.nid} member={word} lesson={lesson} direction="flip_back"
                  record={false} onGraded={noop} onKnown={noop} onReported={noop} />
              ));
            }
            return (
              <PaceProvider value={{ quick: true }}>
                {card === "choose" && <McExercise member={member} lesson={lesson} forward mcPool={[]}
                  authored={{options: ["baroque", "modern"], correctIndex: 0}} onResult={onResult} />}
                {card === "type" && <TypedExercise member={member} onResult={onResult} />}
                {card === "gender" && <GenderExercise member={member} language="de" onResult={onResult} />}
              </PaceProvider>
            );
          }
          createRoot(document.querySelector("main")).render(<Fixture />);
        `,
      },
      alias: { "@": "./src" },
      outfile: "proof.js",
      loader: { ".css": "local-css" },
      bundle: true,
      write: false,
      jsx: "automatic",
      define: { "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}" },
    });
    bundle = outputFiles.find((file) => file.path.endsWith(".js"))!.text;
    const utilities = await postcss([tailwind({ base: appRoot })]).process(
      '@import "tailwindcss" source(none); @source "./ReviewCard.tsx"; @source "./WordUsageNotes.tsx";',
      { from: fileURLToPath(new URL("./ReviewCard.tsx", import.meta.url)) },
    );
    styles = outputFiles.find((file) => file.path.endsWith(".css"))!.text + utilities.css;
    browser = await chromium.launch({ executablePath: browserPath, headless: true });
  }, 15_000);

  afterAll(async () => { await browser?.close(); });

  async function openFixture(card: string): Promise<Page> {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const url = "https://usage-note.test/";
    await page.route("**/*", (route) => route.request().url() === url
      ? route.fulfill({ contentType: "text/html", body: `<body data-card="${card}"><main></main></body>` })
      : route.abort());
    const pageErrors: Error[] = [];
    page.on("pageerror", (error) => pageErrors.push(error));
    await page.goto(url);
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: bundle });
    await page.locator("main button").first().waitFor({ timeout: 2_000 }).catch((error) => {
      throw pageErrors[0] ?? error;
    });
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1_000));
    await page.evaluate(() => {
      const mark = performance.mark.bind(performance);
      performance.mark = (name, options) => {
        if (name === "polku-pace-start") document.body.dataset.dwellStart = String(Date.now());
        return mark(name, options);
      };
    });
    return page;
  }

  async function submit(page: Page, card: string, remaining = 10) {
    if (card === "type") {
      await page.getByRole("textbox").fill("Barock");
      await page.clock.runFor(100);
    } else {
      await page.locator('[data-choice-number="1"]').evaluate((button: HTMLButtonElement) => button.click());
    }
    for (let frame = 0; frame < 20 && !(await page.locator("[data-dwell-start]").count()); frame++) {
      await page.clock.runFor(16);
    }
    const elapsed = await page.evaluate(() => Date.now() - Number(document.body.dataset.dwellStart));
    expect(elapsed).toBeLessThan(QUICK_REVIEW_DWELL_MS - remaining);
    await page.clock.runFor(QUICK_REVIEW_DWELL_MS - elapsed - remaining);
  }

  async function dismissAndAdvance(page: Page) {
    await page.keyboard.press("Escape");
    // Native dialog close dispatches on the next animation frame. The resumed
    // timeout uses the original deadline, which may have already elapsed.
    await page.locator("dialog").waitFor({ state: "detached" });
    await page.clock.runFor(40);
    expect(await page.getByText("Next word", { exact: true }).count()).toBe(1);
  }

  it.each(["choose", "type", "gender"])("resumes classic %s after the dialog outlasts the dwell", async (card) => {
    const page = await openFixture(card);
    try {
      expect(await page.getByRole("button", { name: "Usage note" }).count()).toBe(0);
      await submit(page, card);
      await page.getByRole("button", { name: "Usage note" }).evaluate((button: HTMLButtonElement) => button.click());
      expect(await page.getByRole("dialog").getByText(note).count()).toBe(1);
      await page.clock.runFor(500);
      expect(await page.getByText("Next word", { exact: true }).count()).toBe(0);
      await dismissAndAdvance(page);
    } finally {
      await page.close();
    }
  });

  it.each(["pointer", "Space", "Enter"])("honors intentional %s activation across the typed dwell deadline", async (input) => {
    const page = await openFixture("type");
    try {
      await submit(page, "type");
      const button = page.getByRole("button", { name: "Usage note" });
      if (input === "pointer") {
        const { x, y, width, height } = (await button.boundingBox())!;
        await page.mouse.move(x + width / 2, y + height / 2);
        await page.mouse.down();
      } else {
        await button.focus();
        await page.keyboard.down(input);
      }
      expect(await page.locator('[data-lk-pause="held"]').count()).toBe(1);
      await page.clock.runFor(25);
      expect(await page.getByText("Next word", { exact: true }).count()).toBe(0);
      if (input === "pointer") await page.mouse.up();
      else await page.keyboard.up(input);
      expect(await page.getByRole("dialog").getByText(note).count()).toBe(1);
      await dismissAndAdvance(page);
    } finally {
      await page.close();
    }
  });

  it("resumes the remaining dwell after an early dismissal", async () => {
    const page = await openFixture("gender");
    try {
      await submit(page, "gender", 150);
      await page.getByRole("button", { name: "Usage note" }).evaluate((button: HTMLButtonElement) => button.click());
      await page.keyboard.press("Escape");
      await page.locator("dialog").waitFor({ state: "detached" });
      await page.clock.runFor(100);
      expect(await page.getByText("Next word", { exact: true }).count()).toBe(0);
      await page.clock.runFor(75);
      expect(await page.getByText("Next word", { exact: true }).count()).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("reserves equal space on both classic review cards after flipping", async () => {
    const page = await openFixture("review");
    try {
      const cards = page.locator(".nature-card:has(> button.review-word-card)");
      for (const flip of await cards.locator('button[aria-pressed]').all()) {
        await flip.evaluate((button: HTMLButtonElement) => button.click());
      }
      const noteButton = cards.first().getByRole("button", { name: "Usage note" });
      expect(await noteButton.count()).toBe(1);
      expect((await noteButton.boundingBox())?.height).toBe(44);
      expect((await noteButton.boundingBox())?.width).toBe(44);
      expect(await noteButton.evaluate((button) => button.parentElement?.parentElement?.nextElementSibling?.matches("button[aria-pressed]"))).toBe(true);
      expect(await cards.evaluateAll((elements) => elements.map((card) => card.getBoundingClientRect().height)))
        .toEqual(Array(2).fill((await cards.first().boundingBox())!.height));
    } finally {
      await page.close();
    }
  });
});
