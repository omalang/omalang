import type {
  ComponentRecord,
  DownloadTarget,
  LedgerLayer,
  LedgerRow,
  Reservation,
} from './offlineDb';
import { dropRow as dropLedgerRow, reserve as reserveLedger } from './ledger';
import {
  fileKey,
  protectedSet,
  scopedFileKey,
  type LangPins,
  type ProtectionSet,
  type ShellGenerations,
} from './componentRecords';
import { capBytes, type CapGuard } from './capGuard';
import type { CachePort, IdlePort, QuotaPort, SentenceMirrorPort } from './ports';

export const OVER_LIMIT_COPY = 'Over your storage limit';

export type ReservationRef = { lang: string; key: string; component: string };

const NAV_CACHE = 'polku-nav-v1';
const READER_CACHE = 'polku-reader-sections';

function layerForComponent(component: string): LedgerLayer {
  if (component === 'audio') return 'audio';
  if (component === 'sentences') return 'sentence-mirror';
  return 'content';
}

function contentCache(lang: string): string {
  return `polku-content-${lang}`;
}

function shellCache(generation: string): string {
  return `polku-shell-${generation}`;
}

export async function reserveFor(
  ref: ReservationRef,
  bytes: number,
  purpose: string,
  deps: {
    guard: Pick<CapGuard, 'admitWrite'>;
    reserve?: typeof reserveLedger;
  },
): Promise<{ ok: true; reservation: Reservation } | { ok: false; reason: 'cap' }> {
  const layer = layerForComponent(ref.component);
  const admitted = await deps.guard.admitWrite(layer, bytes);
  if (!admitted.ok) {
    return { ok: false, reason: 'cap' };
  }

  const reservation = await (deps.reserve ?? reserveLedger)({
    ...ref,
    purpose,
    bytes,
  });
  return { ok: true, reservation };
}

export interface SentenceLangState {
  activeRoot?: string;
  clozeOpen: boolean;
  locksAvailable: boolean;
}

function sortedRoots(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort();
}

export function sentencePrunePlan(
  lang: string,
  s: SentenceLangState & { protectedRoots: ReadonlySet<string> },
  cls: 2 | 6,
): { keepRoots: string[]; dropActive: boolean } | null {
  void lang;

  if (cls === 2) {
    const roots = new Set(s.protectedRoots);
    if (s.activeRoot !== undefined) {
      roots.add(s.activeRoot);
    }
    return { keepRoots: sortedRoots(roots), dropActive: false };
  }

  if (
    s.activeRoot === undefined ||
    s.protectedRoots.has(s.activeRoot) ||
    s.clozeOpen ||
    !s.locksAvailable
  ) {
    return null;
  }

  return { keepRoots: sortedRoots(s.protectedRoots), dropActive: true };
}

export interface EvictionState {
  rows: readonly LedgerRow[];
  pins: ReadonlyMap<string, LangPins>;
  records: readonly ComponentRecord[];
  reservations: readonly Reservation[];
  generations: ShellGenerations;
  /** Saved download targets; a missing list protects nothing extra. */
  targets?: readonly DownloadTarget[];
  audioReleases: ReadonlyMap<string, { retained?: string; staging?: string }>;
  sentences: ReadonlyMap<string, SentenceLangState>;
}

export type EvictionAction =
  | {
      cls: 1 | 4 | 5;
      kind: 'entry';
      layer: LedgerLayer;
      lang: string;
      cache: string;
      url: string;
      bytes: number;
    }
  | { cls: 2; kind: 'audio-entry'; lang: string; url: string; bytes: number }
  | { cls: 5; kind: 'audio-entry'; lang: string; url: string; bytes: number }
  | { cls: 2 | 6; kind: 'prune'; lang: string; keepRoots: string[]; dropActive: boolean }
  | { cls: 3; kind: 'shell'; generation: string; cache: string; bytes: number };

interface IndexedRow {
  row: LedgerRow;
  index: number;
}

function refProtected(row: LedgerRow, ref: LedgerRow['refs'][number], prot: ProtectionSet): boolean {
  const key = fileKey(row.lang, ref.key, ref.component);
  if (prot.files.has(key)) return true;
  const keys = prot.scoped.get(key);
  if (!keys) return false;
  // The row key is a resolved URL; 'audio' normalizes any URL to pathname + search.
  return keys.has(scopedFileKey(row.lang, 'audio', row.key));
}

