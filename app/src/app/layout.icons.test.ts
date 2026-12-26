import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PRODUCT_REGISTRY, type ProductId } from "@/lib/product";
import { createManifest } from "@/lib/webManifest";

function iconUrls(value: unknown): string[] {
  const out: string[] = [];
  const visit = (item: unknown) => {
    if (typeof item === "string") out.push(item);
    else if (Array.isArray(item)) item.forEach(visit);
    else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      if (typeof record.url === "string") out.push(record.url);
      else if (typeof record.src === "string") out.push(record.src);
      else Object.values(record).forEach(visit);
    }
  };
  visit(value);
  return out;
}

function expectIconsExist(urls: readonly string[]) {
  for (const url of urls) {
    expect(url.startsWith("/")).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), "public", url.slice(1))), url).toBe(true);
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("icons named by the app exist in public/", () => {
  for (const product of Object.keys(PRODUCT_REGISTRY) as ProductId[]) {
    for (const dev of [false, true]) {
      it(`manifest for ${product} with dev ${dev}`, () => {
        vi.stubEnv("NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", dev ? "1" : "0");
        const manifest = createManifest(PRODUCT_REGISTRY[product]);
        const urls = iconUrls(manifest.icons);
        expect(urls.length).toBeGreaterThan(0);
        expectIconsExist(urls);
      });

      it(`layout for ${product} with dev ${dev}`, async () => {
        vi.resetModules();
        vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", product);
        if (product === "omalang") vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
        vi.stubEnv("NEXT_PUBLIC_POLKU_PREVIEW_FEATURES", dev ? "1" : "0");
        const { metadata } = await import("@/app/layout");
        expectIconsExist(iconUrls(metadata.icons));
      });
    }
  }
});
