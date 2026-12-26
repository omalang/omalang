import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REPORT_SYNC_PROTOCOL, REPORT_SYNC_PULL_RPC } from "./reportCompatibility";

vi.mock("./events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./events")>();
  return { ...actual, commitSyncPage: vi.fn(actual.commitSyncPage) };
});

type SyncModule = typeof import("./syncSupabase");
type PushOptions = Parameters<SyncModule["pushSupabase"]>[0];
type PullOptions = Parameters<SyncModule["pullSupabase"]>[0];

type WireCandidate = { id: string; device?: string; [key: string]: unknown };

type ServerRow = {
  id: number;
  user_id: string;
  instance: string;
  device_id: string;
  event_ulid: string;
  payload: WireCandidate;
};

type StorageLike = {
  readonly length: number;
  clear(): void;
  getItem(key: string): string | null;
  key(index: number): string | null;
  removeItem(key: string): void;
  setItem(key: string, value: string): void;
};

const INSTANCE = "ykipolku";

const databases = new Set<string>();
const storageValues = new Map<string, string>();
const storage: StorageLike = {
  clear: () => {
    storageValues.clear();
  },
  getItem: (key: string) => storageValues.get(key) ?? null,
  key: (index: number) => [...storageValues.keys()][index] ?? null,
  get length() {
    return storageValues.size;
  },
  removeItem: (key: string) => {
    storageValues.delete(key);
  },
  setItem: (key: string, value: string) => {
    storageValues.set(key, value);
  },
};

function freshStorage(): StorageLike {
  const values = new Map<string, string>();
  return {
    clear: () => {
      values.clear();
    },
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

async function loadModules() {
  const namespace = await import("./localNamespace");
  const events = await import("./events");
  const lifecycle = await import("./accountLocalState");
  const syncSupabase = await import("./syncSupabase");
  databases.add(namespace.eventDatabaseName("anonymous"));
  databases.add(namespace.eventDatabaseName("account-a"));
  databases.add(namespace.eventDatabaseName("account-b"));
  return { namespace, events, lifecycle, syncSupabase };
}

async function deleteDatabase(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error(`database ${name} is still open`));
  });
}

