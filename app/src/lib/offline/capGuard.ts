import type { LedgerLayer, LedgerRef, LedgerRow } from './offlineDb';
import { consumeReservation, recordFile, remainingReservations, usageByLayer } from './ledger';
import { readOfflineSettings } from './offlineSettings';
import type { QuotaPort } from './ports';

export const CAP_FLOOR_BYTES = 64 * 1024 * 1024;
export const CAP_CEILING_SHARE = 0.75;
export const ESTIMATE_REFRESH_BYTES = 8 * 1024 * 1024;
export const ESTIMATE_REFRESH_MS = 60_000;
export const CAP_PRESSURE_DEBOUNCE_MS = 60_000;
export const EXEMPT_LAYERS: ReadonlySet<LedgerLayer> = new Set<LedgerLayer>([
  'shell',
  'sentence-foreground',
  'meta',
]);

const anyPressureListeners = new Set<(layer: LedgerLayer) => void>();
const anyEstimateListeners = new Set<() => void>();

export function onAnyCapPressure(cb: (layer: LedgerLayer) => void): () => void {
  anyPressureListeners.add(cb);
  return () => {
    anyPressureListeners.delete(cb);
  };
}

export function onAnyEstimateChange(cb: () => void): () => void {
  anyEstimateListeners.add(cb);
  return () => {
    anyEstimateListeners.delete(cb);
  };
}

export function capBytes(quota: number, share: number): number {
  return Math.floor(Math.min(Math.max(share * quota, CAP_FLOOR_BYTES), CAP_CEILING_SHARE * quota));
}

export async function measureResponse(res: Response): Promise<number> {
  const header = res.headers.get('content-length');
  if (header !== null && /^\d+$/.test(header)) {
    const value = Number(header);
    if (Number.isInteger(value) && value >= 0) {
      return value;
    }
  }
  return (await res.clone().blob()).size;
}

export interface CapGuardDeps {
  quota: Pick<QuotaPort, 'estimate'>;
  capShare: () => Promise<number>;
  ledgerSum: () => Promise<number>;
  reservationsRemaining: () => Promise<number>;
  consume: (id: string, bytes: number) => Promise<{ remainingBytes: number; overrun: number }>;
  record: (row: LedgerRow) => Promise<void>;
  now: () => number;
}

export interface CapGuard {
  admitWrite(
    layer: LedgerLayer,
    bytes: number,
    opts?: { reservationId?: string }
  ): Promise<{ ok: boolean; reason?: 'cap' }>;
  noteWritten(
    layer: LedgerLayer,
    key: string,
    bytes: number,
    refs?: LedgerRef[],
    opts?: { lang?: string; group?: string }
  ): Promise<void>;
  refreshEstimate(): Promise<void>;
  onCapPressure(cb: (layer: LedgerLayer) => void): () => void;
}

interface NavigatorLike {
  storage?: {
    estimate?: () => Promise<{ usage?: number; quota?: number }>;
  };
}

const defaultQuota: Pick<QuotaPort, 'estimate'> = {
  async estimate() {
    try {
      const nav = (globalThis as unknown as { navigator?: NavigatorLike }).navigator;
      const storage = nav?.storage;
      const estimate = storage?.estimate;
      if (!storage || !estimate) return undefined;
      const result = await estimate.call(storage);
      if (
        result &&
        typeof result.usage === 'number' &&
        typeof result.quota === 'number'
      ) {
        return { usage: result.usage, quota: result.quota };
      }
      return undefined;
    } catch {
      return undefined;
    }
  },
};

async function defaultCapShare(): Promise<number> {
  return (await readOfflineSettings()).capShare;
}

async function defaultLedgerSum(): Promise<number> {
  const usage = await usageByLayer();
  let total = 0;
  for (const bytes of Object.values(usage)) {
    total += bytes;
  }
  return total;
}

function assertByteCount(bytes: number): void {
  if (
    typeof bytes !== 'number' ||
    !Number.isFinite(bytes) ||
    !Number.isInteger(bytes) ||
    bytes < 0
  ) {
    throw new TypeError('bytes must be a finite integer >= 0');
  }
}

