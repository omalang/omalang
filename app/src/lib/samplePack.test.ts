import "fake-indexeddb/auto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentIndex } from "./content";

const appRoot = process.cwd();
const packDir = path.join(appRoot, "public", "sample-pack");
const manifest = JSON.parse(fs.readFileSync(path.join(packDir, "manifest.json"), "utf8")) as {
  version: string;
};
const version = manifest.version;
const index = JSON.parse(
  fs.readFileSync(path.join(packDir, `index.${version}.json`), "utf8"),
) as {
  lessons: { m: [string, string, string | number][] }[];
};
const chunk = JSON.parse(
  fs.readFileSync(path.join(packDir, "chunks", version, "001.json"), "utf8"),
) as {
  lessons: Record<
    string,
    { nid: string; target: string; en: string; syns: string[]; def?: string; teaching_cue_en?: string }[]
  >;
};
const cardhash = JSON.parse(
  fs.readFileSync(path.join(packDir, `cardhash.${version}.json`), "utf8"),
) as Record<string, string[]>;

function sampleFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    const relative = url.replace(/^\/sample-pack\//, "");
    const file = path.join(packDir, relative);
    if (!fs.existsSync(file)) return new Response("not found", { status: 404 });
    return new Response(new Uint8Array(fs.readFileSync(file)), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("sample pack card hashes", () => {
  it("match the app's cardHash over the sample chunk", async () => {
    const { cardHash } = await import("./content");
    const expected: Record<string, string[]> = {};
    for (const members of Object.values(chunk.lessons)) {
      for (const member of members) {
        expected[member.nid] = [
          cardHash(member.en, member.target, member.syns, member.def ?? "", member.teaching_cue_en ?? ""),
        ];
      }
    }
    expect(cardhash).toEqual(expected);
    for (const lesson of index.lessons) {
      for (const triple of lesson.m) {
        expect(typeof triple[2]).toBe("number");
      }
    }
  });

  it("are read by loadCardHashes and hide and restore a reported sample word", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_OMALANG_SAMPLE", "1");
    vi.stubGlobal("fetch", sampleFetch());

    const content = await import("./content");
    const events = await import("./events");
    const reports = await import("./schedulerReports");
    const { publicSampleValue } = await import("../../scripts/build/public-sample.mjs");

    expect(publicSampleValue(appRoot, "static", "1")).toBe("1");

    const hashes = await content.loadCardHashes("qaa");
    expect(hashes).not.toBeNull();
    for (const [nid, list] of Object.entries(cardhash)) {
      expect(hashes?.get(nid)).toEqual(list);
    }
    const triple = index.lessons[0].m[0];
    expect(content.memberCardHash(triple, hashes)).toBe(cardhash["demo-taveli-1"][0]);

    const member = chunk.lessons["demo-mist-signals"][0];
    const sampleIndex = index as unknown as ContentIndex;
    await events.appendReportError({
      concept: member.nid,
      kind: "wrong_translation",
      card: { target: member.target, syns: member.syns, en: member.en },
    });
    reports.clearReportCaches();
    const hidden = await reports.filterReportedLite(index.lessons[0].m, "qaa", sampleIndex);
    expect(hidden.map((row) => row[0])).not.toContain(member.nid);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await events.appendReportRetract({ concept: member.nid, lang: "qaa" });
    reports.clearReportCaches();
    const restored = await reports.filterReportedLite(index.lessons[0].m, "qaa", sampleIndex);
    expect(restored.map((row) => row[0])).toContain(member.nid);

    await content.settleCourseStoresForTest();
    await events.closeEventStore();
  });
});
