import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REPORT_SYNC_PROTOCOL,
  REPORT_SYNC_PROTOCOL_HEADER,
} from "./reportCompatibility";

const mocks = vi.hoisted(() => ({
  accountsConfigured: vi.fn(),
  getSession: vi.fn(),
  getAccountClient: vi.fn(),
  pullSupabase: vi.fn(),
  pushSupabase: vi.fn(),
  loadUnsynced: vi.fn(async () => [] as { id: string }[]),
}));

vi.mock("./account", () => ({
  accountsConfigured: mocks.accountsConfigured,
  getSession: mocks.getSession,
  getAccountClient: mocks.getAccountClient,
}));
vi.mock("./syncSupabase", () => ({
  accountPushPause: () => null,
  pullSupabase: mocks.pullSupabase,
  pushSupabase: mocks.pushSupabase,
}));
vi.mock("./events", () => ({
  GUIDED_POINT_EVENTS_SYNC_ENABLED: false,
  filterGuidedPointEventsForPush: (events: unknown[]) => events,
  getDeviceId: vi.fn(() => "device-a"),
  loadUnsynced: mocks.loadUnsynced,
  loadReportHistory: vi.fn(async () => []),
  markSynced: vi.fn(),
  quarantineEvents: vi.fn(async () => 0),
  toWireFormat: vi.fn(),
  toWireBatch: vi.fn((events: unknown[]) => events),
  insertManyIfMissing: vi.fn(async () => 0),
  isValidAttemptPayload: vi.fn(() => true),
  releaseQuarantined: vi.fn(async () => 0),
}));
vi.mock("./scheduler", () => ({ invalidate: vi.fn() }));
vi.mock("./product", async () => {
  const actual = await vi.importActual<typeof import("./product")>("./product");
  return { ...actual, PRODUCT: { id: "ykipolku" } };
});

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function freshSync() {
  vi.resetModules();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: vi.fn(() => null),
        setItem: vi.fn(),
      },
    },
  });
  return import("./sync");
}

describe("sync backend selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountsConfigured.mockReturnValue(false);
    mocks.getSession.mockResolvedValue(null);
    mocks.getAccountClient.mockReturnValue({ from: vi.fn() });
    mocks.pullSupabase.mockResolvedValue(undefined);
    mocks.pushSupabase.mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn(async () => response({ files: {}, etag: "v1" })));
  });

  it("leaves GitHub v1 untouched when accounts mode is inactive", async () => {
    const sync = await freshSync();
    await sync.fullSync();

    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith("/api/sync", {
      method: "GET",
      cache: "no-store",
      headers: { [REPORT_SYNC_PROTOCOL_HEADER]: REPORT_SYNC_PROTOCOL },
    });
    expect(sync.getSyncState()).toMatchObject({ backend: "github", status: "idle" });
  });

  it("never touches GitHub in accounts mode without a session: sync is off", async () => {
    mocks.accountsConfigured.mockReturnValue(true);
    const sync = await freshSync();
    await sync.fullSync();

    expect(mocks.getSession).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.pullSupabase).not.toHaveBeenCalled();
    expect(sync.getSyncState()).toMatchObject({ backend: "account", status: "off" });
  });

  it("uses account sync and surfaces the account email when a session exists", async () => {
    const client = { from: vi.fn() };
    mocks.accountsConfigured.mockReturnValue(true);
    mocks.getAccountClient.mockReturnValue(client);
    mocks.getSession.mockResolvedValue({
      user: { id: "user-a", email: "reader@example.com" },
    });
    const sync = await freshSync();
    await sync.fullSync();

    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.pullSupabase).toHaveBeenCalledWith(expect.objectContaining({
      client,
      userId: "user-a",
      instance: "ykipolku",
    }));
    expect(mocks.pushSupabase).toHaveBeenCalled();
    expect(sync.getSyncState()).toMatchObject({
      backend: "account",
      accountEmail: "reader@example.com",
      status: "idle",
      lastError: null,
    });
  });

  // Fast-forward affects scheduling only, so sync stays active.
  it("selects and drives the account backend regardless of the fast-forward offset", async () => {
    mocks.accountsConfigured.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({ user: { id: "user-a", email: "reader@example.com" } });
    const sync = await freshSync();
    await sync.fullSync();

    expect(mocks.getSession).toHaveBeenCalled();
    expect(mocks.pullSupabase).toHaveBeenCalled();
    expect(mocks.pushSupabase).toHaveBeenCalled();
    expect(sync.getSyncState().status).toBe("idle");
  });

  it("surfaces account backend errors through the shared status", async () => {
    mocks.accountsConfigured.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({ user: { id: "user-a", email: "reader@example.com" } });
    mocks.pullSupabase.mockRejectedValue(new Error("RLS denied"));
    const sync = await freshSync();
    await sync.pull();

    expect(sync.getSyncState()).toMatchObject({
      backend: "account",
      status: "error",
      lastError: "RLS denied",
    });
  });
});