export function createCapGuard(deps: Partial<CapGuardDeps> = {}): CapGuard {
  const quota = deps.quota ?? defaultQuota;
  const capShare = deps.capShare ?? defaultCapShare;
  const ledgerSum = deps.ledgerSum ?? defaultLedgerSum;
  const reservationsRemaining = deps.reservationsRemaining ?? remainingReservations;
  const consume = deps.consume ?? consumeReservation;
  const record = deps.record ?? recordFile;
  const now = deps.now ?? Date.now;

  let cache: { usage: number; cap: number } | undefined;
  let rememberedQuota: number | undefined;
  let writtenSinceEstimate = 0;
  let lastEstimateAt = 0;
  let lastPressureAt: number | undefined;
  const pressureListeners = new Set<(layer: LedgerLayer) => void>();

  async function refresh(): Promise<void> {
    let est: { usage: number; quota: number } | undefined;
    try {
      est = await quota.estimate();
    } catch {
      est = undefined;
    }

    let usage: number;
    if (est) {
      usage = est.usage;
      rememberedQuota = est.quota;
    } else {
      usage = await ledgerSum();
    }

    const cap =
      rememberedQuota === undefined
        ? CAP_FLOOR_BYTES
        : capBytes(rememberedQuota, await capShare());

    const previous = cache;
    cache = { usage, cap };
    if (previous && (previous.usage !== usage || previous.cap !== cap)) {
      for (const listener of Array.from(anyEstimateListeners)) {
        try {
          listener();
        } catch {
          // Listener failures must not break refresh.
        }
      }
    }
    writtenSinceEstimate = 0;
    lastEstimateAt = now();
  }

  async function state(): Promise<{ usage: number; cap: number }> {
    if (
      !cache ||
      writtenSinceEstimate >= ESTIMATE_REFRESH_BYTES ||
      now() - lastEstimateAt >= ESTIMATE_REFRESH_MS
    ) {
      await refresh();
    }
    return cache as { usage: number; cap: number };
  }

  function signalCapPressure(layer: LedgerLayer): void {
    const t = now();
    if (lastPressureAt !== undefined && t - lastPressureAt < CAP_PRESSURE_DEBOUNCE_MS) {
      return;
    }
    lastPressureAt = t;
    for (const listener of Array.from(pressureListeners)) {
      try {
        listener(layer);
      } catch {
        // Listener failures must not break pressure handling.
      }
    }
    for (const listener of Array.from(anyPressureListeners)) {
      try {
        listener(layer);
      } catch {
        // Listener failures must not break pressure handling.
      }
    }
  }

  async function admitWithinCap(
    layer: LedgerLayer,
    bytes: number
  ): Promise<{ ok: boolean; reason?: 'cap' }> {
    const s = await state();
    const reserved = await reservationsRemaining();
    if (s.usage + writtenSinceEstimate + reserved + bytes <= s.cap) {
      return { ok: true };
    }
    signalCapPressure(layer);
    return { ok: false, reason: 'cap' };
  }

  async function admitWrite(
    layer: LedgerLayer,
    bytes: number,
    opts: { reservationId?: string } = {}
  ): Promise<{ ok: boolean; reason?: 'cap' }> {
    assertByteCount(bytes);
    if (EXEMPT_LAYERS.has(layer)) {
      return { ok: true };
    }

    if (opts.reservationId !== undefined) {
      const { overrun } = await consume(opts.reservationId, bytes);
      if (overrun === 0) {
        return { ok: true };
      }
      return admitWithinCap(layer, overrun);
    }

    return admitWithinCap(layer, bytes);
  }

  async function noteWritten(
    layer: LedgerLayer,
    key: string,
    bytes: number,
    refs: LedgerRef[] = [],
    opts: { lang?: string; group?: string } = {}
  ): Promise<void> {
    assertByteCount(bytes);
    writtenSinceEstimate += bytes;
    await record({
      key,
      layer,
      lang: opts.lang ?? '',
      refs,
      bytes,
      lastUsed: now(),
      ...(opts.group ? { group: opts.group } : {}),
    });

    if (EXEMPT_LAYERS.has(layer)) {
      const s = await state();
      const total = s.usage + writtenSinceEstimate + (await reservationsRemaining());
      if (total > s.cap) {
        signalCapPressure(layer);
      }
    }
  }

  async function refreshEstimate(): Promise<void> {
    await refresh();
  }

  function onCapPressure(cb: (layer: LedgerLayer) => void): () => void {
    pressureListeners.add(cb);
    return () => {
      pressureListeners.delete(cb);
    };
  }

  return { admitWrite, noteWritten, refreshEstimate, onCapPressure };
}
