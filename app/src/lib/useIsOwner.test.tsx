import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/account", () => ({
  accountsConfigured: () => false,
  onAuthStateChange: () => ({ unsubscribe() {} }),
}));
vi.mock("@/components/ReportError", () => ({
  resolveReportIsAdmin: async () => true,
}));

let root: Root;
let seen: boolean | undefined;

beforeEach(() => {
  const document = Object.assign(new EventTarget(), { nodeType: 9, activeElement: null });
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    tagName: "DIV",
    ownerDocument: document,
  });
  const values = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, localStorage }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container as unknown as HTMLElement);
  seen = undefined;
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function renderOwner() {
  const { useIsOwner } = await import("./useIsOwner");
  function Probe() {
    seen = useIsOwner();
    return null;
  }
  await act(async () => root.render(<Probe />));
}

describe("useIsOwner", () => {
  it("is false in the sample even without accounts", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_OMALANG_SAMPLE", "1");
    await renderOwner();
    expect(seen).toBe(false);
  });

  it("is true without accounts in the real app", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
    vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi,sv");
    await renderOwner();
    expect(seen).toBe(true);
  });
});