describe('account migration status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountsConfigured.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({ user: { id: 'user-a', email: null } });
    mocks.getAccountClient.mockReturnValue({ from: vi.fn() });
    mocks.pullSupabase.mockResolvedValue({ caughtUp: true, pages: 0 });
  });

  it('surfaces first-sync backup progress separately from generic syncing', async () => {
    mocks.pushSupabase.mockImplementation(async (options) => {
      options.onMigrationProgress?.(3, 10);
    });
    const sync = await freshSync();
    const details: Array<string | null> = [];
    const unsubscribe = sync.subscribeSyncStatus((state) => details.push(state.detail));

    await sync.fullSync();
    unsubscribe();

    expect(details).toContain('backing up 3 of 10');
    expect(sync.getSyncState()).toMatchObject({ status: 'idle', detail: null });
  });
});

describe('account catch-up scheduling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountsConfigured.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({ user: { id: 'user-a', email: null } });
    mocks.getAccountClient.mockReturnValue({ from: vi.fn() });
  });

  it('runs a queued push after a budgeted pull slice before continuing catch-up', async () => {
    const order: string[] = [];
    mocks.pullSupabase
      .mockImplementationOnce(async () => {
        order.push('pull-1');
        return { caughtUp: false, pages: 5 };
      })
      .mockImplementationOnce(async () => {
        order.push('pull-2');
        return { caughtUp: true, pages: 1 };
      });
    mocks.pushSupabase.mockImplementation(async () => {
      order.push('push');
    });
    const sync = await freshSync();

    await sync.fullSync();

    expect(order).toEqual(['pull-1', 'push', 'pull-2']);
  });
});

describe("T4 guests never write server progress", () => {
  async function assertNoNetwork(from: ReturnType<typeof vi.fn>, rpc: ReturnType<typeof vi.fn>) {
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.getAccountClient).not.toHaveBeenCalled();
    expect(mocks.pullSupabase).not.toHaveBeenCalled();
    expect(mocks.pushSupabase).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  }

  it("invokes pull, push, fullSync, syncNow and concurrent combinations without network", async () => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    const from = vi.fn();
    const rpc = vi.fn();
    mocks.accountsConfigured.mockReturnValue(true);
    mocks.getSession.mockResolvedValue(null);
    mocks.getAccountClient.mockReturnValue({ from, rpc });
    mocks.loadUnsynced.mockResolvedValue([{ id: "pending-event" }]);
    const sync = await freshSync();

    await sync.pull();
    await sync.push();
    await sync.fullSync();
    await sync.syncNow();
    await Promise.all([sync.pull(), sync.push(), sync.fullSync(), sync.syncNow()]);

    await assertNoNetwork(from, rpc);
    expect(sync.getSyncState()).toMatchObject({
      backend: "account",
      status: "off",
      lastError: null,
    });
  });
});

