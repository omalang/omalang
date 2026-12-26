import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseSyncClient } from './syncSupabase';
import {
  REPORT_SYNC_INGEST_RPC,
  REPORT_SYNC_PULL_RPC,
  REPORT_SYNC_PROTOCOL,
  ReportUpdateRequiredError,
} from './reportCompatibility';
import { validateSyncPayload } from './syncValidation';
import { classifySyncFailure } from './syncFailure';

const mocks = vi.hoisted(() => ({
  loadRawBatch: vi.fn(),
  countRawEvents: vi.fn(),
  loadUnsynced: vi.fn(),
  markSynced: vi.fn(),
  insertManyIfMissing: vi.fn(),
  invalidate: vi.fn(),
  quarantineEvents: vi.fn(),
  loadReportHistory: vi.fn(),
  heldKinds: new Set<string>(),
}));

const cursors = new Map<string, string>();
const deferredRows = new Map<string, import("./events").DeferredSyncEvent[]>();
const scope = (userId: string, instance: string) => `${userId}:${instance}`;

beforeEach(() => {
  vi.resetModules();
  cursors.clear();
  deferredRows.clear();
  mocks.heldKinds.clear();
});

afterEach(() => vi.restoreAllMocks());

vi.mock("./events", async () => {
  // TB2 B: the push builds its batch through toWireBatch, backed here by the
  // REAL sanitizer. toWireFormat stays a plain strip on purpose: a push that
  // bypassed the batch helper would leak, and the TB2 tests below would fail.
  const privacy = await import("./reportPrivacy");
  const strip = (event: Record<string, unknown>) => {
    const { synced: _synced, quarantined: _quarantined, ...wire } = event;
    return wire;
  };
  const guidedKinds = new Set(["grammar_point_met", "grammar_point_learned", "guided_checked_card_completed"]);
  return {
    GUIDED_POINT_EVENTS_SYNC_ENABLED: false,
    GUIDED_RECORD_TYPES: guidedKinds,
    holdGuidedKind: (type: string) => { if (guidedKinds.has(type)) mocks.heldKinds.add(type); },
    isHeldKind: (type: string) => mocks.heldKinds.has(type),
    filterGuidedPointEventsForPush: (events: unknown[]) => events,
    loadRawBatch: mocks.loadRawBatch,
    countRawEvents: mocks.countRawEvents,
    loadUnsynced: mocks.loadUnsynced,
    markSynced: mocks.markSynced,
    readSyncCursor: async (owner: string, instance: string) => cursors.get(scope(owner, instance)),
    commitSyncPage: async (...args: Parameters<typeof import("./events").commitSyncPage>) => {
      const [owner, instance, cursor, accepted, deferred, revalidate, legacy] = args;
      const key = scope(owner, instance);
      const pending = new Map((deferredRows.get(key) ?? legacy ?? []).map((entry) => [entry.ulid, entry]));
      for (const entry of pending.values()) {
        const recovered = revalidate?.(entry);
        if (recovered) accepted.push(recovered);
      }
      for (const entry of deferred) pending.set(entry.ulid, entry);
      for (const entry of accepted) pending.delete(entry.id);
      deferredRows.set(key, [...pending.values()]);
      cursors.set(key, cursor);
      return mocks.insertManyIfMissing(accepted);
    },
    quarantineEvents: mocks.quarantineEvents,
    loadReportHistory: mocks.loadReportHistory,
    toWireFormat: (event: Record<string, unknown>) => {
      const { synced: _synced, ...wire } = event;
      return wire;
    },
    toWireBatch: (events: Record<string, unknown>[], history: Record<string, unknown>[] = []) =>
      events.map((event) => privacy.sanitizeOutboundEvent(strip(event), history)),
  };
});
vi.mock("./scheduler", () => ({ invalidate: mocks.invalidate }));

const event = {
  id: "01J0000000" + "000000000000000A",
  device: "device-a",
  ts: "2026-07-20T12:00:00.000Z",
  type: "review",
  concept: "hello",
  mode: "typed",
  rating: 3,
  synced: true,
};

// Pull fixtures implement the full client boundary and fail on an unexpected
// direct table read; pull must use the versioned RPC only.
function pullOnlyClient(rpc: SupabaseSyncClient["rpc"]) {
  return {
    from: vi.fn(() => {
      throw new Error("Pull must not read the events table directly");
    }),
    rpc,
  } satisfies SupabaseSyncClient;
}

function makePullRows(start: number, count: number) {
  return Array.from({ length: count }, (_, index) => {
    const id = start + index;
    const ulid = String(id).padStart(26, "0");
    return {
      id,
      user_id: "user-a",
      instance: "ykipolku",
      device_id: "device-a",
      event_ulid: ulid,
      payload: { ...event, id: ulid, synced: undefined },
    };
  });
}

async function expectPullUpdateRequired(
  result: Promise<unknown>,
  reason: "protocol" | "server"
): Promise<void> {
  const { ReportUpdateRequiredError } = await import("./reportCompatibility");
  await expect(result).rejects.toBeInstanceOf(ReportUpdateRequiredError);
  await expect(result).rejects.toMatchObject({
    code: "report_update_required",
    retryable: false,
    reason,
  });
}

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

async function expectReportUpdateRequired(
  promise: Promise<void>,
  reason: 'protocol' | 'server'
): Promise<void> {
  try {
    await promise;
    throw new Error('expected pushSupabase to reject');
  } catch (error) {
    const updateRequired = error as ReportUpdateRequiredError;
    const { ReportUpdateRequiredError: CurrentError } = await import('./reportCompatibility');
    expect(updateRequired).toBeInstanceOf(CurrentError);
    expect(updateRequired).toMatchObject({
      code: 'report_update_required',
      retryable: false,
      reason,
    });
  }
}