function rowProtected(row: LedgerRow, prot: ProtectionSet): boolean {
  return row.refs.some(ref => refProtected(row, ref, prot));
}

function noneOfReleases(row: LedgerRow, pins: LangPins | undefined): boolean {
  const retained = pins?.retained;
  const staging = pins?.staging;
  const discovered = pins?.discovered;
  return row.refs.every(
    ref => ref.key !== retained && ref.key !== staging && ref.key !== discovered,
  );
}

function noneOfAudioReleases(
  row: LedgerRow,
  releases: { retained?: string; staging?: string } | undefined,
): boolean {
  return row.refs.every(
    ref => ref.key !== releases?.retained && ref.key !== releases?.staging,
  );
}

function compareClass5(a: IndexedRow, b: IndexedRow): number {
  const ag = a.row.group;
  const bg = b.row.group;

  if (ag === undefined && bg !== undefined) return -1;
  if (ag !== undefined && bg === undefined) return 1;
  if (ag !== undefined && bg !== undefined && ag !== bg) {
    return ag < bg ? 1 : -1;
  }
  if (a.row.lastUsed !== b.row.lastUsed) {
    return a.row.lastUsed - b.row.lastUsed;
  }
  return a.index - b.index;
}

export function evictionPlan(state: EvictionState): EvictionAction[] {
  const prot = protectedSet(
    state.pins,
    state.records,
    state.reservations,
    state.generations,
    state.targets ?? [],
  );
  const actions: EvictionAction[] = [];
  const taken = new Set<string>();
  const indexed = state.rows.map((row, index) => ({ row, index }));

  const class1 = indexed
    .filter(
      ({ row }) =>
        row.layer === 'content' &&
        row.refs.length > 0 &&
        !rowProtected(row, prot) &&
        noneOfReleases(row, state.pins.get(row.lang)),
    )
    .sort((a, b) => a.row.lastUsed - b.row.lastUsed || a.index - b.index);

  for (const { row } of class1) {
    if (taken.has(row.key)) continue;
    taken.add(row.key);
    actions.push({
      cls: 1,
      kind: 'entry',
      layer: row.layer,
      lang: row.lang,
      cache: contentCache(row.lang),
      url: row.key,
      bytes: row.bytes,
    });
  }

  const sentenceLangs = Array.from(state.sentences.keys()).sort();

  for (const lang of sentenceLangs) {
    const sentenceState = state.sentences.get(lang);
    if (!sentenceState) continue;
    const plan = sentencePrunePlan(
      lang,
      {
        ...sentenceState,
        protectedRoots: prot.roots.get(lang) ?? new Set<string>(),
      },
      2,
    );
    if (plan) {
      actions.push({
        cls: 2,
        kind: 'prune',
        lang,
        keepRoots: plan.keepRoots,
        dropActive: plan.dropActive,
      });
    }
  }

  const class2Audio = indexed
    .filter(
      ({ row }) =>
        row.layer === 'audio' &&
        !taken.has(row.key) &&
        !rowProtected(row, prot) &&
        noneOfAudioReleases(row, state.audioReleases.get(row.lang)),
    )
    .sort((a, b) => a.row.lastUsed - b.row.lastUsed || a.index - b.index);

  for (const { row } of class2Audio) {
    if (taken.has(row.key)) continue;
    taken.add(row.key);
    actions.push({
      cls: 2,
      kind: 'audio-entry',
      lang: row.lang,
      url: row.key,
      bytes: row.bytes,
    });
  }

  const shellGroups = new Map<string, { bytes: number }>();
  for (const { row } of indexed) {
    if (row.layer !== 'shell') continue;
    const generation = row.group ?? row.key;
    if (prot.shell.has(generation)) continue;
    const aggregate = shellGroups.get(generation) ?? { bytes: 0 };
    aggregate.bytes += row.bytes;
    shellGroups.set(generation, aggregate);
  }

  for (const [generation, aggregate] of shellGroups) {
    actions.push({
      cls: 3,
      kind: 'shell',
      generation,
      cache: shellCache(generation),
      bytes: aggregate.bytes,
    });
  }

  const class4 = indexed
    .filter(
      ({ row }) =>
        row.layer === 'reader' &&
        !taken.has(row.key) &&
        !rowProtected(row, prot),
    )
    .sort((a, b) => a.row.lastUsed - b.row.lastUsed || a.index - b.index);

  for (const { row } of class4) {
    if (taken.has(row.key)) continue;
    taken.add(row.key);
    actions.push({
      cls: 4,
      kind: 'entry',
      layer: row.layer,
      lang: row.lang,
      cache: READER_CACHE,
      url: row.key,
      bytes: row.bytes,
    });
  }

  const class5 = indexed
    .filter(
      ({ row }) =>
        (row.layer === 'content' ||
          row.layer === 'document' ||
          row.layer === 'audio') &&
        !taken.has(row.key) &&
        !rowProtected(row, prot),
    )
    .sort(compareClass5);

  for (const { row } of class5) {
    if (taken.has(row.key)) continue;
    taken.add(row.key);
    if (row.layer === 'audio') {
      actions.push({
        cls: 5,
        kind: 'audio-entry',
        lang: row.lang,
        url: row.key,
        bytes: row.bytes,
      });
    } else {
      actions.push({
        cls: 5,
        kind: 'entry',
        layer: row.layer,
        lang: row.lang,
        cache: row.layer === 'document' ? NAV_CACHE : contentCache(row.lang),
        url: row.key,
        bytes: row.bytes,
      });
    }
  }

  for (const lang of sentenceLangs) {
    const sentenceState = state.sentences.get(lang);
    if (!sentenceState) continue;
    const plan = sentencePrunePlan(
      lang,
      {
        ...sentenceState,
        protectedRoots: prot.roots.get(lang) ?? new Set<string>(),
      },
      6,
    );
    if (plan) {
      actions.push({
        cls: 6,
        kind: 'prune',
        lang,
        keepRoots: plan.keepRoots,
        dropActive: plan.dropActive,
      });
    }
  }

  return actions;
}

