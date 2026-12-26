import { LEDGER_LAYERS, offlineDb } from './offlineDb';
import type { LedgerLayer, LedgerRow, Reservation } from './offlineDb';

let reservationSeq = 0;

function newReservationId(): string {
  const cryptoObj = globalThis.crypto as (Crypto & { randomUUID?: () => string }) | undefined;
  const uuid = cryptoObj?.randomUUID?.();
  if (uuid) return uuid;
  return `reservation-${Date.now().toString(36)}-${(reservationSeq++).toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function assertByteCount(bytes: number): void {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || !Number.isInteger(bytes) || bytes < 0) {
    throw new TypeError('bytes must be a finite integer >= 0');
  }
}

interface AbortableTransaction {
  done: Promise<unknown>;
  abort(): void;
}

async function settleTransaction<T>(tx: AbortableTransaction, work: () => Promise<T>): Promise<T> {
  const done = tx.done;
  void done.catch(() => undefined);
  try {
    const result = await work();
    await done;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function recordFile(row: LedgerRow): Promise<void> {
  const db = await offlineDb();
  await db.put('ledger', row);
}

export async function recordAggregate(lang: string, root: string, bytes: number, lastUsed: number): Promise<void> {
  const row: LedgerRow = {
    key: `sentences:${lang}:${root}`,
    layer: 'sentences',
    lang,
    refs: [],
    bytes,
    lastUsed,
  };
  const db = await offlineDb();
  await db.put('ledger', row);
}

export async function dropRow(key: string): Promise<void> {
  const db = await offlineDb();
  await db.delete('ledger', key);
}

export async function usageByLayer(): Promise<Record<LedgerLayer, number>> {
  const usage = Object.fromEntries(LEDGER_LAYERS.map(layer => [layer, 0])) as Record<LedgerLayer, number>;
  const db = await offlineDb();
  const tx = db.transaction('ledger');
  return settleTransaction(tx, async () => {
    let cursor = await tx.store.openCursor();
    while (cursor) {
      const row = cursor.value;
      if (Object.prototype.hasOwnProperty.call(usage, row.layer)) {
        usage[row.layer] += row.bytes;
      }
      cursor = await cursor.continue();
    }
    return usage;
  });
}

export interface ReserveInput {
  lang: string;
  key: string;
  component: string;
  purpose: string;
  bytes: number;
}

export async function reserve(input: ReserveInput): Promise<Reservation> {
  assertByteCount(input.bytes);
  const row: Reservation = {
    id: newReservationId(),
    lang: input.lang,
    key: input.key,
    component: input.component,
    purpose: input.purpose,
    reservedBytes: input.bytes,
    remainingBytes: input.bytes,
  };
  const db = await offlineDb();
  await db.put('reservations', row);
  return row;
}

export async function consumeReservation(id: string, bytes: number): Promise<{ remainingBytes: number; overrun: number }> {
  assertByteCount(bytes);
  const db = await offlineDb();
  const tx = db.transaction('reservations', 'readwrite');
  return settleTransaction(tx, async () => {
    const store = tx.objectStore('reservations');
    const row = await store.get(id);
    if (!row) throw new Error(`Unknown reservation: ${id}`);
    const previous = row.remainingBytes;
    const remainingBytes = Math.max(0, previous - bytes);
    const overrun = Math.max(0, bytes - previous);
    await store.put({ ...row, remainingBytes });
    return { remainingBytes, overrun };
  });
}

export async function releaseReservation(id: string): Promise<void> {
  const db = await offlineDb();
  await db.delete('reservations', id);
}

export async function remainingReservations(): Promise<number> {
  const db = await offlineDb();
  const tx = db.transaction('reservations');
  return settleTransaction(tx, async () => {
    let total = 0;
    let cursor = await tx.store.openCursor();
    while (cursor) {
      total += cursor.value.remainingBytes;
      cursor = await cursor.continue();
    }
    return total;
  });
}