describe("Supabase progress sync", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { setActiveAccountId } = await import("./localNamespace");
    setActiveAccountId("user-a");
    mocks.loadRawBatch
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce([]);
    mocks.countRawEvents.mockResolvedValue(1);
    mocks.loadUnsynced.mockResolvedValue([]);
    mocks.markSynced.mockResolvedValue(undefined);
    mocks.insertManyIfMissing.mockResolvedValue(0);
    mocks.quarantineEvents.mockResolvedValue(1);
    mocks.loadReportHistory.mockResolvedValue([]);
  });

  it('uploads the full local log once through the validated report sync RPC', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 1, error: null });
    const client = { rpc, from: vi.fn() };
    const localStorage = storage();
    const { pushSupabase } = await import("./syncSupabase");

    await pushSupabase({
      client,
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
    });

    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_INGEST_RPC, {
      p_instance: 'ykipolku',
      p_device_id: 'device-a',
      p_events: [expect.objectContaining({ id: event.id, device: 'device-a' })],
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    });
    expect(mocks.markSynced).toHaveBeenCalledWith([event.id], "user-a");

    await pushSupabase({
      client,
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
    });
    expect(mocks.loadRawBatch).toHaveBeenCalledTimes(2);
    expect(mocks.loadUnsynced).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  // A single invalid event can cause rejection of the whole batch.
  it("parks a rejected event and pushes the rest of the batch", async () => {
    const poisoned = { ...event, id: "01J0000000" + "000000000000000J", synced: false };
    const healthy = { ...event, id: "01J0000000" + "000000000000000E", synced: false };
    mocks.loadRawBatch.mockReset();
    mocks.loadUnsynced.mockResolvedValue([poisoned, healthy]);

    const rpc = vi
      .fn()
      // The boundary names the offending index within the submitted slice.
      .mockResolvedValueOnce({
        data: null,
        error: { code: "22023", message: "event 0: timestamp out of range" },
      })
      .mockResolvedValueOnce({ data: 1, error: null });
    const localStorage = storage();
    localStorage.setItem("polku-supabase-initial-upload:user-a:ykipolku", "done");
    const onQuarantine = vi.fn();
    const { pushSupabase } = await import("./syncSupabase");

    await pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      onQuarantine,
    });

    // Rejections are deterministic, so the bad slice is not retried three
    // times; it is retried exactly once, without the offending event.
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1][1].p_events).toEqual([
      expect.objectContaining({ id: healthy.id }),
    ]);
    // Only the accepted event is marked synced; the parked one is not.
    expect(mocks.markSynced).toHaveBeenCalledWith([healthy.id], "user-a");
    expect(mocks.quarantineEvents).toHaveBeenCalledWith(
      [poisoned.id],
      "event 0: timestamp out of range",
      "user-a"
    );
    expect(onQuarantine).toHaveBeenCalledWith([
      { id: poisoned.id, reason: "event 0: timestamp out of range" },
    ]);
  });

  it("splits an unindexed refusal and parks only individually refused events", async () => {
    const first = { ...event, id: "01J0000000" + "000000000000000F", synced: false };
    const second = { ...event, id: "01J0000000" + "000000000000000G", synced: false };
    mocks.loadRawBatch.mockReset();
    mocks.loadUnsynced.mockResolvedValue([first, second]);

    const rpc = vi.fn((_name: string, _args: { p_events: unknown[] }) => Promise.resolve({
      data: null,
      error: { code: "22023", message: "event request body too large" },
    }));
    const localStorage = storage();
    localStorage.setItem("polku-supabase-initial-upload:user-a:ykipolku", "done");
    const { pushSupabase } = await import("./syncSupabase");

    await pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
    });

    expect(rpc.mock.calls.map(([, args]) => args.p_events.length)).toEqual([2, 1, 1]);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).toHaveBeenNthCalledWith(1, [first.id], "event request body too large", "user-a");
    expect(mocks.quarantineEvents).toHaveBeenNthCalledWith(2, [second.id], "event request body too large", "user-a");
  });

  it("keeps all events queued when the daily cap pauses pushing", async () => {
    const pending = { ...event, id: "01J0000000" + "000000000000000H", synced: false };
    mocks.loadRawBatch.mockReset();
    mocks.loadUnsynced.mockResolvedValue([pending]);

    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "P4290", message: "event write budget exceeded" },
    });
    const localStorage = storage();
    localStorage.setItem("polku-supabase-initial-upload:user-a:ykipolku", "done");
    const { pushSupabase } = await import("./syncSupabase");

    await expect(
      pushSupabase({
        client: { rpc, from: vi.fn() },
        userId: "user-a",
        instance: "ykipolku",
        storage: localStorage,
      })
    ).rejects.toThrow("Sync paused for today; your progress is safe on this device");
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(mocks.markSynced).not.toHaveBeenCalled();
  });

  it("keeps 500-event batching and separates device envelopes", async () => {
    const firstDevice = Array.from({ length: 501 }, (_, index) => ({
      ...event,
      id: String(index).padStart(26, "0"),
      synced: false,
    }));
    const secondDevice = [{
      ...event,
      id: "9000000000" + "000000000000001W",
      device: "device-b",
      synced: false,
    }];
    mocks.loadRawBatch
      .mockReset()
      .mockResolvedValueOnce([...firstDevice, ...secondDevice])
      .mockResolvedValueOnce([]);
    mocks.countRawEvents.mockResolvedValue(502);
    const rpc = vi.fn().mockResolvedValue({ data: 1, error: null });
    const { pushSupabase } = await import("./syncSupabase");

    await pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: "user-a",
      instance: "lab",
      storage: storage(),
    });

    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc.mock.calls.map(([, args]) => [
      args.p_device_id,
      args.p_events.length,
      args.p_report_protocol,
    ])).toEqual([
      ['device-a', 500, REPORT_SYNC_PROTOCOL],
      ['device-a', 1, REPORT_SYNC_PROTOCOL],
      ['device-b', 1, REPORT_SYNC_PROTOCOL],
    ]);
    expect(rpc.mock.calls.every(([name]) => name === REPORT_SYNC_INGEST_RPC)).toBe(true);
  });

  it("treats an idempotent duplicate-only RPC result as a successful push", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 0, error: null });
    const { pushSupabase } = await import("./syncSupabase");

    await pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: "user-a",
      instance: "lab",
      storage: storage(),
    });

    expect(mocks.markSynced).toHaveBeenCalledWith([event.id], "user-a");
  });

  it("pauses pushes through the next UTC day without retrying the capped call", async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { code: "P4290", message: "event write budget exceeded" } })
      .mockResolvedValue({ data: 1, error: null });
    const { pushSupabase } = await import("./syncSupabase");
    const now = Date.parse("2026-07-20T23:59:59.999Z");
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const localStorage = storage();
    localStorage.setItem("polku-supabase-initial-upload:user-a:lab", "done");
    mocks.loadUnsynced.mockResolvedValue([{ ...event, synced: false }]);
    const options = {
      client: { rpc, from: vi.fn() },
      userId: "user-a",
      instance: "lab" as const,
      storage: localStorage,
      clockMs: () => now,
    };

    await expect(pushSupabase(options)).rejects.toMatchObject({
      until: Date.parse("2026-07-21T00:00:00.000Z"),
      retryable: false,
    });
    await expect(pushSupabase(options)).rejects.toMatchObject({ retryable: false });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    elapsed += 1;
    await pushSupabase(options);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(mocks.markSynced).toHaveBeenCalledWith([event.id], "user-a");
  });

  it("refuses to sync a session that does not match the active local namespace", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 1, error: null });
    const client = { rpc, from: vi.fn() };
    const { pushSupabase } = await import("./syncSupabase");

    await expect(pushSupabase({
      client,
      userId: "user-b",
      instance: "ykipolku",
      storage: storage(),
    })).rejects.toThrow("active local account namespace");
    expect(rpc).not.toHaveBeenCalled();
  });

  it('TB2 F: initial push refuses an explicit protocol mismatch after one attempt', async () => {
    mocks.loadRawBatch
      .mockReset()
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce([]);
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'P4U01', message: 'unsupported report protocol' },
    });
    const localStorage = storage();
    const onMigrationProgress = vi.fn();
    const { pushSupabase } = await import('./syncSupabase');

    await expectReportUpdateRequired(
      pushSupabase({
        client: { rpc, from: vi.fn() },
        userId: 'user-a',
        instance: 'ykipolku',
        storage: localStorage,
        onMigrationProgress,
      }),
      'protocol'
    );

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_INGEST_RPC, expect.objectContaining({
      p_instance: 'ykipolku',
      p_device_id: 'device-a',
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    }));
    expect(mocks.loadRawBatch).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(localStorage.getItem('polku-supabase-initial-upload:user-a:ykipolku')).toBeNull();
    expect(localStorage.getItem('polku-supabase-initial-upload-checkpoint:user-a:ykipolku')).toBeNull();
    expect(onMigrationProgress.mock.calls).toEqual([[0, 1]]);
  });

  it('TB2 F: queued push refuses an explicit protocol mismatch after one attempt', async () => {
    const pending = { ...event, id: '01J00000000000000000000F1', synced: false };
    const queue = [pending];
    const originalQueue = structuredClone(queue);
    mocks.loadUnsynced.mockResolvedValue(queue);
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'P4U01', message: 'unsupported report protocol' },
    });
    const localStorage = storage();
    localStorage.setItem('polku-supabase-initial-upload:user-a:ykipolku', 'done');
    const { pushSupabase } = await import('./syncSupabase');

    await expectReportUpdateRequired(
      pushSupabase({
        client: { rpc, from: vi.fn() },
        userId: 'user-a',
        instance: 'ykipolku',
        storage: localStorage,
      }),
      'protocol'
    );

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_INGEST_RPC, expect.objectContaining({
      p_instance: 'ykipolku',
      p_device_id: 'device-a',
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    }));
    expect(mocks.loadUnsynced).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(queue).toEqual(originalQueue);
  });

  it('TB2 F: initial push refuses a missing report ingest RPC after one attempt', async () => {
    mocks.loadRawBatch
      .mockReset()
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce([]);
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function ingest_events_v1' },
    });
    const localStorage = storage();
    const onMigrationProgress = vi.fn();
    const { pushSupabase } = await import('./syncSupabase');

    await expectReportUpdateRequired(
      pushSupabase({
        client: { rpc, from: vi.fn() },
        userId: 'user-a',
        instance: 'ykipolku',
        storage: localStorage,
        onMigrationProgress,
      }),
      'server'
    );

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_INGEST_RPC, expect.objectContaining({
      p_instance: 'ykipolku',
      p_device_id: 'device-a',
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    }));
    expect(mocks.loadRawBatch).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(localStorage.getItem('polku-supabase-initial-upload:user-a:ykipolku')).toBeNull();
    expect(localStorage.getItem('polku-supabase-initial-upload-checkpoint:user-a:ykipolku')).toBeNull();
    expect(onMigrationProgress.mock.calls).toEqual([[0, 1]]);
  });

  it('TB2 F: queued push refuses a missing report ingest RPC after one attempt', async () => {
    const pending = { ...event, id: '01J00000000000000000000F2', synced: false };
    const queue = [pending];
    const originalQueue = structuredClone(queue);
    mocks.loadUnsynced.mockResolvedValue(queue);
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function ingest_events_v1' },
    });
    const localStorage = storage();
    localStorage.setItem('polku-supabase-initial-upload:user-a:ykipolku', 'done');
    const { pushSupabase } = await import('./syncSupabase');

    await expectReportUpdateRequired(
      pushSupabase({
        client: { rpc, from: vi.fn() },
        userId: 'user-a',
        instance: 'ykipolku',
        storage: localStorage,
      }),
      'server'
    );

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_INGEST_RPC, expect.objectContaining({
      p_instance: 'ykipolku',
      p_device_id: 'device-a',
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    }));
    expect(mocks.loadUnsynced).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(queue).toEqual(originalQueue);
  });

  it('TB2 F: acknowledges only earlier accepted slices when a later slice is refused', async () => {
    const accepted = Array.from({ length: 500 }, (_, index) => ({
      ...event,
      id: String(index).padStart(26, '0'),
      synced: false,
    }));
    const blocked = {
      ...event,
      id: '9000000000' + '000000000000001X',
      synced: false,
    };
    const queue = [...accepted, blocked];
    const originalQueue = structuredClone(queue);
    mocks.loadUnsynced.mockResolvedValue(queue);
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: 500, error: null })
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'P4U01', message: 'unsupported report protocol' },
      });
    const localStorage = storage();
    localStorage.setItem('polku-supabase-initial-upload:user-a:ykipolku', 'done');
    const { pushSupabase } = await import('./syncSupabase');

    await expectReportUpdateRequired(
      pushSupabase({
        client: { rpc, from: vi.fn() },
        userId: 'user-a',
        instance: 'ykipolku',
        storage: localStorage,
      }),
      'protocol'
    );

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls.map(([, args]) => args.p_events.length)).toEqual([500, 1]);
    expect(mocks.markSynced).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).toHaveBeenCalledWith(accepted.map((item) => item.id), "user-a");
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(queue).toEqual(originalQueue);
  });

  it('TB2 F: a namespace switch during deferred report-history load applies no late work', async () => {
    let resolveHistory!: (value: unknown[]) => void;
    const history = new Promise<unknown[]>((resolve) => {
      resolveHistory = resolve;
    });
    let historyRequested!: () => void;
    const requested = new Promise<void>((resolve) => {
      historyRequested = resolve;
    });
    mocks.loadReportHistory.mockImplementationOnce(() => {
      historyRequested();
      return history;
    });
    const localStorage = storage();
    const { pushSupabase } = await import('./syncSupabase');
    const { setActiveAccountId } = await import('./localNamespace');

    const push = pushSupabase({
      client: { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from: vi.fn() },
      userId: 'user-a',
      instance: 'ykipolku',
      storage: localStorage,
    });
    await requested;
    setActiveAccountId('user-b');
    resolveHistory([]);

    await expect(push).rejects.toThrow('active local account namespace');
    expect(mocks.loadRawBatch).not.toHaveBeenCalled();
    expect(mocks.loadUnsynced).not.toHaveBeenCalled();
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(localStorage.getItem('polku-supabase-initial-upload:user-a:ykipolku')).toBeNull();
    expect(localStorage.getItem('polku-supabase-initial-upload-checkpoint:user-a:ykipolku')).toBeNull();
  });

  it('TB2 F: a namespace switch during a deferred initial raw-batch load cannot advance storage', async () => {
    let resolveBatch!: (value: unknown[]) => void;
    const batch = new Promise<unknown[]>((resolve) => {
      resolveBatch = resolve;
    });
    let batchRequested!: () => void;
    const requested = new Promise<void>((resolve) => {
      batchRequested = resolve;
    });
    mocks.loadRawBatch.mockReset();
    mocks.loadRawBatch.mockImplementationOnce(() => {
      batchRequested();
      return batch;
    });
    const localStorage = storage();
    const { pushSupabase } = await import('./syncSupabase');
    const { setActiveAccountId } = await import('./localNamespace');

    const push = pushSupabase({
      client: { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from: vi.fn() },
      userId: 'user-a',
      instance: 'ykipolku',
      storage: localStorage,
    });
    await requested;
    setActiveAccountId('user-b');
    resolveBatch([{ ...event, synced: false }]);

    await expect(push).rejects.toThrow('active local account namespace');
    expect(mocks.loadRawBatch).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(localStorage.getItem('polku-supabase-initial-upload:user-a:ykipolku')).toBeNull();
    expect(localStorage.getItem('polku-supabase-initial-upload-checkpoint:user-a:ykipolku')).toBeNull();
  });

  it("A token that comes after its try has run out sends nothing", async () => {
    mocks.loadRawBatch.mockReset();
    mocks.loadUnsynced.mockResolvedValue([{ ...event, synced: false }]);
    const rpc = vi.fn();
    const localStorage = storage();
    localStorage.setItem("polku-supabase-initial-upload:user-a:ykipolku", "done");
    const reads: Promise<string>[] = [];
    const { pushSupabase } = await import("./syncSupabase");

    await expect(pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      deadlineMs: 5,
      accessToken: () => {
        const read = new Promise<string>((resolve) => setTimeout(() => resolve("own-token"), 40));
        reads.push(read);
        return read;
      },
    })).rejects.toThrow("account sync request timed out");
    await Promise.all(reads);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(reads).toHaveLength(3);
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.markSynced).not.toHaveBeenCalled();
  });

  it('TB2 F: a namespace switch during a deferred remote push cannot mark the new namespace', async () => {
    const pending = { ...event, id: '01J00000000000000000000F3', synced: false };
    mocks.loadUnsynced.mockResolvedValue([pending]);
    let resolveRpc!: (value: { data: number; error: null }) => void;
    let rpcStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      rpcStarted = resolve;
    });
    const rpc = vi.fn(() => {
      rpcStarted();
      return new Promise<{ data: number; error: null }>((resolve) => {
        resolveRpc = resolve;
      });
    });
    const localStorage = storage();
    localStorage.setItem('polku-supabase-initial-upload:user-a:ykipolku', 'done');
    const { pushSupabase } = await import('./syncSupabase');
    const { setActiveAccountId } = await import('./localNamespace');

    const push = pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: 'user-a',
      instance: 'ykipolku',
      storage: localStorage,
    });
    await started;
    setActiveAccountId('user-b');
    resolveRpc({ data: 1, error: null });

    await expect(push).rejects.toThrow('active local account namespace');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    expect(localStorage.getItem('polku-supabase-initial-upload:user-a:ykipolku')).toBe('done');
    expect(localStorage.getItem('polku-supabase-initial-upload-checkpoint:user-a:ykipolku')).toBeNull();
  });

  it('TB2 B: pushes sanitized report and retract copies and acknowledges the original ids', async () => {
    const ulidLike = (tail: string) => `01J${tail.padStart(23, "0")}`;
    const report = {
      id: ulidLike("R1"), device: "device-a", ts: "2026-07-20T12:00:00.000Z", type: "report_error",
      concept: "reader:sec-SECRET-SECTION:3", lang: "fi", kind: "other",
      card: { target: "ja", syns: [], extra: "SECRET-CARD" },
      screen: "reader", reasons: ["reader.text_error"],
      route: "/reader/SECRET-DOC?q=SECRET#SECRET", ua: "SECRET-UA", viewport: "SECRET-VP",
      section_id: "SECRET-SECTION", document_id: "SECRET-DOC", hostile: { nested: "SECRET" },
      synced: false,
    };
    const retract = {
      id: ulidLike("T1"), device: "device-a", ts: "2026-07-20T12:05:00.000Z", type: "report_retract",
      concept: "reader:sec-SECRET-SECTION:3", lang: "fi", route: "SECRET-ROUTE", synced: false,
    };
    const original = structuredClone([report, retract]);
    mocks.loadRawBatch.mockReset();
    mocks.loadUnsynced.mockResolvedValue([report, retract]);
    mocks.loadReportHistory.mockResolvedValue([report]);
    const rpc = vi.fn().mockResolvedValue({ data: 2, error: null });
    const localStorage = storage();
    localStorage.setItem("polku-supabase-initial-upload:user-a:ykipolku", "done");
    const { pushSupabase } = await import("./syncSupabase");

    await pushSupabase({ client: { rpc, from: vi.fn() }, userId: "user-a", instance: "ykipolku", storage: localStorage });

    expect(rpc).toHaveBeenCalledTimes(1);
    const sent = rpc.mock.calls[0][1].p_events as Record<string, unknown>[];
    expect(JSON.stringify(sent)).not.toContain("SECRET");
    expect(sent).toEqual([
      { id: report.id, device: "device-a", ts: report.ts, type: "report_error", concept: `reader:r:${report.id}`, lang: "fi", kind: "other", card: { target: "ja", syns: [] }, screen: "reader", reasons: ["reader.text_error"], route: "reader" },
      { id: retract.id, device: "device-a", ts: retract.ts, type: "report_retract", concept: `reader:r:${report.id}`, lang: "fi" },
    ]);
    expect(validateSyncPayload(JSON.stringify({ device: "device-a", events: sent }), Date.parse("2026-07-21T00:00:00.000Z")).ok).toBe(true);
    expect(mocks.markSynced).toHaveBeenCalledWith([report.id, retract.id], "user-a");
    expect([report, retract]).toEqual(original);
  });

  it("TB2 B: a rejected report copy parks the original id and the rest is acknowledged", async () => {
    const ulidLike = (tail: string) => `01J${tail.padStart(23, "0")}`;
    const report = {
      id: ulidLike("R2"), device: "device-a", ts: "2026-07-20T12:00:00.000Z", type: "report_error",
      concept: "reader:sec-SECRET-SECTION:4", lang: "fi", kind: "other", card: { target: "ja", syns: [] },
      screen: "reader", reasons: ["reader.too_hard"], ua: "SECRET-UA", section_id: "SECRET-SECTION", synced: false,
    };
    const retract = {
      id: ulidLike("T2"), device: "device-a", ts: "2026-07-20T12:05:00.000Z", type: "report_retract",
      concept: "reader:sec-SECRET-SECTION:4", lang: "fi", synced: false,
    };
    mocks.loadRawBatch.mockReset();
    mocks.loadUnsynced.mockResolvedValue([report, retract]);
    mocks.loadReportHistory.mockResolvedValue([report]);
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { code: "22023", message: "event 0: invalid report details" } })
      .mockResolvedValueOnce({ data: 1, error: null });
    const localStorage = storage();
    localStorage.setItem("polku-supabase-initial-upload:user-a:ykipolku", "done");
    const { pushSupabase } = await import("./syncSupabase");

    await pushSupabase({ client: { rpc, from: vi.fn() }, userId: "user-a", instance: "ykipolku", storage: localStorage });

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1][1].p_events).toEqual([
      expect.objectContaining({ id: retract.id, concept: `reader:r:${report.id}` }),
    ]);
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("SECRET");
    expect(mocks.quarantineEvents).toHaveBeenCalledWith([report.id], "event 0: invalid report details", "user-a");
    expect(mocks.markSynced).toHaveBeenCalledWith([retract.id], "user-a");
  });

  it("pages by cursor, scopes by account and instance, then persists the last id", async () => {
    const rows = [{
      id: 41,
      user_id: "user-a",
      instance: "ykipolku",
      device_id: "device-a",
      event_ulid: event.id,
      payload: { ...event, synced: undefined },
    }];
    const rpc = vi.fn().mockResolvedValue({ data: rows, error: null });
    const client = pullOnlyClient(rpc);
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");

    await pullSupabase({
      client,
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_PULL_RPC, {
      p_instance: "ykipolku",
      p_after_id: "0",
      p_limit: 500,
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    });
    expect(client.from).not.toHaveBeenCalled();
    expect(mocks.insertManyIfMissing).toHaveBeenCalledWith([
      expect.objectContaining({ id: event.id, device: "device-a" }),
    ]);
    expect((cursors.get("user-a:ykipolku") ?? null)).toBe("41");
  });

  it("retains an invalid pulled envelope while advancing the cursor", async () => {
    const invalid = {
      id: 42,
      user_id: "user-a",
      instance: "ykipolku",
      device_id: "device-a",
      event_ulid: event.id,
      payload: { ...event, id: "not-an-ulid", synced: undefined },
    };
    const rpc = vi.fn().mockResolvedValue({ data: [invalid], error: null });
    const client = pullOnlyClient(rpc);
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");

    await expect(pullSupabase({
      client,
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).resolves.toMatchObject({ caughtUp: true });
    // Nothing merges, but the page no longer stalls on it: the row
    // is kept aside with its reason and the cursor moves past it.
    expect(mocks.insertManyIfMissing).toHaveBeenCalledWith([]);
    expect((cursors.get("user-a:ykipolku") ?? null)).toBe("42");
    expect((deferredRows.get("user-a:ykipolku") ?? []))
      .toEqual([expect.objectContaining({ ulid: event.id, reason: "event 0: invalid id" })]);
  });

  it("sets aside a known type the validator rejects instead of stalling the pull", async () => {
    const extra = "01J0000000" + "000000000000000C";
    const skewed = "01J0000000" + "000000000000000D";
    const rows = [
      // A newer client added a field to a known type; the server accepted it.
      { id: 51, user_id: "user-a", instance: "ykipolku", device_id: "device-b", event_ulid: extra,
        payload: { id: extra, device: "device-b", ts: "2026-07-20T12:00:00.000Z", type: "grammar_lesson_completed", lang: "fi", lesson_id: "fi01-l01", added_by_newer_client: true } },
      // Another device's clock ran ahead of this one.
      { id: 52, user_id: "user-a", instance: "ykipolku", device_id: "device-b", event_ulid: skewed,
        payload: { ...event, id: skewed, device: "device-b", synced: undefined, ts: "2026-07-23T13:00:00.000Z" } },
      { id: 53, user_id: "user-a", instance: "ykipolku", device_id: "device-a", event_ulid: event.id, payload: { ...event, synced: undefined } },
    ];
    const rpc = vi.fn().mockResolvedValueOnce({ data: rows, error: null }).mockResolvedValue({ data: [], error: null });
    const client = pullOnlyClient(rpc);
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");
    const options = { client, userId: "user-a", instance: "ykipolku" as const, storage: localStorage, nowMs: Date.parse("2026-07-20T13:00:00.000Z") };

    await expect(pullSupabase(options)).resolves.toMatchObject({ caughtUp: true });
    expect(mocks.insertManyIfMissing).toHaveBeenCalledWith([
      expect.objectContaining({ id: skewed }), expect.objectContaining({ id: event.id }),
    ]);
    expect(cursors.get("user-a:ykipolku")).toBe("53");
    expect(deferredRows.get("user-a:ykipolku")).toEqual([
      expect.objectContaining({ ulid: extra, reason: "event 0: invalid grammar completion" }),
    ]);
  });

  it("keeps a newer client's unknown event type aside instead of failing the page, and imports it once known", async () => {
    const future = "01J0000000" + "000000000000000B";
    const rows = [
      { id: 41, user_id: "user-a", instance: "ykipolku", device_id: "device-a", event_ulid: event.id, payload: { ...event, synced: undefined } },
      { id: 42, user_id: "user-a", instance: "ykipolku", device_id: "device-b", event_ulid: future,
        payload: { id: future, device: "device-b", ts: "2026-07-20T12:30:00.000Z", type: "future_event_type", lang: "fi" } },
    ];
    const rpc = vi.fn().mockResolvedValueOnce({ data: rows, error: null }).mockResolvedValue({ data: [], error: null });
    const client = pullOnlyClient(rpc);
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");
    const options = { client, userId: "user-a", instance: "ykipolku" as const, storage: localStorage, nowMs: Date.parse("2026-07-20T13:00:00.000Z") };

    await expect(pullSupabase(options)).resolves.toMatchObject({ caughtUp: true });
    expect(mocks.insertManyIfMissing).toHaveBeenCalledWith([expect.objectContaining({ id: event.id })]);
    expect((cursors.get("user-a:ykipolku") ?? null)).toBe("42");
    const deferred = (deferredRows.get("user-a:ykipolku") ?? []);
    expect(deferred).toEqual([expect.objectContaining({ ulid: future, device: "device-b" })]);

    // An app version that knows the type: here the kept entry is a known type.
    deferredRows.set("user-a:ykipolku", [
      { device: "device-b", ulid: future, payload: { ...event, id: future, device: "device-b", synced: undefined } },
    ]);
    mocks.insertManyIfMissing.mockClear();
    mocks.insertManyIfMissing.mockResolvedValue(1);
    await pullSupabase(options);
    expect(mocks.insertManyIfMissing).toHaveBeenCalledWith([expect.objectContaining({ id: future })]);
    expect((deferredRows.get("user-a:ykipolku") ?? [])).toEqual([]);
  });

  it("never merges a row belonging to the other product instance", async () => {
    const otherInstance = {
      id: 43,
      user_id: "user-a",
      instance: "lab",
      device_id: "device-a",
      event_ulid: event.id,
      payload: { ...event, synced: undefined },
    };
    const rpc = vi.fn().mockResolvedValue({ data: [otherInstance], error: null });
    const client = pullOnlyClient(rpc);
    const { pullSupabase } = await import("./syncSupabase");

    await expect(pullSupabase({
      client,
      userId: "user-a",
      instance: "ykipolku",
      storage: storage(),
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).rejects.toThrow("invalid pulled event scope");
    expect(mocks.insertManyIfMissing).not.toHaveBeenCalled();
  });

  async function firstAttemptPullRefusal(
    code: "P4U01" | "PGRST202",
    reason: "protocol" | "server"
  ): Promise<void> {
    const localStorage = storage();
    cursors.set("user-a:ykipolku", "7");
    const deferred = [
      { device: "device-a", ulid: event.id, payload: { ...event, synced: undefined } },
    ];
    deferredRows.set("user-a:ykipolku", deferred);
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code, message: "refused" } });
    const client = pullOnlyClient(rpc);
    const { pullSupabase } = await import("./syncSupabase");

    await expectPullUpdateRequired(pullSupabase({
      client,
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    }), reason);

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_PULL_RPC, {
      p_instance: "ykipolku",
      p_after_id: "7",
      p_limit: 500,
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    });
    expect(client.from).not.toHaveBeenCalled();
    expect(mocks.insertManyIfMissing).not.toHaveBeenCalled();
    expect((cursors.get("user-a:ykipolku") ?? null)).toBe("7");
    expect((deferredRows.get("user-a:ykipolku") ?? [])).toEqual(deferred);
  }

  it("rejects a first-attempt P4U01 pull admission refusal without replaying deferred events or moving progress", async () => {
    await firstAttemptPullRefusal("P4U01", "protocol");
  });

  it("rejects a first-attempt PGRST202 pull admission refusal without replaying deferred events or moving progress", async () => {
    await firstAttemptPullRefusal("PGRST202", "server");
  });

  it("passes the last accepted id as p_after_id on the next page", async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: makePullRows(1, 500), error: null })
      .mockResolvedValueOnce({ data: makePullRows(501, 1), error: null });
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");

    await expect(pullSupabase({
      client: pullOnlyClient(rpc),
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      pullPageBudget: 2,
      pullTimeBudgetMs: 60_000,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).resolves.toEqual({ caughtUp: true, pages: 2 });

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(2, REPORT_SYNC_PULL_RPC, {
      p_instance: "ykipolku",
      p_after_id: "500",
      p_limit: 500,
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    });
    expect((cursors.get("user-a:ykipolku") ?? null)).toBe("501");
  });

  it("keeps the earlier accepted page when the next page is refused", async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: makePullRows(1, 500), error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "P4U01", message: "protocol refused" } });
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");

    await expectPullUpdateRequired(pullSupabase({
      client: pullOnlyClient(rpc),
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      pullTimeBudgetMs: 60_000,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    }), "protocol");

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(2, REPORT_SYNC_PULL_RPC, {
      p_instance: "ykipolku",
      p_after_id: "500",
      p_limit: 500,
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    });
    expect(mocks.insertManyIfMissing).toHaveBeenCalledTimes(1);
    expect((cursors.get("user-a:ykipolku") ?? null)).toBe("500");
  });

  it("fails closed on a malformed non-array pull success page", async () => {
    const localStorage = storage();
    const client = pullOnlyClient(vi.fn().mockResolvedValue({ data: { rows: [] }, error: null }));
    const { pullSupabase } = await import("./syncSupabase");

    await expect(pullSupabase({
      client,
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).rejects.toThrow("invalid pulled event page");
    expect(client.from).not.toHaveBeenCalled();
    expect(mocks.insertManyIfMissing).not.toHaveBeenCalled();
    expect((cursors.get("user-a:ykipolku") ?? null)).toBeNull();
    expect(deferredRows.has("user-a:ykipolku")).toBe(false);
  });

  it("fails closed on an oversized pull success page", async () => {
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");

    await expect(pullSupabase({
      client: pullOnlyClient(vi.fn().mockResolvedValue({ data: makePullRows(1, 501), error: null })),
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).rejects.toThrow("invalid pulled event page size");
    expect(mocks.insertManyIfMissing).not.toHaveBeenCalled();
    expect((cursors.get("user-a:ykipolku") ?? null)).toBeNull();
  });

  it("fails closed on out-of-order or nonadvancing pulled rows without importing", async () => {
    const localStorage = storage();
    const page = [...makePullRows(42, 1), ...makePullRows(41, 1)];
    const rpc = vi.fn().mockResolvedValue({ data: page, error: null });
    const { pullSupabase } = await import("./syncSupabase");

    await expect(pullSupabase({
      client: pullOnlyClient(rpc),
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).rejects.toThrow("invalid pulled event page order");
    expect(mocks.insertManyIfMissing).not.toHaveBeenCalled();
    expect((cursors.get("user-a:ykipolku") ?? null)).toBeNull();

    cursors.set("user-a:ykipolku", "42");
    await expect(pullSupabase({
      client: pullOnlyClient(rpc),
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).rejects.toThrow("invalid pulled event page order");
    expect((cursors.get("user-a:ykipolku") ?? null)).toBe("42");
  });

  it("never merges a row belonging to another account", async () => {
    const otherAccount = { ...makePullRows(43, 1)[0], user_id: "user-b" };
    const rpc = vi.fn().mockResolvedValue({ data: [otherAccount], error: null });
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");

    await expect(pullSupabase({
      client: pullOnlyClient(rpc),
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).rejects.toThrow("invalid pulled event scope");
    expect(mocks.insertManyIfMissing).not.toHaveBeenCalled();
    expect((cursors.get("user-a:ykipolku") ?? null)).toBeNull();
  });

  it("replays previously deferred readable events after an empty admitted page", async () => {
    const localStorage = storage();
    localStorage.setItem("polku-sync-deferred-events:user-a:ykipolku", JSON.stringify([
      { device: "device-a", ulid: event.id, payload: { ...event, synced: undefined } },
    ]));
    mocks.insertManyIfMissing.mockResolvedValue(1);
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    const { pullSupabase } = await import("./syncSupabase");

    await expect(pullSupabase({
      client: pullOnlyClient(rpc),
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    })).resolves.toEqual({ caughtUp: true, pages: 0 });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.insertManyIfMissing).toHaveBeenCalledWith([
      expect.objectContaining({ id: event.id, device: "device-a" }),
    ]);
    expect(mocks.invalidate).toHaveBeenCalled();
    expect((deferredRows.get("user-a:ykipolku") ?? [])).toEqual([]);
  });

  it("ignores a pull page that completes after the active account namespace changed", async () => {
    let resolveRpc!: (value: unknown) => void;
    const rpc = vi.fn(() => new Promise((resolve) => { resolveRpc = resolve; }));
    const localStorage = storage();
    const { pullSupabase } = await import("./syncSupabase");
    const pending = pullSupabase({
      client: pullOnlyClient(rpc),
      userId: "user-a",
      instance: "ykipolku",
      storage: localStorage,
      nowMs: Date.parse("2026-07-20T13:00:00.000Z"),
    });
    const { setActiveAccountId } = await import("./localNamespace");
    setActiveAccountId("user-b");
    resolveRpc({ data: [], error: null });

    await expect(pending).rejects.toThrow("account sync does not match the active local account namespace");
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.insertManyIfMissing).not.toHaveBeenCalled();
    expect((cursors.get("user-a:ykipolku") ?? null)).toBeNull();
    expect((cursors.get("user-b:ykipolku") ?? null)).toBeNull();
  });
});

describe('Supabase sync recovery and slicing', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useRealTimers();
    const { setActiveAccountId } = await import('./localNamespace');
    setActiveAccountId('user-a');
    mocks.loadRawBatch
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce([]);
    mocks.countRawEvents.mockResolvedValue(1);
    mocks.loadUnsynced.mockResolvedValue([]);
    mocks.markSynced.mockResolvedValue(undefined);
    mocks.insertManyIfMissing.mockResolvedValue(0);
    mocks.quarantineEvents.mockResolvedValue(1);
    mocks.loadReportHistory.mockResolvedValue([]);
  });

  it('aborts stalled operations and retries at most three times with backoff', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mocks.loadRawBatch
      .mockReset()
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce([]);
    mocks.countRawEvents.mockResolvedValue(1);
    const signals: AbortSignal[] = [];
    const rpc = vi.fn(() => ({
      abortSignal(signal: AbortSignal) {
        signals.push(signal);
        return new Promise<{ data: null; error: { message: string } }>((resolve) => {
          signal.addEventListener('abort', () => {
            resolve({ data: null, error: { message: 'request aborted' } });
          }, { once: true });
        });
      },
    }));
    const { pushSupabase } = await import('./syncSupabase');

    const result = pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: 'user-a',
      instance: 'lab',
      storage: storage(),
    });
    const rejection = expect(result).rejects.toMatchObject({ retryable: true });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(signals[0]?.aborted).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(249);
    expect(rpc).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(8_000 + 500 + 8_000);

    await rejection;
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it('resumes an initial migration after the last accepted batch checkpoint', async () => {
    const first = { ...event, id: '01J0000000' + '000000000000000B' };
    const second = { ...event, id: '01J0000000' + '000000000000000C' };
    const localStorage = storage();
    localStorage.setItem(
      'polku-supabase-initial-upload-checkpoint:user-a:ykipolku',
      JSON.stringify({ afterId: first.id, completed: 1 })
    );
    mocks.loadRawBatch
      .mockReset()
      .mockResolvedValueOnce([second])
      .mockResolvedValueOnce([]);
    mocks.countRawEvents.mockResolvedValue(2);
    const progress = vi.fn();
    const rpc = vi.fn().mockResolvedValue({ data: 1, error: null });
    const { pushSupabase } = await import('./syncSupabase');

    await pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: 'user-a',
      instance: 'ykipolku',
      storage: localStorage,
      onMigrationProgress: progress,
    });

    expect(mocks.loadRawBatch).toHaveBeenNthCalledWith(1, first.id, 500);
    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_INGEST_RPC, expect.objectContaining({
      p_events: [expect.objectContaining({ id: second.id })],
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    }));
    expect(mocks.markSynced).toHaveBeenCalledWith([second.id], "user-a");
    expect(progress).toHaveBeenCalledWith(1, 2);
    expect(progress).toHaveBeenCalledWith(2, 2);
    expect(localStorage.getItem('polku-supabase-initial-upload:user-a:ykipolku')).toBe('done');
  });

  it('stops a pull slice at the page budget and reports remaining catch-up', async () => {
    const fullPage = Array.from({ length: 500 }, (_, index) => ({
      id: index + 1,
      user_id: 'user-a',
      instance: 'ykipolku',
      device_id: 'device-a',
      event_ulid: String(index).padStart(26, '0'),
      payload: { ...event, id: String(index).padStart(26, '0'), synced: undefined },
    }));
    const rpc = vi.fn().mockResolvedValue({ data: fullPage, error: null });
    const client = pullOnlyClient(rpc);
    const { pullSupabase } = await import('./syncSupabase');

    const result = await pullSupabase({
      client,
      userId: 'user-a',
      instance: 'ykipolku',
      storage: storage(),
      pullPageBudget: 1,
      nowMs: Date.parse('2026-07-20T13:00:00.000Z'),
    });

    expect(result).toEqual({ caughtUp: false, pages: 1 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(REPORT_SYNC_PULL_RPC, {
      p_instance: 'ykipolku',
      p_after_id: '0',
      p_limit: 500,
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    });
  });
});

describe('an HTTP refusal is never reported as offline', () => {
  const queued = { ...event, id: '01J0000000' + '000000000000000K', synced: false };

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useRealTimers();
    const { setActiveAccountId } = await import('./localNamespace');
    setActiveAccountId('user-a');
    mocks.loadRawBatch.mockReset();
    mocks.loadUnsynced.mockResolvedValue([queued]);
    mocks.markSynced.mockResolvedValue(undefined);
    mocks.insertManyIfMissing.mockResolvedValue(0);
    mocks.quarantineEvents.mockResolvedValue(1);
    mocks.loadReportHistory.mockResolvedValue([]);
  });

  async function queuedPush(rpc: SupabaseSyncClient['rpc']): Promise<unknown> {
    const localStorage = storage();
    localStorage.setItem('polku-supabase-initial-upload:user-a:ykipolku', 'done');
    const { pushSupabase } = await import('./syncSupabase');
    return pushSupabase({
      client: { rpc, from: vi.fn() },
      userId: 'user-a',
      instance: 'ykipolku',
      storage: localStorage,
    }).then(() => null, (error: unknown) => error);
  }

  it.each([
    { status: 401, code: 'PGRST301', message: 'JWT expired', expected: 'error', attempts: 1 },
    { status: 403, code: '42501', message: 'permission denied for function', expected: 'error', attempts: 1 },
    { status: 404, code: 'PGRST125', message: 'Invalid path specified in request URL', expected: 'error', attempts: 1 },
    { status: 500, code: 'XX000', message: 'internal server error', expected: 'error', attempts: 3 },
  ])(
    'push: top-level HTTP $status ($code) is $expected after $attempts attempt(s)',
    async ({ status, code, message, expected, attempts }) => {
      const rpc = vi.fn().mockResolvedValue({ data: null, status, error: { code, message } });

      const thrown = await queuedPush(rpc);

      expect(thrown).toBeInstanceOf(Error);
      expect(classifySyncFailure(thrown, true)).toBe(expected);
      expect(thrown).toMatchObject({ name: 'SyncHttpError', status });
      expect(rpc).toHaveBeenCalledTimes(attempts);
      expect(mocks.markSynced).not.toHaveBeenCalled();
      expect(mocks.quarantineEvents).not.toHaveBeenCalled();
    }
  );

  it('pull: top-level HTTP 403 is error after one attempt and moves no progress', async () => {
    const localStorage = storage();
    cursors.set("user-a:ykipolku", "7");
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      status: 403,
      error: { code: '42501', message: 'permission denied for function' },
    });
    const { pullSupabase } = await import('./syncSupabase');

    const thrown = await pullSupabase({
      client: pullOnlyClient(rpc),
      userId: 'user-a',
      instance: 'ykipolku',
      storage: localStorage,
    }).then(() => null, (error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    expect(classifySyncFailure(thrown, true)).toBe('error');
    expect(thrown).toMatchObject({ name: 'SyncHttpError', status: 403 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.insertManyIfMissing).not.toHaveBeenCalled();
    expect((cursors.get("user-a:ykipolku") ?? null)).toBe('7');
  });

  it('guard: a network failure returned as status 0 still shows offline', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      status: 0,
      error: { code: '', message: 'TypeError: Failed to fetch' },
    });

    const thrown = await queuedPush(rpc);

    expect(thrown).toBeInstanceOf(Error);
    expect(classifySyncFailure(thrown, true)).toBe('offline');
    expect(thrown).toMatchObject({ retryable: true });
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(mocks.markSynced).not.toHaveBeenCalled();
  });

  it('guard: a thrown fetch TypeError still shows offline', async () => {
    const rpc = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    const thrown = await queuedPush(rpc);

    expect(thrown).toBeInstanceOf(Error);
    expect(classifySyncFailure(thrown, true)).toBe('offline');
    expect(thrown).toMatchObject({ retryable: true });
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(mocks.markSynced).not.toHaveBeenCalled();
  });

  it('guard: an indexed 22023 rejection with HTTP 400 parks the event', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      status: 400,
      error: { code: '22023', message: 'event 0: invalid id' },
    });

    const thrown = await queuedPush(rpc);

    expect(thrown).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).toHaveBeenCalledWith([queued.id], 'event 0: invalid id', 'user-a');
  });

  it('guard: a P4290 budget refusal with HTTP 429 pauses without retrying', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      status: 429,
      error: { code: 'P4290', message: 'event write budget exceeded' },
    });

    const thrown = await queuedPush(rpc);

    expect(thrown).toMatchObject({
      message: 'Sync paused for today; your progress is safe on this device',
      retryable: false,
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
  });
});

