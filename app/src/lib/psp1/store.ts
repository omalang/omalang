import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
  type StoreNames,
} from "idb";
import type { Envelope } from "./envelope";
import { intake, tupleEligible, type Scope } from "./intake";
import type { IncomingState, QuarantineClass, Reader } from "./incoming";
import { sameFields, type Tuple } from "./serverChecks";

export type TupleKey = string;

export function tupleKey(t: Tuple): TupleKey {
  return JSON.stringify([t.ctx, t.ch, t.device, t.id]);
}

function tupleFromKey(key: TupleKey): Tuple {
  const parts = JSON.parse(key) as unknown;
  if (
    !Array.isArray(parts) ||
    parts.length !== 4 ||
    parts.some((part) => typeof part !== "string")
  ) {
    throw new Error(`Invalid tuple key: ${key}`);
  }
  return {
    ctx: parts[0],
    ch: parts[1],
    device: parts[2],
    id: parts[3],
  };
}

function serialize(value: unknown): string {
  try {
    const raw = JSON.stringify(value);
    return raw === undefined ? String(value) : raw;
  } catch {
    return String(value);
  }
}

function parseRaw(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasTrustedScope(rec: unknown, scope: Scope): boolean {
  if (!isPlainRecord(rec)) {
    return false;
  }
  return (
    Object.prototype.hasOwnProperty.call(rec, "ch") &&
    Object.prototype.hasOwnProperty.call(rec, "ctx") &&
    rec.ch === scope.ch &&
    rec.ctx === scope.ctx
  );
}

export type StoredEntry = {
  key: TupleKey;
  ctx: string;
  ch: string;
  device: string;
  id: string;
  raw: string;
  state: IncomingState;
  stamp: string;
  order: number;
  own: boolean;
};

export type RawEntry = {
  raw: string;
  scope: Scope;
  state: IncomingState;
  stamp: string;
  order: number;
};

export type LostEntry = {
  key: TupleKey;
  raw: string;
  state: "quarantined:conflict_lost";
  order: number;
};

export type OutboxEntry = {
  key: TupleKey;
  raw: string;
  state: "pending" | "parked";
  cls?: Extract<QuarantineClass, "server_rejected" | "local_invalid">;
  order: number;
};

export type SyncMeta = {
  conflicts: number;
  invalidKeepers: TupleKey[];
};

export type ReceiveOutcome = {
  kind: "stored" | "duplicate" | "raw" | "keeper";
  key: TupleKey | null;
  state: IncomingState;
  stamp: string;
};

export interface Psp1DB extends DBSchema {
  records: {
    key: string;
    value: StoredEntry;
  };
  raw: {
    key: number;
    value: RawEntry;
  };
  lost: {
    key: number;
    value: LostEntry;
  };
  outbox: {
    key: string;
    value: OutboxEntry;
  };
  meta: {
    key: string;
    value: unknown;
  };
}

export type StoreName = StoreNames<Psp1DB>;

export type StoreTx = IDBPTransaction<Psp1DB, StoreName[], "readwrite">;

export const STORE_DB_VERSION = 1;

const STORE_NAMES: StoreName[] = ["records", "raw", "lost", "outbox", "meta"];

export async function nextOrder(tx: StoreTx): Promise<number> {
  const meta = tx.objectStore("meta");
  const current = await meta.get("order");
  const value = typeof current === "number" ? current : 0;
  const next = value + 1;
  await meta.put(next, "order");
  return next;
}

async function runReadwrite<T>(
  db: IDBPDatabase<Psp1DB>,
  work: (tx: StoreTx) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(STORE_NAMES, "readwrite");
  try {
    const result = await work(tx);
    await tx.done;
    return result;
  } catch (err) {
    try {
      tx.abort();
    } catch {
      // Already aborted.
    }
    await tx.done.catch(() => {});
    throw err;
  }
}

async function adoptInTx(
  tx: StoreTx,
  key: TupleKey,
  keeper: unknown,
  state: IncomingState,
  stamp: string,
): Promise<void> {
  const records = tx.objectStore("records");
  const existing = await records.get(key);
  const tuple = tupleFromKey(key);

  if (existing !== undefined) {
    const lostOrder = await nextOrder(tx);
    await tx.objectStore("lost").add({
      key,
      raw: existing.raw,
      state: "quarantined:conflict_lost",
      order: lostOrder,
    });
  }

  const order = await nextOrder(tx);
  await records.put({
    key,
    ctx: tuple.ctx,
    ch: tuple.ch,
    device: tuple.device,
    id: tuple.id,
    raw: serialize(keeper),
    state,
    stamp,
    order,
    own: false,
  });

  await tx.objectStore("outbox").delete(key);

  const meta = tx.objectStore("meta");
  const currentSync = await meta.get("sync");
  const sync: SyncMeta =
    currentSync === undefined
      ? { conflicts: 0, invalidKeepers: [] }
      : (currentSync as SyncMeta);

  const nextSync: SyncMeta = {
    conflicts: sync.conflicts + 1,
    invalidKeepers: [...sync.invalidKeepers],
  };

  if (
    state !== "validated_replay" &&
    !nextSync.invalidKeepers.includes(key)
  ) {
    nextSync.invalidKeepers.push(key);
  }

  await meta.put(nextSync, "sync");
}

export class Psp1Store {
  public readonly db: IDBPDatabase<Psp1DB>;
  constructor(db: IDBPDatabase<Psp1DB>) {
    this.db = db;
  }

  close(): void {
    this.db.close();
  }

  async receive(
    recs: readonly unknown[],
    scope: Scope,
    reader: Reader,
    also?: (tx: StoreTx) => Promise<void>,
  ): Promise<ReceiveOutcome[]> {
    const tx = this.db.transaction(STORE_NAMES, "readwrite");

    try {
      const outcomes: ReceiveOutcome[] = [];
      const records = tx.objectStore("records");
      const rawStore = tx.objectStore("raw");

      for (const rec of recs) {
        const intakeResult = intake(rec, scope);
        const readerResult = reader.read(rec, scope);
        const trustedTuple =
          tupleEligible(intakeResult) && hasTrustedScope(rec, scope);

        if (!trustedTuple) {
          const order = await nextOrder(tx);
          await rawStore.add({
            raw: serialize(rec),
            scope: { ch: scope.ch, ctx: scope.ctx },
            state: readerResult.state,
            stamp: readerResult.stamp,
            order,
          });
          outcomes.push({
            kind: "raw",
            key: null,
            state: readerResult.state,
            stamp: readerResult.stamp,
          });
          continue;
        }

        const tuple = rec as Tuple;
        const key = tupleKey(tuple);
        const existing = await records.get(key);

        if (existing === undefined) {
          const order = await nextOrder(tx);
          await records.put({
            key,
            ctx: tuple.ctx,
            ch: tuple.ch,
            device: tuple.device,
            id: tuple.id,
            raw: serialize(rec),
            state: readerResult.state,
            stamp: readerResult.stamp,
            order,
            own: false,
          });
          outcomes.push({
            kind: "stored",
            key,
            state: readerResult.state,
            stamp: readerResult.stamp,
          });
          continue;
        }

        const storedRaw = parseRaw(existing.raw);
        const duplicate =
          isPlainRecord(storedRaw) &&
          isPlainRecord(rec) &&
          sameFields(storedRaw as Envelope, rec as Envelope);

        if (duplicate) {
          outcomes.push({
            kind: "duplicate",
            key,
            state: existing.state,
            stamp: existing.stamp,
          });
          continue;
        }

        await adoptInTx(
          tx,
          key,
          rec,
          readerResult.state,
          readerResult.stamp,
        );
        outcomes.push({
          kind: "keeper",
          key,
          state: readerResult.state,
          stamp: readerResult.stamp,
        });
      }

      if (also !== undefined) {
        await also(tx);
      }

      await tx.done;
      return outcomes;
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Already aborted.
      }
      await tx.done.catch(() => {});
      throw err;
    }
  }

  async adoptKeeper(
    key: TupleKey,
    keeper: unknown,
    scope: Scope,
    reader: Reader,
    tx?: StoreTx,
  ): Promise<IncomingState> {
    const readerResult = reader.read(keeper, scope);

    if (tx !== undefined) {
      await adoptInTx(tx, key, keeper, readerResult.state, readerResult.stamp);
      return readerResult.state;
    }

    return runReadwrite(this.db, async (ownTx) => {
      await adoptInTx(
        ownTx,
        key,
        keeper,
        readerResult.state,
        readerResult.stamp,
      );
      return readerResult.state;
    });
  }

  async putOwn(
    rec: Envelope,
    reader: Reader,
    tx?: StoreTx,
  ): Promise<void> {
    const key = tupleKey(rec);

    const write = async (ownTx: StoreTx): Promise<void> => {
      const existing = await ownTx.objectStore("records").get(key);
      if (existing !== undefined) {
        throw new Error(`record already exists for tuple ${key}`);
      }

      const order = await nextOrder(ownTx);
      await ownTx.objectStore("records").put({
        key,
        ctx: rec.ctx,
        ch: rec.ch,
        device: rec.device,
        id: rec.id,
        raw: JSON.stringify(rec),
        state: "validated_replay",
        stamp: reader.version,
        order,
        own: true,
      });
    };

    if (tx !== undefined) {
      await write(tx);
      return;
    }

    await runReadwrite(this.db, async (ownTx) => {
      await write(ownTx);
    });
  }

  async get(key: TupleKey): Promise<StoredEntry | undefined> {
    return this.db.get("records", key);
  }

  async records(): Promise<StoredEntry[]> {
    const all = await this.db.getAll("records");
    return all.sort((a, b) => a.order - b.order);
  }

  async raws(): Promise<RawEntry[]> {
    const all = await this.db.getAll("raw");
    return all.sort((a, b) => a.order - b.order);
  }

  async losts(): Promise<LostEntry[]> {
    const all = await this.db.getAll("lost");
    return all.sort((a, b) => a.order - b.order);
  }

  async outbox(): Promise<OutboxEntry[]> {
    const all = await this.db.getAll("outbox");
    return all.sort((a, b) => a.order - b.order);
  }

  async syncMeta(): Promise<SyncMeta> {
    const value = await this.db.get("meta", "sync");
    if (value === undefined) {
      return { conflicts: 0, invalidKeepers: [] };
    }
    const sync = value as SyncMeta;
    return {
      conflicts: sync.conflicts,
      invalidKeepers: [...sync.invalidKeepers],
    };
  }
}

export async function openStore(name: string): Promise<Psp1Store> {
  const db = await openDB<Psp1DB>(name, STORE_DB_VERSION, {
    upgrade(database) {
      database.createObjectStore("records", { keyPath: "key" });
      database.createObjectStore("raw", { autoIncrement: true });
      database.createObjectStore("lost", { autoIncrement: true });
      database.createObjectStore("outbox", { keyPath: "key" });
      database.createObjectStore("meta");
    },
  });

  return new Psp1Store(db);
}
