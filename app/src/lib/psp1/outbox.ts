import { buildEnvelope, type Envelope } from "./envelope";
import type { CipherRegistry } from "./ciphers";
import type { Reader } from "./incoming";
import { checkRecord, preflight } from "./serverChecks";
import {
  nextOrder,
  tupleKey,
  type OutboxEntry,
  type Psp1Store,
  type StoreTx,
  type TupleKey,
} from "./store";

export type Draft = {
  ctx: string;
  ch: "events" | "texts";
  device: string;
  id: string;
  ts: string;
  kind: string;
  ev: number;
  payloadText: string;
  enc?: string;
  nonce?: Uint8Array;
};

export type OutboxScope = {
  ctx: string;
  ch: "events" | "texts";
  device: string;
};

export function seqMetaKey(s: OutboxScope): string {
  return "seq:" + JSON.stringify([s.ctx, s.ch, s.device]);
}

function openWrite(store: Psp1Store): StoreTx {
  return store.db.transaction(
    ["records", "raw", "lost", "outbox", "meta"],
    "readwrite",
  );
}

async function abort(tx: StoreTx, err: unknown): Promise<never> {
  try {
    tx.abort();
  } catch {
    // Already aborted.
  }
  await tx.done.catch(() => {});
  throw err;
}

async function withOptionalTx<T>(
  store: Psp1Store,
  tx: StoreTx | undefined,
  work: (tx: StoreTx) => Promise<T>,
): Promise<T> {
  if (tx !== undefined) {
    return work(tx);
  }

  const own = openWrite(store);
  try {
    const result = await work(own);
    await own.done;
    return result;
  } catch (err) {
    return abort(own, err);
  }
}

function scopeFromKey(key: TupleKey): OutboxScope {
  const parts = JSON.parse(key) as unknown;
  if (!Array.isArray(parts) || parts.length !== 4) {
    throw new Error(`Invalid tuple key: ${key}`);
  }

  const ctx = parts[0];
  const ch = parts[1];
  const device = parts[2];

  if (
    typeof ctx !== "string" ||
    (ch !== "events" && ch !== "texts") ||
    typeof device !== "string"
  ) {
    throw new Error(`Invalid tuple key: ${key}`);
  }

  return { ctx, ch: ch as "events" | "texts", device };
}

export async function nextSeq(
  tx: StoreTx,
  s: OutboxScope,
): Promise<number> {
  const meta = tx.objectStore("meta");
  const key = seqMetaKey(s);
  const current = await meta.get(key);
  const value = typeof current === "number" ? current : 0;
  const next = value + 1;
  await meta.put(next, key);
  return next;
}

export async function writeOwn(
  store: Psp1Store,
  draft: Draft,
  registry: CipherRegistry,
  reader: Reader,
): Promise<Envelope> {
  const tx = openWrite(store);

  try {
    const scope: OutboxScope = {
      ctx: draft.ctx,
      ch: draft.ch,
      device: draft.device,
    };

    const seq = await nextSeq(tx, scope);
    const enc = draft.enc ?? "none";

    const env = buildEnvelope(
      {
        pv: 1,
        v: 1,
        ch: draft.ch,
        ctx: draft.ctx,
        id: draft.id,
        device: draft.device,
        seq,
        ts: draft.ts,
        kind: draft.kind,
        ev: draft.ev,
      },
      draft.payloadText,
      enc,
      registry,
      draft.nonce,
    );

    await store.putOwn(env, reader, tx);

    const order = await nextOrder(tx);
    await tx.objectStore("outbox").put({
      key: tupleKey(env),
      raw: JSON.stringify(env),
      state: "pending",
      order,
    });

    await tx.done;
    return env;
  } catch (err) {
    return abort(tx, err);
  }
}

export function localCheck(
  rec: unknown,
  s: OutboxScope,
  nowMs: number,
): { ok: true } | { ok: false; reason: string } {
  const requestText =
    JSON.stringify({
      pv: 1,
      ch: s.ch,
      ctx: s.ctx,
      device: s.device,
      records: [rec],
    }) ?? "";

  const pre = preflight(requestText);
  if (!pre.ok) {
    return { ok: false, reason: pre.detail ?? pre.code };
  }

  const checked = checkRecord(
    rec as Record<string, unknown>,
    0,
    s.ch,
    nowMs,
  );

  if (checked !== null) {
    return { ok: false, reason: checked.reason };
  }

  return { ok: true };
}

export async function preflightPending(
  store: Psp1Store,
  nowMs: number,
): Promise<{ key: TupleKey; reason: string }[]> {
  const tx = openWrite(store);

  try {
    const outbox = tx.objectStore("outbox");
    const all = await outbox.getAll();
    const pending = all
      .filter((entry) => entry.state === "pending")
      .sort((a, b) => a.order - b.order);

    const parked: { key: TupleKey; reason: string }[] = [];

    for (const entry of pending) {
      const rec = JSON.parse(entry.raw) as unknown;
      const checked = localCheck(rec, scopeFromKey(entry.key), nowMs);

      if (!checked.ok) {
        await outbox.put({
          key: entry.key,
          raw: entry.raw,
          state: "parked",
          cls: "local_invalid",
          order: entry.order,
        });
        parked.push({ key: entry.key, reason: checked.reason });
      }
    }

    await tx.done;
    return parked;
  } catch (err) {
    return abort(tx, err);
  }
}

export async function park(
  store: Psp1Store,
  key: TupleKey,
  cls: "server_rejected" | "local_invalid",
  tx?: StoreTx,
): Promise<boolean> {
  return withOptionalTx(store, tx, async (own) => {
    const outbox = own.objectStore("outbox");
    const existing = await outbox.get(key);

    if (existing === undefined) {
      return false;
    }

    await outbox.put({
      ...existing,
      state: "parked",
      cls,
    });

    return true;
  });
}

export async function remove(
  store: Psp1Store,
  keys: readonly TupleKey[],
  tx?: StoreTx,
): Promise<void> {
  return withOptionalTx(store, tx, async (own) => {
    const outbox = own.objectStore("outbox");
    for (const key of keys) {
      await outbox.delete(key);
    }
  });
}

export async function pendingEntries(
  store: Psp1Store,
  s?: OutboxScope,
): Promise<{ key: TupleKey; rec: Envelope; order: number }[]> {
  const all = await store.outbox();

  return all
    .filter((entry) => entry.state === "pending")
    .filter((entry) => {
      if (s === undefined) {
        return true;
      }
      const scope = scopeFromKey(entry.key);
      return (
        scope.ctx === s.ctx &&
        scope.ch === s.ch &&
        scope.device === s.device
      );
    })
    .map((entry) => ({
      key: entry.key,
      rec: JSON.parse(entry.raw) as Envelope,
      order: entry.order,
    }));
}

export async function releaseParked(
  store: Psp1Store,
): Promise<TupleKey[]> {
  const tx = openWrite(store);

  try {
    const outbox = tx.objectStore("outbox");
    const all = await outbox.getAll();
    const parked = all
      .filter(
        (entry) =>
          entry.state === "parked" &&
          (entry.cls === "server_rejected" ||
            entry.cls === "local_invalid"),
      )
      .sort((a, b) => a.order - b.order);

    for (const entry of parked) {
      const updated: OutboxEntry = {
        key: entry.key,
        raw: entry.raw,
        state: "pending",
        order: entry.order,
      };
      await outbox.put(updated);
    }

    await tx.done;
    return parked.map((entry) => entry.key);
  } catch (err) {
    return abort(tx, err);
  }
}
