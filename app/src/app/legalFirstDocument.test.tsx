import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The privacy notice and the terms of use are in the first document
// the server sends, through the real root layout, with accounts set up or
// not. The account values are invented; nothing connects.

const location = vi.hoisted(() => {
  vi.stubEnv("POLKU_PREVIEW", "0");
  return { path: "/privacy" };
});
vi.mock("next/navigation", async (load) => ({
  ...(await load<typeof import("next/navigation")>()),
  usePathname: () => location.path,
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
// Sync is account-owned: it shows in the document as this mark when it starts.
vi.mock("@/components/SyncBoot", () => ({ default: () => <i data-sync-boot="" /> }));

const PAGES = [
  ["privacy", () => import("@/app/privacy/page"), "Privacy notice"],
  ["terms", () => import("@/app/terms/page"), "Terms of use"],
] as const;

afterEach(() => vi.unstubAllEnvs());

describe.each(["ykipolku", "omalang"])("Legal pages in the first %s document", (product) => {
  for (const accounts of [true, false]) {
    for (const [screen, loadPage, title] of PAGES) {
      it(`/${screen} with accounts ${accounts ? "set up" : "not set up"}`, async () => {
        vi.resetModules();
        vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", product);
        vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
        vi.stubEnv("POLKU_PREVIEW", "0");
        vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", accounts ? "https://fixture.invalid" : "");
        vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", accounts ? "invented-fixture" : "");
        location.path = `/${screen}`;
        const { default: RootLayout } = await import("@/app/layout");
        const { default: Page } = await loadPage();
        const { accountsConfigured } = await import("@/lib/account");
        const { guestAccessEnabled } = await import("@/lib/guestAccess");
        expect(accountsConfigured()).toBe(accounts);
        expect(guestAccessEnabled()).toBe(accounts);

        const html = renderToStaticMarkup(
          <RootLayout>
            <Page />
          </RootLayout>,
        );
        const mains = html.match(/<main\b[^>]*>/g) ?? [];
        expect(mains.filter((tag) => tag.includes(`data-lk-screen="${screen}"`))).toHaveLength(1);
        expect(mains.filter((tag) => tag.includes('aria-busy="true"'))).toEqual([]);
        expect(html).toMatch(new RegExp(`<h1\\b[^>]*>${title}</h1>`));
        expect(html).toContain("data-legal-operator=");
        // Sync waits until the account namespace is ready.
        if (accounts) expect(html).not.toContain("data-sync-boot");
      });
    }
  }
});
