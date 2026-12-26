import React from "react";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import type { Lesson, LessonMember } from "@/lib/content";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  RegisterChip,
  UsageFrameNote,
  UsageNoteSlot,
  usageNotes,
  registerLabel,
  registerVisible,
  validUsageFrame,
  validUsageFrames,
} from "./WordUsageNotes";
import { FlipStep, GenderExercise, McExercise, TypedExercise } from "./GauntletCard";
import { ArticleView, ChooseView, SeeItView, TypeView } from "./LakelandSteps";
import { LakelandFlipCard } from "./LakelandLesson";
import { BrowseLookContext } from "./BrowseLook";
import { NoteRowItem } from "./LessonNoteRow";
import { ReviewCard } from "./ReviewCard";

describe("register chip (#467)", () => {
  it("labels every marked register in the compiler vocabulary and ignores standard, null and unknown", () => {
    for (const rg of ["colloquial", "slang", "informal", "vulgar", "dialectal", "archaic", "obsolete", "formal", "literary", "derogatory", "offensive", "humorous", "poetic", "technical"]) {
      expect(registerLabel(rg), rg).not.toBeNull();
    }
    for (const rg of ["standard", null, undefined, "", "toString", "made-up"]) {
      expect(registerLabel(rg)).toBeNull();
    }
  });

  it("shows mild registers on the reveal only and strong ones on the prompt too", () => {
    expect(registerVisible("colloquial", false)).toBe(false);
    expect(registerVisible("colloquial", true)).toBe(true);
    expect(registerVisible("technical", false)).toBe(false);
    expect(registerVisible("technical", true)).toBe(true);
    expect(renderToStaticMarkup(<RegisterChip member={{ rg: "technical" }} revealed />)).toContain("Technical");
    expect(registerVisible("vulgar", false)).toBe(true);
    expect(registerVisible("offensive", false)).toBe(true);
    expect(renderToStaticMarkup(<RegisterChip member={{ rg: "colloquial" }} revealed />)).toContain("Colloquial");
    expect(renderToStaticMarkup(<RegisterChip member={{ rg: "colloquial" }} revealed={false} />)).toBe("");
    expect(renderToStaticMarkup(<RegisterChip member={{ rg: null }} revealed />)).toBe("");
  });
});

describe("usage frame (#465)", () => {
  it("keeps the English translation outside the Ukrainian font boundary", () => {
    const example = "\u043f\u02bc\u044f\u0442\u044c";
    const html = renderToStaticMarkup(
      <UsageFrameNote member={{ fr: [{ text: "Fixture frame", example, en: "Five." }] }} lang="uk" />,
    );
    const translated = html.match(/<p\b[^>]*>[\s\S]*?<\/p>/g)?.find((paragraph) => paragraph.includes("Five."));
    expect(translated).toBeDefined();
    expect(translated?.slice(0, translated.indexOf(">"))).not.toContain('lang="uk"');
    expect(translated).toMatch(new RegExp(`<span[^>]*lang="uk"[^>]*>${example}</span><span[^>]*lang="en"[^>]*>Five\\.</span>`));
  });

  it("renders a well-formed frame with its example", () => {
    const html = renderToStaticMarkup(
      <UsageFrameNote member={{ fr: [{ text: "kukaan + negation", example: "Kukaan ei tullut.", en: "No one came." }] }} lang="fi" />
    );
    expect(html).toContain("USED AS");
    expect(html).toContain("kukaan + negation");
    expect(html).toContain("Kukaan ei tullut.");
    expect(html).toContain("No one came.");
    expect(html).toContain('lang="fi"');
  });

  it("ignores missing or malformed frames", () => {
    expect(validUsageFrame(null)).toBeNull();
    expect(validUsageFrame({ text: "  " })).toBeNull();
    expect(validUsageFrame({ text: 7 })).toBeNull();
    expect(validUsageFrame(["inte ... heller"])).toBeNull();
    expect(validUsageFrame({ text: "inte ... heller" })).toEqual({ text: "inte ... heller", example: undefined, en: undefined });
    expect(renderToStaticMarkup(<UsageFrameNote member={{ fr: undefined }} lang="sv" />)).toBe("");
  });

  it("renders several frames in compiled order and drops malformed entries", () => {
    const frames = [{ text: "ångra sig" }, { text: 7 }, { text: "ångra att …", example: "Jag ångrar att jag kom." }];
    expect(validUsageFrames(frames).map((frame) => frame.text)).toEqual(["ångra sig", "ångra att …"]);
    expect(validUsageFrames({ text: "not an array" })).toEqual([]);
    const html = renderToStaticMarkup(<UsageFrameNote member={{ fr: frames as never }} lang="sv" />);
    expect(html.indexOf("ångra sig")).toBeLessThan(html.indexOf("ångra att"));
  });
});