describe("an ingest answer without the server's count", () => {
  const queued = { ...event, id: "01J0000000" + "000000000000000M", synced: false };
  const doneKey = "polku-supabase-initial-upload:user-a:ykipolku";
  const numberAnswer = (body: string) =>
    new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useRealTimers();
    const { setActiveAccountId } = await import('./localNamespace');
    setActiveAccountId('user-a');
    mocks.loadRawBatch.mockReset();
    mocks.loadUnsynced.mockResolvedValue([queued]);
    mocks.markSynced.mockResolvedValue(undefined);
    mocks.quarantineEvents.mockResolvedValue(1);
    mocks.loadReportHistory.mockResolvedValue([]);
  });

  function installedClient(answers: Array<() => Response | Promise<Response>>) {
    const requests: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      requests.push(String(input));
      const answer = answers.shift();
      if (!answer) throw new Error('unexpected request');
      return answer();
    });
    const client = createClient('https://fixture.invalid', 'invented-anon-key', {
      global: { fetch: fetchMock },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    return { client: client as unknown as SupabaseSyncClient, fetchMock, requests };
  }

  async function pushWith(client: SupabaseSyncClient): Promise<void> {
    const localStorage = storage();
    localStorage.setItem(doneKey, 'done');
    const { pushSupabase } = await import('./syncSupabase');
    return pushSupabase({
      client,
      userId: 'user-a',
      instance: 'ykipolku',
      storage: localStorage,
    });
  }

  it("keeps the record unsent after an empty 404, and a later numbered answer sends it", async () => {
    const first = installedClient([() => new Response(null, { status: 404 })]);
    const thrown = await pushWith(first.client).then(() => null, (error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ name: 'SyncHttpError', status: 204, retryable: false });
    expect(classifySyncFailure(thrown, true)).toBe('error');
    expect(first.fetchMock).toHaveBeenCalledTimes(1);
    expect(first.requests).toEqual(['https://fixture.invalid/rest/v1/rpc/ingest_events_v1']);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();

    const later = installedClient([() => numberAnswer('1')]);
    await pushWith(later.client);
    expect(later.fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).toHaveBeenCalledWith([queued.id], 'user-a');
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty 200 body', () => new Response('', { status: 200 })],
    ['a 200 null body', () => numberAnswer('null')],
  ])("keeps the record unsent after %s, and a later numbered answer sends it", async (_label, answer) => {
    const first = installedClient([answer]);
    const thrown = await pushWith(first.client).then(() => null, (error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ name: 'SyncHttpError', status: 200, retryable: false });
    expect(classifySyncFailure(thrown, true)).toBe('error');
    expect(first.fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).not.toHaveBeenCalled();
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();

    const later = installedClient([() => numberAnswer('1')]);
    await pushWith(later.client);
    expect(later.fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.markSynced).toHaveBeenCalledWith([queued.id], 'user-a');
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
  });

  it("marks the record sent when the ingest answer carries the server's number", async () => {
    const answer = installedClient([() => numberAnswer('1')]);
    await pushWith(answer.client);

    expect(answer.fetchMock).toHaveBeenCalledTimes(1);
    expect(answer.fetchMock.mock.calls[0]?.[0]).toBe('https://fixture.invalid/rest/v1/rpc/ingest_events_v1');
    expect(answer.fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(mocks.markSynced).toHaveBeenCalledWith([queued.id], 'user-a');
    expect(mocks.quarantineEvents).not.toHaveBeenCalled();
  });
});