function scriptedServer() {
  const rows: ServerRow[] = [];
  const seen = new Set<string>();
  let onCall: (call: number, apply: () => void) => { error: unknown } | null = () => null;
  let calls = 0;

  const apply = (args: { p_instance: string; p_device_id: string; p_events: WireCandidate[] }) => {
    for (const candidate of args.p_events) {
      const key = `${args.p_instance}|${args.p_device_id}|${candidate.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        id: rows.length + 1,
        user_id: "account-a",
        instance: args.p_instance,
        device_id: args.p_device_id,
        event_ulid: candidate.id,
        payload: candidate,
      });
    }
  };

  const rpc = vi.fn(
    async (
      _name: string,
      args:
        | { p_instance: string; p_device_id: string; p_events: WireCandidate[] }
        | { p_instance: string; p_after_id: string; p_limit: number; p_report_protocol: string },
    ) => {
      if (_name === REPORT_SYNC_PULL_RPC) {
        if (!("p_after_id" in args)) throw new Error("Pull fixture requires a cursor");
        expect(args.p_report_protocol).toBe(REPORT_SYNC_PROTOCOL);
        return {
          data: rows
            .filter((row) => row.instance === args.p_instance && row.id > Number(args.p_after_id))
            .slice(0, args.p_limit),
          error: null,
        };
      }
      if (!("p_events" in args)) throw new Error("Ingest fixture requires events");
      calls += 1;
      const scripted = onCall(calls, () => apply(args));
      if (scripted) return { data: null, error: scripted.error };
      apply(args);
      return { data: 0, error: null };
    },
  );

  const from = vi.fn(() => ({
    select: () => ({
      eq: () => ({
        eq: () => ({
          gt: (_column: string, after: number) => ({
            order: () => ({
              limit: async (count: number) => ({
                data: rows.filter((row) => row.id > Number(after)).slice(0, count),
                error: null,
              }),
            }),
          }),
        }),
      }),
    }),
  }));

  return {
    rows,
    rpc,
    from,
    setOnCall(fn: typeof onCall) {
      onCall = fn;
    },
    callCount: () => calls,
  };
}

function pushOptions(server: ReturnType<typeof scriptedServer>, store: StorageLike): PushOptions {
  return {
    client: { rpc: server.rpc, from: server.from },
    userId: "account-a",
    instance: INSTANCE,
    storage: store,
    deadlineMs: 2_000,
  } as unknown as PushOptions;
}

function pullOptions(server: ReturnType<typeof scriptedServer>, store: StorageLike): PullOptions {
  return {
    client: { rpc: server.rpc, from: server.from },
    userId: "account-a",
    instance: INSTANCE,
    storage: store,
    deadlineMs: 2_000,
  } as unknown as PullOptions;
}

type TestModules = Awaited<ReturnType<typeof loadModules>>;

async function appendMany(
  events: TestModules["events"],
  prefix: string,
  count: number,
): Promise<{ id: string }[]> {
  const created: { id: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    created.push(
      await events.appendReview({ concept: `${prefix}-${i}`, mode: "typed", rating: 3 }),
    );
  }
  return created;
}

async function startAccount(): Promise<TestModules> {
  const modules = await loadModules();
  await modules.lifecycle.transitionAccountLocalState("account-a", {
    offerAnonymousClaim: false,
  });
  return modules;
}

async function runKilledDrain() {
  const { events, lifecycle, syncSupabase } = await startAccount();
  const seeds = await appendMany(events, "seed", 2);
  const server = scriptedServer();
  await syncSupabase.pushSupabase(pushOptions(server, storage));
  const callsAfterSeed = server.callCount();
  const created = await appendMany(events, "drain", 600);
  const idsBeforeKill = (await events.loadAllRaw()).map((event) => event.id);
  server.setOnCall((call) =>
    call > callsAfterSeed + 1 ? { error: { message: "network down" } } : null,
  );
  server.rpc.mockClear();
  await expect(syncSupabase.pushSupabase(pushOptions(server, storage))).rejects.toThrow();
  const unsyncedAfterKill = await events.loadUnsynced();
  return {
    modules: { events, lifecycle, syncSupabase },
    server,
    seeds,
    created,
    idsBeforeKill,
    unsyncedAfterKill,
  };
}

describe("sync replay idempotency", () => {
  beforeEach(() => {
    vi.resetModules();
    storage.clear();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { localStorage: storage },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: storage,
    });
  });

  afterEach(async () => {
    const events = await import("./events");
    if ("closeEventStore" in events) {
      await (events.closeEventStore as () => Promise<void>)();
    }
    await Promise.all([...databases].map(deleteDatabase));
    databases.clear();
    vi.restoreAllMocks();
  });

  it("a replayed batch whose response was lost creates no duplicates", async () => {
    const { events, syncSupabase } = await startAccount();
    await appendMany(events, "lost", 3);
    const server = scriptedServer();
    server.setOnCall((call, applied) => {
      if (call === 1) {
        applied();
        return { error: { message: "connection lost" } };
      }
      return null;
    });

    server.rpc.mockClear();
    await syncSupabase.pushSupabase(pushOptions(server, storage));

    expect(server.rpc).toHaveBeenCalledTimes(2);
    expect(server.rpc.mock.calls[1]).toEqual(server.rpc.mock.calls[0]);
    expect(server.rows.length).toBe(3);
    expect(await events.loadUnsynced()).toEqual([]);
  });

  it("an explicit replay of the same batch stays deduplicated on the server", async () => {
    const { events, syncSupabase } = await startAccount();
    await appendMany(events, "explicit", 3);
    const server = scriptedServer();
    await syncSupabase.pushSupabase(pushOptions(server, storage));
    expect(server.rows.length).toBe(3);

    const payloadsByDevice = new Map<string, WireCandidate[]>();
    for (const row of server.rows) {
      const payloads = payloadsByDevice.get(row.device_id) ?? [];
      payloads.push(row.payload);
      payloadsByDevice.set(row.device_id, payloads);
    }
    for (const [device, payloads] of payloadsByDevice) {
      await server.rpc("ingest_events", {
        p_instance: INSTANCE,
        p_device_id: device,
        p_events: payloads,
      });
    }

    expect(server.rows.length).toBe(3);
  });

  it("a killed drain loses nothing and replays without duplicates", async () => {
    const { modules, server, seeds, created, unsyncedAfterKill } = await runKilledDrain();
    const { events, syncSupabase } = modules;

    const firstArgs = server.rpc.mock.calls[0][1];
    if (!("p_events" in firstArgs)) throw new Error("Expected first RPC to ingest events");
    const firstBatch = firstArgs.p_events;
    expect(firstBatch).toHaveLength(500);
    const firstBatchIds = firstBatch.map((candidate) => candidate.id);
    expect(new Set(server.rows.map((row) => row.event_ulid))).toEqual(
      new Set([...seeds.map((event) => event.id), ...firstBatchIds]),
    );
    expect(server.rows.length).toBe(seeds.length + 500);
    expect(unsyncedAfterKill.length).toBeGreaterThanOrEqual(100);

    const serverIds = new Set(server.rows.map((row) => row.event_ulid));
    const unsyncedIds = new Set(unsyncedAfterKill.map((event) => event.id));
    for (const event of [...seeds, ...created]) {
      expect(serverIds.has(event.id) || unsyncedIds.has(event.id)).toBe(true);
    }

    server.setOnCall(() => null);
    await syncSupabase.pushSupabase(pushOptions(server, storage));

    expect(await events.loadUnsynced()).toEqual([]);
    expect(server.rows.length).toBe(602);
    expect(new Set(server.rows.map((row) => row.event_ulid)).size).toBe(602);
  }, 30_000);

  it("releasing quarantine requeues the parked event without duplicates", async () => {
    const { events, syncSupabase } = await startAccount();
    const server = scriptedServer();
    await syncSupabase.pushSupabase(pushOptions(server, storage));
    const callsAfterFirstPush = server.callCount();
    const created = await appendMany(events, "quarantine", 3);

    server.setOnCall((call) =>
      call === callsAfterFirstPush + 1
        ? { error: { code: "22023", message: "event 1: bad" } }
        : null,
    );
    await syncSupabase.pushSupabase(pushOptions(server, storage));

    expect(server.rows.length).toBe(2);
    expect(await events.loadUnsynced()).toEqual([]);

    expect(await events.releaseQuarantined()).toBe(1);

    await syncSupabase.pushSupabase(pushOptions(server, storage));

    const rowIds = server.rows.map((row) => row.event_ulid);
    expect(rowIds.length).toBe(3);
    expect(new Set(rowIds)).toEqual(new Set(created.map((event) => event.id)));
    expect(await events.loadUnsynced()).toEqual([]);
  });

  it("a replayed pull preserves local ordering", async () => {
    const { events, syncSupabase } = await startAccount();
    const pushed = await appendMany(events, "order", 5);
    const pushedIds = pushed.map((event) => event.id);
    const server = scriptedServer();
    await syncSupabase.pushSupabase(pushOptions(server, storage));

    const beforeRaw = (await events.loadAllRaw()).map((event) => event.id);
    const beforeLog = (await events.loadEventLog()).all.map((event) => event.id);

    const commitSyncPage = vi.mocked(events.commitSyncPage);
    commitSyncPage.mockClear();

    await syncSupabase.pullSupabase(pullOptions(server, freshStorage()));
    expect(server.rpc).toHaveBeenCalledWith(REPORT_SYNC_PULL_RPC, {
      p_instance: INSTANCE,
      p_after_id: "0",
      p_limit: 500,
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    });
    expect(server.from).not.toHaveBeenCalled();

    const afterRaw = (await events.loadAllRaw()).map((event) => event.id);
    const afterLog = (await events.loadEventLog()).all.map((event) => event.id);

    expect(afterRaw).toEqual(beforeRaw);
    expect(afterLog).toEqual(beforeLog);
    expect(afterRaw).toEqual(beforeRaw);

    expect(commitSyncPage).toHaveBeenCalled();
    const receivedIds = commitSyncPage.mock.calls.flatMap(([, , , candidates]) =>
      candidates.map((candidate) => candidate.id),
    );
    expect(new Set(receivedIds)).toEqual(new Set(pushedIds));
    const mergeResults = await Promise.all(
      commitSyncPage.mock.results.map((result) => result.value),
    );
    expect(mergeResults).toEqual(mergeResults.map(() => 0));
  });

  it("a killed drain keeps server and local ordering free of duplicates", async () => {
    const { modules, server, created, idsBeforeKill } = await runKilledDrain();
    const { events, syncSupabase } = modules;

    server.setOnCall(() => null);
    await syncSupabase.pushSupabase(pushOptions(server, storage));

    const createdIds = new Set(created.map((event) => event.id));
    const drainIds = server.rows
      .map((row) => row.event_ulid)
      .filter((id) => createdIds.has(id));

    expect(drainIds.length).toBe(created.length);
    expect(new Set(drainIds).size).toBe(created.length);

    const afterIds = (await events.loadAllRaw()).map((event) => event.id);
    expect(afterIds).toEqual(idsBeforeKill);
  }, 30_000);
});
