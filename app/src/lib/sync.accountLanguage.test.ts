import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewEvent } from "./events";

const mocks = vi.hoisted(() => ({
  pullSupabase: vi.fn<() => Promise<{ caughtUp: boolean }>>(),
  pushSupabase: vi.fn(async () => undefined),
  history: { reviews: [] as ReviewEvent[], attempts: [], markKnown: [], grammarAttempts: [] },
}));

vi.mock("./account", () => ({
  accountsConfigured: () => true,
  getSession: async () => ({ user: { id: "account-a", email: null } }),
  getAccountClient: () => ({}),
}));

vi.mock("./syncSupabase", () => ({
  accountPushPause: () => null,
  pullSupabase: mocks.pullSupabase,
  pushSupabase: mocks.pushSupabase,
}));

vi.mock("./events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./events")>();
  return { ...actual, loadEventLog: vi.fn(async () => mocks.history) };
});

vi.mock("./appearance/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./appearance/runtime")>();
  return { ...actual, recordCourseLanguage: vi.fn() };
});

function ykiEnv() {
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "ykipolku");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://placeholder.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "placeholder");
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

async function freshSync(storage: Pick<Storage, "getItem" | "setItem"> = memoryStorage()) {
  vi.resetModules();
  ykiEnv();
  vi.stubGlobal("window", { localStorage: storage });
  const namespace = await import("./localNamespace");
  namespace.setActiveAccountId("account-a");
  const sync = await import("./sync");
  const content = await import("./content");
  const safeStorage = await import("./safeStorage");
  const { loadEventLog } = await import("./events");
  const { recordCourseLanguage } = await import("./appearance/runtime");
  expect(content.PRODUCT_LANGUAGES.length).toBeGreaterThanOrEqual(2);
  const [A, B] = content.PRODUCT_LANGUAGES;
  const accountKey = namespace.accountOwnedStorageKey(content.LANGUAGE_STORAGE_KEY, "account-a");
  return { A, B, accountKey, content, loadEventLog, recordCourseLanguage, safeStorage, sync };
}

const earlier = "2026-11-25T08:00:00.000Z";
const later = "2026-11-25T09:00:00.000Z";

function addReview(id: string, ts: string, lang: string) {
  mocks.history.reviews.push({
    id, ts, lang, type: "review", device: "device-a", concept: "course-word", mode: "typed", rating: 3,
  });
}

describe("Account sync restores the course language", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pullSupabase.mockReset();
    mocks.history.reviews.length = 0;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("a caught-up account pull reads the history once and sets the language", async () => {
    const { B, content, loadEventLog, sync } = await freshSync();
    mocks.pullSupabase.mockImplementationOnce(async () => {
      addReview("01", earlier, B);
      return { caughtUp: true };
    });

    await sync.pull();

    expect(loadEventLog).toHaveBeenCalledTimes(1);
    expect(content.storedLanguageFor("account-a")).toBe(B);
  });

  it("a push alone reads no history", async () => {
    const { content, loadEventLog, sync } = await freshSync();

    await sync.push();

    expect(mocks.pushSupabase).toHaveBeenCalledTimes(1);
    expect(loadEventLog).not.toHaveBeenCalled();
    expect(content.storedLanguageFor("account-a")).toBeNull();
  });

  it("a failed pull reads no history", async () => {
    const { content, loadEventLog, sync } = await freshSync();
    mocks.pullSupabase.mockRejectedValueOnce(new Error("Pull failed"));

    await sync.pull();

    expect(mocks.pullSupabase).toHaveBeenCalledTimes(1);
    expect(loadEventLog).not.toHaveBeenCalled();
    expect(content.storedLanguageFor("account-a")).toBeNull();
  });

  it("a partial pull waits for the caught-up pull, and the later pull's language wins", async () => {
    const { A, B, content, loadEventLog, sync } = await freshSync();
    const laterPull = Promise.withResolvers<{ caughtUp: boolean }>();
    mocks.pullSupabase.mockImplementationOnce(async () => {
      addReview("01", earlier, A);
      return { caughtUp: false };
    }).mockReturnValueOnce(laterPull.promise);

    const pulling = sync.pull();
    try {
      await vi.waitFor(() => expect(mocks.pullSupabase).toHaveBeenCalledTimes(2));
      expect(loadEventLog).not.toHaveBeenCalled();
      expect(content.storedLanguageFor("account-a")).toBeNull();
    } finally {
      addReview("02", later, B);
      laterPull.resolve({ caughtUp: true });
      await pulling;
    }

    expect(loadEventLog).toHaveBeenCalledTimes(1);
    expect(content.storedLanguageFor("account-a")).toBe(B);
  });

  it("with refused storage the history language holds for this page only, and sync stays healthy", async () => {
    const refusedStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => { throw new Error("Storage refused"); }),
    };
    const { B, accountKey, content, recordCourseLanguage, safeStorage, sync } =
      await freshSync(refusedStorage);
    mocks.pullSupabase.mockImplementationOnce(async () => {
      addReview("01", earlier, B);
      return { caughtUp: true };
    });

    await sync.pull();

    expect(content.getStoredLanguage()).toBe(B);
    expect(recordCourseLanguage).toHaveBeenCalledExactlyOnceWith(B);
    expect(refusedStorage.setItem).toHaveBeenCalledExactlyOnceWith(accountKey, B);
    expect(refusedStorage.setItem.mock.results[0]).toMatchObject({ type: "throw" });
    expect(safeStorage.storageFallbackActive()).toBe(true);
    expect(sync.getSyncState()).toMatchObject({ status: "idle", lastError: null });

    safeStorage.resetSafeStorageForTests();
    expect(content.storedLanguageFor("account-a")).toBeNull();
  });
});