const member: LessonMember = {
  nid: "note-word",
  en: "baroque",
  target: "der Barock",
  pos: "noun",
  syns: [],
  extras: {},
};
const noteLabel = 'aria-label="Usage note"';

describe("tap-only usage notes", () => {
  it("reads either field, trims both and drops blank values", () => {
    expect(usageNotes({ gender_note_en: "  traditional form ", usage_note_en: " also used elsewhere " }))
      .toEqual(["traditional form", "also used elsewhere"]);
    expect(usageNotes({ gender_note_en: "", usage_note_en: "  " })).toEqual([]);
    expect(renderToStaticMarkup(<UsageNoteSlot member={member} revealed />)).not.toContain(noteLabel);
    for (const field of ["gender_note_en", "usage_note_en"] as const) {
      const card = { ...member, [field]: "Used in art history." };
      const prompt = renderToStaticMarkup(<UsageNoteSlot member={card} revealed={false} />);
      const revealed = renderToStaticMarkup(<UsageNoteSlot member={card} revealed />);
      expect(prompt).not.toContain(noteLabel);
      expect(prompt).not.toContain("Used in art history.");
      expect(revealed).toContain(noteLabel);
      expect(revealed).not.toContain("Used in art history.");
    }
  });

  it("deduplicates the paired Barock payload from the compiler after trimming", () => {
    expect(usageNotes({ gender_note_en: "also das Barock", usage_note_en: " also das Barock " }))
      .toEqual(["also das Barock"]);
  });

  it("reserves the same fixed-size card slot with and without a note", () => {
    const renderSlot = (card: LessonMember) =>
      renderToStaticMarkup(<UsageNoteSlot member={card} revealed />).split(">")[0];
    const empty = renderSlot(member);
    expect(empty).toContain("size-[44px] shrink-0");
    expect(renderSlot({ ...member, usage_note_en: "An art term." })).toBe(empty);
  });
});

const noop = () => undefined;
const lesson: Lesson = { id: "note-lesson", title: "Art", theme: "art", r: 1, c: 1, order: 1, seq: 1, members: [member] };
const russian = { ...member, target: "замок", usage_note_en: "Stress distinguishes ЗА́МОК." };
const ukrainian = { ...member, target: "п'ять", usage_note_en: "The form П’ЯТЬ is used here." };
const gender = { ...member, target: "kot", extras: { forms: { gender: "masculine-animate" } }, usage_note_en: "This noun is masculine animate." };
const meaning = { ...member, usage_note_en: "The correct meaning is baroque." };
const article = { ...member, usage_note_en: "The alternate is das." };
const synonym = { ...member, syns: ["ornate"], usage_note_en: "You can also answer ornate." };
const choose = { options: ["baroque", "modern"], correctIndex: 0 };
const reveal = { result: null, restored: false, affirmationIndex: 0, onAdvance: noop };