describe("grammar records and an older server", () => {
  const MET = "grammar_point_met", LEARNED = "grammar_point_learned", CHECK = "guided_checked_card_completed";
  const KINDS = [MET, LEARNED, CHECK];
  type Row = { id: string; type: string; synced: boolean; quarantined?: { reason: string } } & Record<string, unknown>;
  let rows: Row[];
  let clientStorage: ReturnType<typeof storage>;

  const add = (type: string, count: number) => Array.from({ length: count }, () => {
    const row: Row = { id: String(rows.length).padStart(26, "0"), device: "device-a", ts: "2026-12-01T09:00:00.000Z", type, synced: false };
    rows.push(row);
    return row;
  });
  const waiting = (type?: string) => rows.filter((row) => !row.synced && !row.quarantined && (!type || row.type === type));
  const parked = () => rows.filter((row) => row.quarantined).map((row) => row.id);
  /** Like the database: the first bad record refuses the whole call. */
  function server(unknown: readonly string[], refuse: (event: Row) => string | null = () => null) {
    const stored: string[] = [];
    const rpc = vi.fn((_name: string, args: { p_events: Row[] }) => {
      for (const [index, sent] of args.p_events.entries()) {
        const reason = unknown.includes(sent.type) ? "unknown type" : refuse(sent);
        if (reason) return Promise.resolve({ data: null, error: { code: "22023", message: `event ${index}: ${reason}` } });
      }
      stored.push(...args.p_events.map(({ id }) => id));
      return Promise.resolve({ data: args.p_events.length, error: null });
    });
    return { rpc, stored };
  }
  async function push(rpc: SupabaseSyncClient["rpc"]) {
    const { pushSupabase } = await import("./syncSupabase");
    await pushSupabase({ client: { rpc, from: vi.fn() }, userId: "user-a", instance: "omalang", storage: clientStorage });
  }
  /** What a new start of the app forgets. */
  const restart = () => mocks.heldKinds.clear();

  beforeEach(async () => {
    vi.clearAllMocks();
    rows = [];
    clientStorage = storage();
    clientStorage.setItem("polku-supabase-initial-upload:user-a:omalang", "done");
    (await import("./localNamespace")).setActiveAccountId("user-a");
    mocks.loadReportHistory.mockResolvedValue([]);
    mocks.countRawEvents.mockImplementation(async () => rows.length);
    mocks.loadUnsynced.mockImplementation(async () => waiting());
    mocks.loadRawBatch.mockReset().mockImplementation(async (after: string | null, limit: number) =>
      rows.filter((row) => after === null || row.id > after).slice(0, limit));
    mocks.markSynced.mockImplementation(async (ids: string[]) => { for (const row of rows) if (ids.includes(row.id)) row.synced = true; });
    mocks.quarantineEvents.mockImplementation(async (ids: string[], reason: string) => {
      for (const row of rows) if (ids.includes(row.id)) row.quarantined = { reason };
    });
  });

  it("holds the three kinds back after three refused calls, parks nothing and sends the rest", async () => {
    for (let i = 0; i < 20; i++) for (const kind of KINDS) add(kind, 1);
    const reviews = add("review", 5).map(({ id }) => id);
    const old = server(KINDS);
    await push(old.rpc);
    expect(old.rpc).toHaveBeenCalledTimes(4);
    expect(old.stored).toEqual(reviews);
    expect(mocks.markSynced.mock.calls.flatMap(([ids]) => ids)).toEqual(reviews);
    expect(parked()).toEqual([]);
    expect(waiting()).toHaveLength(60);

    await push(old.rpc);
    expect(old.rpc).toHaveBeenCalledTimes(4);

    restart();
    const updated = server([]);
    await push(updated.rpc);
    await push(updated.rpc);
    expect(updated.stored).toHaveLength(60);
    expect(new Set(updated.stored).size).toBe(60);
    expect(waiting()).toEqual([]);
  });

  it("parks exactly the bad review when a kind is held back in the same batch", async () => {
    add(MET, 2);
    const [good] = add("review", 1);
    add(MET, 1);
    const [late] = add("review", 1);
    const [last] = add("review", 1);
    const { rpc } = server([MET], (sent) => sent.id === late.id ? "timestamp out of range" : null);
    await push(rpc);
    expect(parked()).toEqual([late.id]);
    expect(mocks.markSynced.mock.calls.flatMap(([ids]) => ids)).toEqual([good.id, last.id]);
    expect(waiting().map(({ type }) => type)).toEqual([MET, MET, MET]);
  });

  it("holds back only the kind the server doesn't know", async () => {
    for (const kind of KINDS) add(kind, 3);
    const { rpc } = server([CHECK]);
    await push(rpc);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(waiting().map(({ type }) => type)).toEqual([CHECK, CHECK, CHECK]);
    expect(parked()).toEqual([]);
  });

  it("doesn't send a held-back kind again in the next batch", async () => {
    add(LEARNED, 1);
    add("review", 499);
    add(LEARNED, 1);
    add("review", 2);
    const { rpc } = server(KINDS);
    await push(rpc);
    expect(rpc.mock.calls.map(([, args]) => args.p_events.length)).toEqual([500, 499, 2]);
    expect(waiting(LEARNED)).toHaveLength(2);
  });

  it.each([
    [MET, "invalid grammar record"],
    [LEARNED, "timestamp out of range"],
    ["lesson_reached", "unknown type"],
  ])("still parks a refused %s: %s", async (type, reason) => {
    const [bad] = add(type, 1);
    const [fine] = add("review", 1);
    const { rpc, stored } = server([], (sent) => sent.id === bad.id ? reason : null);
    await push(rpc);
    expect(rows[0].quarantined?.reason).toBe(`event 0: ${reason}`);
    expect(stored).toEqual([fine.id]);
    expect(mocks.heldKinds.size).toBe(0);
  });

  it("ends the first upload on an old server and sends the held-back records at a later start", async () => {
    clientStorage = storage();
    for (const kind of KINDS) add(kind, 2);
    const [review] = add("review", 1);
    const old = server(KINDS);
    await push(old.rpc);
    expect(clientStorage.getItem("polku-supabase-initial-upload:user-a:omalang")).toBe("done");
    expect(old.stored).toEqual([review.id]);
    expect(parked()).toEqual([]);

    restart();
    const updated = server([]);
    await push(updated.rpc);
    expect(updated.stored).toEqual(rows.slice(0, 6).map(({ id }) => id));
    expect(waiting()).toEqual([]);
  });
});