export interface EnforceDeps {
  quota: Pick<QuotaPort, 'estimate'>;
  capShare: () => Promise<number>;
  readState: () => Promise<EvictionState>;
  cache: Pick<CachePort, 'deleteEntry' | 'delete'>;
  audioEvict: (url: string) => Promise<boolean>;
  mirror: Pick<SentenceMirrorPort, 'prune'>;
  dropRow?: (key: string) => Promise<void>;
  /** Re-reads protection before each delete. A file action reads one language's pins. */
  recheck?: {
    protection(
      lang?: string,
    ): Promise<Pick<EvictionState, 'pins' | 'records' | 'reservations' | 'generations' | 'targets'>>;
    row(key: string): Promise<LedgerRow | undefined>;
    /** The file just deleted had become protected: mark its record and start the refetch. */
    repair(ref: { lang: string; release: string; component: string }, url: string): Promise<void>;
  };
}

/** A delete under way can't be recalled, so a record that came to need the file is repaired. */
async function refsNowNeeding(
  action: { lang: string; url: string },
  state: EvictionState,
  recheck: NonNullable<EnforceDeps['recheck']>,
): Promise<LedgerRow['refs']> {
  try {
    const row = (await recheck.row(action.url)) ?? state.rows.find(item => item.key === action.url);
    if (!row) return [];
    const fresh = await recheck.protection(action.lang);
    const prot = protectedSet(
      fresh.pins,
      fresh.records,
      fresh.reservations,
      fresh.generations,
      fresh.targets ?? [],
    );
    return row.refs.filter(ref => refProtected(row, ref, prot));
  } catch {
    // The page-start health check finds a protected record's missing file.
    return [];
  }
}

async function repairRefs(
  action: { lang: string; url: string },
  refs: LedgerRow['refs'],
  recheck: EnforceDeps['recheck'],
): Promise<void> {
  for (const ref of refs) {
    await recheck?.repair({ lang: action.lang, release: ref.key, component: ref.component }, action.url);
  }
}

async function nowProtected(
  action: EvictionAction,
  state: EvictionState,
  recheck: NonNullable<EnforceDeps['recheck']>,
): Promise<boolean> {
  // The bridge's prune re-reads protected roots itself and refuses.
  if (action.kind === 'prune') return false;
  const fresh = await recheck.protection(action.kind === 'shell' ? undefined : action.lang);
  const prot = protectedSet(
    fresh.pins,
    fresh.records,
    fresh.reservations,
    fresh.generations,
    fresh.targets ?? [],
  );
  if (action.kind === 'shell') return prot.shell.has(action.generation);
  const row = (await recheck.row(action.url)) ?? state.rows.find(item => item.key === action.url);
  return row !== undefined && rowProtected(row, prot);
}