describe("usage note visibility on word-card surfaces", () => {
  it.each([
    ["classic review", russian, <ReviewCard member={russian} lesson={lesson} direction="flip_back" onGraded={noop} onKnown={noop} onReported={noop} />],
    ["Lakeland review", ukrainian, <LakelandFlipCard member={ukrainian} lesson={lesson} lang="uk" forward={false} revealed={false} example={null} onAdvance={noop} review />],
    ["classic lesson flip", russian, <FlipStep member={russian} lesson={lesson} forward={false} renderFlag={() => null} onDone={noop} />],
    ["Lakeland lesson step", ukrainian, <SeeItView member={ukrainian} lesson={lesson} lang="uk" forward={false} revealed={false} example={null} primaryLabel="Show the word" onAdvance={noop} flag={null} known={null} />],
    ["classic choose", meaning, <McExercise member={meaning} lesson={lesson} forward authored={choose} mcPool={[]} onResult={noop} />],
    ["Lakeland choose", meaning, <ChooseView member={meaning} lesson={lesson} lang="de" forward {...choose} picked={null} hint="Pick the English meaning" onPick={noop} {...reveal} />],
    ["classic type", synonym, <TypedExercise member={synonym} onResult={noop} />],
    ["Lakeland type", synonym, <TypeView member={synonym} lang="de" value="" hintUsed={false} hintsLeft={2} onReveal={() => {}} inputRef={{ current: null }} onChange={noop} onSubmit={noop} onHint={noop} {...reveal} />],
    ["classic gender", gender, <GenderExercise member={gender} language="pl" onResult={noop} />],
    ["Lakeland gender", gender, <ArticleView member={gender} lang="pl" question="kot" options={["masculine-animate", "feminine"]} answer="masculine-animate" selected={null} label="Choose the gender" groupLabel="Gender choices" onChoose={noop} {...reveal} />],
    ["classic article", article, <GenderExercise member={article} language="de" onResult={noop} />],
  ] as const)("keeps the note and its opener off the %s prompt", (_, word, card) => {
    const markup = renderToStaticMarkup(card);
    expect(markup).toContain("data-usage-note-slot");
    expect(markup).not.toContain(noteLabel);
    expect(markup).not.toContain(word.usage_note_en);
  });

  it("offers the note on an already revealed lesson row and keeps the text tap-only", () => {
    const markup = renderToStaticMarkup(
      <BrowseLookContext.Provider value={{ styles: {}, lakeland: false }}>
        <NoteRowItem lang="uk" row={{ member: ukrainian, state: "new", due: false, injected: false }} />
      </BrowseLookContext.Provider>,
    );
    expect(markup).toContain(noteLabel);
    expect(markup).not.toContain(ukrainian.usage_note_en);
  });
});

const browserPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath();
it.runIf(existsSync(browserPath))("opens the sheet and restores focus after every dismissal", async () => {
  const appRoot = fileURLToPath(new URL("../../", import.meta.url));
  const { outputFiles } = await build({
    absWorkingDir: appRoot,
    stdin: {
      resolveDir: appRoot,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { UsageNoteSlot } from "./src/components/WordUsageNotes";
        createRoot(document.querySelector("main")).render(
          <div onClick={() => document.body.dataset.advanced = "true"}>
            <UsageNoteSlot member={${JSON.stringify({ ...member, usage_note_en: "An art term." })}} revealed />
          </div>
        );
      `,
    },
    alias: { "@": "./src" },
    bundle: true,
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}" },
  });
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent("<main></main>");
    await page.addScriptTag({ content: outputFiles[0].text });
    const opener = page.getByRole("button", { name: "Usage note" });
    const dialog = page.getByRole("dialog", { name: "Usage note" });
    const close = dialog.getByRole("button", { name: "Close" });
    expect(await page.getByText("An art term.").count()).toBe(0);
    for (const dismiss of [
      () => page.keyboard.press("Escape"),
      () => close.click(),
      () => page.mouse.click(0, 0),
    ]) {
      await opener.press("Enter");
      await dialog.waitFor();
      expect(await dialog.getByText("An art term.").isVisible()).toBe(true);
      for (const key of ["Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        expect(await close.evaluate((node) => node === document.activeElement)).toBe(true);
      }
      await dismiss();
      await page.locator("dialog").waitFor({ state: "detached" });
      expect(await opener.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(await page.locator("body").getAttribute("data-advanced")).toBeNull();
      expect(await page.getByText("An art term.").count()).toBe(0);
    }
  } finally {
    await browser.close();
  }
}, 15_000);