it("a shared history starts from its own position and its own first upload, whatever the old instance left", async () => {
  const { setActiveAccountId } = await import("./localNamespace");
  const { pullSupabase, pushSupabase } = await import("./syncSupabase");
  setActiveAccountId("user-a");
  const store = storage();
  mocks.loadReportHistory.mockResolvedValue([]);
  mocks.loadUnsynced.mockResolvedValue([]);
  mocks.countRawEvents.mockResolvedValue(1);
  mocks.loadRawBatch.mockResolvedValueOnce([event]).mockResolvedValue([]);
  const asked: Record<string, unknown>[] = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    asked.push(args);
    return { data: name === REPORT_SYNC_PULL_RPC ? [] : 1, error: null };
  }) as unknown as SupabaseSyncClient["rpc"];
  // The old instance is far ahead, and its first upload is done.
  cursors.set(scope("user-a", "ykipolku"), "900");
  await pushSupabase({ client: pullOnlyClient(rpc), userId: "user-a", instance: "ykipolku", storage: store });
  mocks.loadRawBatch.mockReset().mockResolvedValueOnce([event]).mockResolvedValue([]);
  asked.length = 0;

  await pullSupabase({ client: pullOnlyClient(rpc), userId: "user-a", instance: "omalang", storage: store });
  await pushSupabase({ client: pullOnlyClient(rpc), userId: "user-a", instance: "omalang", storage: store });
  expect(asked[0]).toMatchObject({ p_instance: "omalang", p_after_id: "0" });
  expect(asked.filter((args) => args.p_events)).toMatchObject([{ p_instance: "omalang", p_events: [{ id: event.id }] }]);
  expect(cursors.get(scope("user-a", "ykipolku"))).toBe("900");
});
