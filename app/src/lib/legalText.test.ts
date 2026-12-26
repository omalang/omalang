import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("legal texts", () => {
  it("sample texts say only what is true", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_OMALANG_SAMPLE", "1");
    const { privacyNotice, termsOfUse } = await import("./legalText");
    const text = JSON.stringify([
      privacyNotice("Omalang", { accountsAvailable: false }),
      termsOfUse("Omalang", { signUpOpen: false }),
    ]);
    expect(text).toContain("This is a sample version.");
    expect(text).toContain("The app loads its pages and the sample lesson from wherever this copy is hosted.");
    for (const word of ["in alpha", "testers", "Cloudflare", "Vercel", "Supabase"]) {
      expect(text).not.toContain(word);
    }
  });

  it("real app texts stay word for word", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
    const { privacyNotice, termsOfUse } = await import("./legalText");
    const privacy = JSON.stringify(privacyNotice("Omalang", { accountsAvailable: false }));
    expect(privacy).toContain("Omalang is in alpha: a test version.");
    expect(privacy).toContain("Cloudflare, or Vercel for the earlier alpha site");
    expect(privacy).toContain("testers' group chat");
    const terms = JSON.stringify(termsOfUse("Omalang", { signUpOpen: false }));
    expect(terms).toContain("These terms cover your use of Omalang while it is in alpha.");
  });
});