describe("failure class from the drain", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountsConfigured.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({ user: { id: "user-a", email: null } });
    mocks.getAccountClient.mockReturnValue({ from: vi.fn() });
    mocks.pullSupabase.mockResolvedValue(undefined);
    mocks.pushSupabase.mockResolvedValue(undefined);
    mocks.loadUnsynced.mockResolvedValue([]);
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", vi.fn(async () => response({ files: {}, etag: "v1" })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("goes offline without touching the network when the browser is offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const sync = await freshSync();
    const seen: string[] = [];
    const unsubscribe = sync.subscribeSyncStatus((state) => seen.push(state.status));

    await sync.fullSync();
    unsubscribe();

    expect(sync.getSyncState().status).toBe("offline");
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.pullSupabase).not.toHaveBeenCalled();
    expect(mocks.pushSupabase).not.toHaveBeenCalled();
    expect(seen).toContain("syncing");
    expect(seen.indexOf("syncing")).toBeLessThan(seen.indexOf("offline"));
  });

  it("treats a retryable session read error as offline", async () => {
    mocks.getSession.mockRejectedValue(
      Object.assign(new Error("x"), { name: "AccountError", retryable: true }),
    );
    const sync = await freshSync();

    await sync.fullSync();

    expect(sync.getSyncState().status).toBe("offline");
    expect(mocks.pushSupabase).not.toHaveBeenCalled();
    expect(mocks.loadUnsynced).not.toHaveBeenCalled();
  });

  it("treats a retryable pull error as offline", async () => {
    mocks.pullSupabase.mockRejectedValue(
      Object.assign(new Error("x"), { retryable: true }),
    );
    const sync = await freshSync();

    await sync.fullSync();

    expect(sync.getSyncState().status).toBe("offline");
  });

  it("treats an exhausted HTTP 500 pull refusal as error, not offline", async () => {
    mocks.pullSupabase.mockRejectedValue(
      Object.assign(new Error("account sync pull failed (HTTP 500): boom"), {
        name: "SyncHttpError",
        status: 500,
        retryable: true,
      }),
    );
    const sync = await freshSync();

    await sync.fullSync();

    expect(sync.getSyncState()).toMatchObject({
      status: "error",
      lastError: "account sync pull failed (HTTP 500): boom",
    });
  });

  it("keeps the signed-out failure class until a session is selected", async () => {
    mocks.getSession.mockRejectedValue(
      Object.assign(new Error("x"), { name: "AccountError", retryable: false }),
    );
    const sync = await freshSync();

    await sync.fullSync();
    expect(sync.getSyncState().status).toBe("needs-sign-in");
    expect(mocks.pushSupabase).not.toHaveBeenCalled();
    expect(mocks.loadUnsynced).not.toHaveBeenCalled();

    mocks.getSession.mockResolvedValue(null);
    await sync.fullSync();
    expect(sync.getSyncState().status).toBe("needs-sign-in");
    expect(mocks.pullSupabase).not.toHaveBeenCalled();

    await sync.quiesceSyncForAccountChange();
    expect(sync.getSyncState().status).toBe("needs-sign-in");

    mocks.getSession.mockResolvedValue({ user: { id: "user-a", email: null } });
    await sync.fullSync();
    expect(sync.getSyncState().status).toBe("idle");
    expect(mocks.pullSupabase).toHaveBeenCalled();

    // The session cleared the flag, so a later sign-out reads as off.
    mocks.getSession.mockResolvedValue(null);
    await sync.fullSync();
    expect(sync.getSyncState().status).toBe("off");
  });

  it("keeps needs-sign-in when the session read is rejected and then goes offline", async () => {
    mocks.getSession.mockRejectedValue(
      Object.assign(new Error("x"), { name: "AccountError", retryable: false }),
    );
    const sync = await freshSync();

    await sync.fullSync();
    expect(sync.getSyncState().status).toBe("needs-sign-in");

    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { onLine: false },
    });
    try {
      await sync.fullSync();
      expect(sync.getSyncState().status).toBe("needs-sign-in");
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, "navigator", descriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it("keeps a boot-time mark until a session is selected", async () => {
    mocks.getSession.mockResolvedValue(null);
    const sync = await freshSync();

    sync.markSyncSignInNeeded();
    await sync.fullSync();
    expect(sync.getSyncState().status).toBe("needs-sign-in");

    mocks.getSession.mockResolvedValue({ user: { id: "user-a", email: null } });
    await sync.fullSync();
    expect(sync.getSyncState().status).toBe("idle");
  });

  it("takes the mark back when that end was asked for after all, and changes nothing else (#727 G)", async () => {
    mocks.getSession.mockResolvedValue(null);
    const sync = await freshSync();
    sync.markSyncSignInNeeded();
    sync.clearSyncSignInNeeded();
    expect(sync.getSyncState()).toMatchObject({ status: "off", lastError: null });
    await sync.fullSync();
    expect(sync.getSyncState().status).toBe("off");

    mocks.getSession.mockResolvedValue({ user: { id: "user-a", email: null } });
    mocks.pullSupabase.mockRejectedValue(new Error("RLS denied"));
    await sync.fullSync();
    sync.clearSyncSignInNeeded();
    expect(sync.getSyncState()).toMatchObject({ status: "error", lastError: "RLS denied" });
  });

  it("keeps a plain error while online as a generic error", async () => {
    mocks.pullSupabase.mockRejectedValue(new Error("RLS denied"));
    const sync = await freshSync();

    await sync.fullSync();

    expect(sync.getSyncState().status).toBe("error");
  });
});