async function executeAction(
  action: EvictionAction,
  state: EvictionState,
  deps: EnforceDeps,
  dropRow: (key: string) => Promise<void>,
): Promise<void> {
  switch (action.kind) {
    case 'entry':
    case 'audio-entry': {
      if (action.kind === 'entry') await deps.cache.deleteEntry(action.cache, action.url);
      else await deps.audioEvict(action.url);
      const refs = deps.recheck ? await refsNowNeeding(action, state, deps.recheck) : [];
      try {
        await dropRow(action.url);
      } finally {
        await repairRefs(action, refs, deps.recheck);
      }
      break;
    }
    case 'shell': {
      await deps.cache.delete(action.cache);
      const keys = state.rows
        .filter(row => row.layer === 'shell' && (row.group ?? row.key) === action.generation)
        .map(row => row.key);
      for (const key of keys) {
        await dropRow(key);
      }
      break;
    }
    case 'prune':
      await deps.mirror.prune(action.lang, {
        keepRoots: action.keepRoots,
        dropActive: action.dropActive,
      });
      break;
  }
}

async function enforceCapOnce(
  deps: EnforceDeps,
): Promise<{ actions: EvictionAction[]; overLimit: boolean; failures: number }> {
  const estimate = await deps.quota.estimate();
  if (!estimate) {
    return { actions: [], overLimit: false, failures: 0 };
  }

  const cap = capBytes(estimate.quota, await deps.capShare());
  if (estimate.usage < cap) {
    return { actions: [], overLimit: false, failures: 0 };
  }

  const state = await deps.readState();
  const plan = evictionPlan(state);
  const dropRow = deps.dropRow ?? dropLedgerRow;
  const actions: EvictionAction[] = [];
  let failures = 0;
  let latestUsage = estimate.usage;
  let stopped = false;

  for (const action of plan) {
    try {
      if (deps.recheck && (await nowProtected(action, state, deps.recheck))) continue;
      await executeAction(action, state, deps, dropRow);
    } catch {
      failures += 1;
    }
    actions.push(action);

    const next = await deps.quota.estimate();
    if (next) {
      latestUsage = next.usage;
      if (next.usage < cap) {
        stopped = true;
        break;
      }
    }
  }

  return {
    actions,
    overLimit: stopped ? false : latestUsage >= cap,
    failures,
  };
}

let inFlight:
  | Promise<{ actions: EvictionAction[]; overLimit: boolean; failures: number }>
  | undefined;

export function enforceCap(
  deps: EnforceDeps,
): Promise<{ actions: EvictionAction[]; overLimit: boolean; failures: number }> {
  if (inFlight) {
    return inFlight;
  }

  const running = (async () => {
    try {
      return await enforceCapOnce(deps);
    } finally {
      inFlight = undefined;
    }
  })();

  inFlight = running;
  return running;
}

export function listenCapPressure(o: {
  target?: {
    addEventListener(t: 'message', cb: (e: { data?: unknown }) => void): void;
    removeEventListener(t: 'message', cb: (e: { data?: unknown }) => void): void;
  };
  guard?: { onCapPressure(cb: () => void): () => void };
  idle: IdlePort;
  run: () => Promise<unknown>;
}): () => void {
  let pending: number | undefined;
  let disposed = false;

  const schedule = (): void => {
    if (disposed || pending !== undefined) return;
    pending = o.idle.request(
      () => {
        pending = undefined;
        if (disposed) return;
        try {
          const result = o.run();
          if (result && typeof (result as Promise<unknown>).catch === 'function') {
            void (result as Promise<unknown>).catch(() => undefined);
          }
        } catch {
          // A failed cleanup run must not break the listener.
        }
      },
      { timeoutMs: 5000 },
    );
  };

  const onMessage = (e: { data?: unknown }): void => {
    const data = e.data;
    if (
      typeof data === 'object' &&
      data !== null &&
      (data as { type?: unknown }).type === 'polku-cap-pressure'
    ) {
      schedule();
    }
  };

  if (o.target) {
    o.target.addEventListener('message', onMessage);
  }
  const unsubscribeGuard = o.guard?.onCapPressure(schedule);

  return () => {
    disposed = true;
    if (o.target) {
      o.target.removeEventListener('message', onMessage);
    }
    unsubscribeGuard?.();
    if (pending !== undefined) {
      o.idle.cancel(pending);
      pending = undefined;
    }
  };
}
