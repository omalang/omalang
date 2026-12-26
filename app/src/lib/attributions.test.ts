import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("attributions", () => {
  it("sample lists only the sample pack and the fonts", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_OMALANG_SAMPLE", "1");
    const { OWN_PARTS, SOURCE_CREDITS } = await import("./attributions");
    expect(OWN_PARTS.map((part) => part.name)).toEqual(["The program"]);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "public/sample-pack/manifest.json"), "utf8"),
    ) as { title: string; attribution: string; licence: string; licence_url: string };

    const ids = SOURCE_CREDITS.map((credit) => credit.id);
    expect(ids).toContain("taveli");
    expect(ids).not.toContain("wiktionary-dbnary");
    expect(ids).not.toContain("voikko");
    const taveli = SOURCE_CREDITS.find((credit) => credit.id === "taveli");
    expect(taveli?.credit).toContain(manifest.attribution);
    expect(taveli?.licence).toBe(manifest.licence);
    expect(taveli?.licenceUrl).toBe(manifest.licence_url);
    for (const credit of SOURCE_CREDITS) {
      for (const href of [credit.licenceUrl, ...(credit.links?.map((link) => link.href) ?? [])]) {
        if (href.startsWith("/")) {
          expect(fs.existsSync(path.join(process.cwd(), "public", href.slice(1))), href).toBe(true);
        }
      }
    }
  });

  it("real app keeps the full credit list", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
    const { SOURCE_CREDITS } = await import("./attributions");
    expect(SOURCE_CREDITS.map((credit) => credit.id)).toEqual([
      "wiktionary-dbnary",
      "wiktionary-kaikki",
      "lexin",
      "saldo",
      "keha",
      "wordfreq",
      "talbanken",
      "tatoeba",
      "voikko",
    ]);
  });
});