describe("account sync marks the history arrived only when the pull has caught up", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pullSupabase.mockReset();
    mocks.history.reviews.length = 0;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("is false before the pull and after a page, true after the last page, and runs a recount once", async () => {
    const { sync } = await freshSync();
    const { historyArrived, recountOnArrival } = await import("./historyArrival");
    expect(historyArrived()).toBe(false);
    const recount = vi.fn();
    recountOnArrival("fi", recount);
    expect(recount).not.toHaveBeenCalled();
    const later = Promise.withResolvers<{ caughtUp: boolean }>();
    mocks.pullSupabase.mockImplementationOnce(async () => ({ caughtUp: false })).mockReturnValueOnce(later.promise);
    const pulling = sync.pull();
    try {
      await vi.waitFor(() => expect(mocks.pullSupabase).toHaveBeenCalledTimes(2));
      expect(historyArrived()).toBe(false);
      expect(recount).not.toHaveBeenCalled();
    } finally {
      later.resolve({ caughtUp: true });
      await pulling;
    }
    expect(historyArrived()).toBe(true);
    expect(recount).toHaveBeenCalledTimes(1);
  });

  it("stays false after a failed pull", async () => {
    const { sync } = await freshSync();
    const { historyArrived, recountOnArrival } = await import("./historyArrival");
    const recount = vi.fn();
    recountOnArrival("fi", recount);
    mocks.pullSupabase.mockRejectedValueOnce(new Error("Pull failed"));
    await sync.pull();
    expect(historyArrived()).toBe(false);
    expect(recount).not.toHaveBeenCalled();
  });

  it("stays false offline", async () => {
    const { sync } = await freshSync();
    const { historyArrived } = await import("./historyArrival");
    vi.stubGlobal("navigator", { onLine: false });
    await sync.pull();
    expect(mocks.pullSupabase).not.toHaveBeenCalled();
    expect(historyArrived()).toBe(false);
  });

  it("stays false when the active account changes while the pull runs", async () => {
    const { sync } = await freshSync();
    const namespace = await import("./localNamespace");
    const { historyArrived, recountOnArrival } = await import("./historyArrival");
    const recount = vi.fn();
    recountOnArrival("fi", recount);
    mocks.pullSupabase.mockImplementationOnce(async () => {
      namespace.setActiveAccountId("account-b");
      return { caughtUp: true };
    });
    await sync.pull();
    expect(historyArrived()).toBe(false);
    expect(recount).not.toHaveBeenCalled();
  });
});
