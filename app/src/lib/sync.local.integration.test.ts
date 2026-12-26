import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { createServer } from "node:http";
import { createClient } from "@supabase/supabase-js";
import { afterEach, expect, it, vi } from "vitest";

// The two simulated devices switch stores in one process. Drive the actual
// RPC transport explicitly so a background cue cannot open a switching store.
vi.mock("./sync", () => ({ push: vi.fn(async () => undefined) }));

const localAcceptance = process.env.OMALANG_LOCAL_SYNC_ACCEPTANCE === "1";

function loopbackFetch(origin: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin || url.username || url.password) {
      throw new Error("Local sync request left the validated loopback origin");
    }
    return fetch(input, { ...init, redirect: "error" });
  };
}

it("refuses a redirect to another origin without contacting it", async () => {
  let redirected = 0;
  let requests = 0;
  const target = createServer((_req, res) => { redirected++; res.end(); });
  const origin = createServer((_req, res) => {
    requests++;
    const address = target.address();
    if (!address || typeof address === "string") throw new Error("Missing test target");
    res.writeHead(302, { Location: `http://127.0.0.1:${address.port}/redirected` }).end();
  });
  const listen = (server: typeof origin) => new Promise<string>((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Missing listener"));
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
  try {
    const targetUrl = await listen(target);
    const originUrl = await listen(origin);
    const guarded = loopbackFetch(originUrl);
    await expect(guarded(targetUrl)).rejects.toThrow("left the validated loopback origin");
    const client = createClient(originUrl, "local-redirect-fixture", {
      global: { fetch: guarded },
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });
    const result = await client.rpc("fixture");
    expect(result.error).toBeTruthy();
    expect(requests).toBeGreaterThan(0);
    expect(redirected).toBe(0);
  } finally {
    await Promise.all([origin, target].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  }
});

function deviceStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.runIf(localAcceptance)("converges 20 and 10 offline reviews through a real local Supabase account", async () => {
  const { OMALANG_LOCAL_SYNC_URL, OMALANG_LOCAL_SYNC_ANON_KEY, OMALANG_LOCAL_SYNC_EMAIL,
    OMALANG_LOCAL_SYNC_PASSWORD } = process.env;
  if (!OMALANG_LOCAL_SYNC_URL || !OMALANG_LOCAL_SYNC_ANON_KEY ||
      !OMALANG_LOCAL_SYNC_EMAIL || !OMALANG_LOCAL_SYNC_PASSWORD) {
    throw new Error("Missing local sync acceptance inputs");
  }
  const url = new URL(OMALANG_LOCAL_SYNC_URL);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Sync acceptance requires a loopback-only Supabase API");
  }
  vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "omalang");
  vi.stubEnv("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES", "fi");

  const accounts = ["a", "b"].map(() => createClient(url.origin, OMALANG_LOCAL_SYNC_ANON_KEY, {
    global: { fetch: loopbackFetch(url.origin) },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  }));
  const sessions = await Promise.all(accounts.map(async (client) => {
    const { data, error } = await client.auth.signInWithPassword({
      email: OMALANG_LOCAL_SYNC_EMAIL,
      password: OMALANG_LOCAL_SYNC_PASSWORD,
    });
    if (error || !data.session) throw new Error("Local device sign-in failed");
    return data.session;
  }));
  expect(sessions[0].user.id).toBe(sessions[1].user.id);
  const userId = sessions[0].user.id;

  const events = await import("./events");
  const namespace = await import("./localNamespace");
  const scheduler = await import("./scheduler");
  const sync = await import("./syncSupabase");
  const content = await import("./content");
  const settings = await import("./settings");
  const { finishSettingWrites, replaySyncedSettings } = await import("./syncSettings");
  const { ulid } = await import("./ulid");
  const devices = accounts.map((client) => ({ client, db: new IDBFactory(), storage: deviceStorage() }));

  async function select(index: number) {
    await events.closeEventStore();
    const device = devices[index];
    vi.stubGlobal("indexedDB", device.db);
    vi.stubGlobal("window", { localStorage: device.storage });
    vi.stubGlobal("localStorage", device.storage);
    namespace.setActiveAccountId(userId);
    scheduler.invalidate();
    events.lockEventLanguage("fi");
    return { client: device.client, userId, instance: "omalang" as const, storage: device.storage };
  }

  async function study(prefix: string, count: number) {
    for (let index = 0; index < count; index += 1) {
      await events.appendReview({ concept: `${prefix}-${index}`, mode: "typed", rating: 3 });
    }
  }

  try {
    await select(0);
    await study("a", 20);
    const rejected = {
      id: ulid(), device: events.getDeviceId(), ts: new Date().toISOString(),
      type: "lesson_reached", lang: "fi", payload: { lesson_id: "" },
    } as const;
    await events.appendLocalEvent(rejected);
    const unshipped = {
      ...rejected, id: ulid(), lang: "zu", payload: { lesson_id: "zu-intro" },
    } as const;
    await events.appendLocalEvent(unshipped);
    expect(content.PRODUCT_LANGUAGES).not.toContain("zu");
    await content.setStoredLearnCount(15);
    await settings.setStoredForgivingCase(false);
    await finishSettingWrites();
    expect(await events.loadUnsynced()).toHaveLength(24);

    await select(1);
    await study("b", 10);
    await events.appendLocalEvent({
      id: ulid(), device: events.getDeviceId(), ts: new Date(Date.now() - 10_000).toISOString(),
      type: "setting_changed", payload: { key: "learn_at_once", value: 10 },
    });
    expect(await events.loadUnsynced()).toHaveLength(11);

    await sync.pushSupabase(await select(0));
    expect((await events.loadQuarantined()).map((event) => event.id)).toEqual([rejected.id]);
    await sync.pushSupabase(await select(1));

    const concepts = [
      ...Array.from({ length: 20 }, (_, index) => `a-${index}`),
      ...Array.from({ length: 10 }, (_, index) => `b-${index}`),
    ];
    const due = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const dueLists = [];
    for (const index of [0, 1]) {
      await sync.pullSupabase(await select(index));
      await replaySyncedSettings();
      expect(content.getStoredLearnCount()).toBe(15);
      expect(settings.getStoredForgivingCase()).toBe(false);
      expect((await events.loadAllRaw()).some((event) => event.id === unshipped.id)).toBe(true);
      dueLists.push(await scheduler.dueNids(concepts, due));
      expect(await events.loadUnsynced()).toEqual([]);
      expect((await events.loadQuarantined()).length).toBe(index === 0 ? 1 : 0);
    }
    expect(dueLists).toEqual([concepts, concepts]);
  } finally {
    events.unlockEventLanguage();
    await events.closeEventStore();
    namespace.setActiveAccountId(namespace.ANONYMOUS_ACCOUNT_ID);
  }
}, 30_000);
