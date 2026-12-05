import type { CapGuard } from '@/lib/offline/capGuard';
import type { ComponentRecord } from '@/lib/offline/offlineDb';

export const SENTENCE_FOREGROUND_ROW_MAX = 256 * 1024 * 1024;
export const SENTENCE_WARM_ESTIMATE_BYTES_PER_CARD = 256 * 1024;

export interface SentenceBridgeDeps {
  send<T>(message: Record<string, unknown>): Promise<T>;
  guard(): Promise<Pick<CapGuard, 'admitWrite' | 'noteWritten'>>;
  now(): number;
}

interface AccountingMessage {
  type: 'polku-sentence-accounting';
  lang: string;
  root: string;
  run: number;
  deltaBytes: number;
  deltaObjects: number;
  writtenBytes: number;
  complete: boolean;
}

interface ForegroundMessage {
  type: 'polku-sentence-foreground';
  lang: string;
  bytes: number;
}

type ParsedMessage = AccountingMessage | ForegroundMessage;

type AccountingListener = (event: {
  lang: string;
  root: string;
  deltaBytes: number;
  deltaObjects: number;
  complete: boolean;
}) => void;

function isUnknownReservation(error: unknown): boolean {
  return error instanceof Error && error.message.includes('Unknown reservation');
}

function parseMessage(message: unknown): ParsedMessage | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const value = message as Record<string, unknown>;

  if (value.type === 'polku-sentence-accounting') {
    if (
      typeof value.lang !== 'string' ||
      typeof value.root !== 'string' ||
      typeof value.run !== 'number' || !Number.isFinite(value.run) ||
      typeof value.deltaBytes !== 'number' || !Number.isFinite(value.deltaBytes) ||
      typeof value.deltaObjects !== 'number' || !Number.isFinite(value.deltaObjects) ||
      typeof value.writtenBytes !== 'number' || !Number.isFinite(value.writtenBytes) ||
      typeof value.complete !== 'boolean'
    ) return undefined;
    return {
      type: 'polku-sentence-accounting',
      lang: value.lang,
      root: value.root,
      run: value.run,
      deltaBytes: value.deltaBytes,
      deltaObjects: value.deltaObjects,
      writtenBytes: value.writtenBytes,
      complete: value.complete,
    };
  }

  if (value.type === 'polku-sentence-foreground') {
    if (
      typeof value.lang !== 'string' ||
      typeof value.bytes !== 'number' || !Number.isFinite(value.bytes)
    ) return undefined;
    return { type: 'polku-sentence-foreground', lang: value.lang, bytes: value.bytes };
  }

  return undefined;
}

const PRUNE_ROOTS_TIMEOUT_MS = 10000;

/** A worker that never replies must not hold the cap cleanup's pass open. */
function withinRootsLimit<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('prune-roots-timeout')), PRUNE_ROOTS_TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createSentenceBridge(deps: Partial<SentenceBridgeDeps> = {}): {
  start(lang: string): Promise<void>;
  pause(lang: string, reason: 'user' | 'cap' | 'network' | 'system'): void;
  resume(lang: string): Promise<void>;
  warmCards(lang: string, cardIds: string[]): Promise<{ stored: number; bytes: number }>;
  prune(lang: string, o: { keepRoots: string[]; dropActive: boolean }): Promise<{ freedBytes: number; objects: number }>;
  roots(lang: string): Promise<{ active?: string; complete: string[] }>;
  onAccounting(cb: (event: { lang: string; root: string; deltaBytes: number; deltaObjects: number; complete: boolean }) => void): () => void;
  settled(): Promise<void>;
  quiesce(): Promise<void>;
  handle(message: unknown): Promise<void>;
} {
  const enabled = new Set<string>();
  const totals = new Map<string, { run: number; bytes: number; objects: number }>();
  const listeners = new Set<AccountingListener>();
  let chain: Promise<void> = Promise.resolve();
  let sentenceStorage: Promise<typeof import('./sentenceStorage')> | undefined;
  let guardPromise: Promise<Pick<CapGuard, 'admitWrite' | 'noteWritten'>> | undefined;

  const now = (): number => deps.now ? deps.now() : Date.now();

  const send = <T>(message: Record<string, unknown>): Promise<T> => {
    if (deps.send) return deps.send<T>(message);
    sentenceStorage ??= import('./sentenceStorage');
    return sentenceStorage.then(module => module.sendSentenceWorker<T>(message));
  };

  const getGuard = (): Promise<Pick<CapGuard, 'admitWrite' | 'noteWritten'>> => {
    if (deps.guard) return deps.guard();
    guardPromise ??= import('@/lib/offline/capGuard').then(({ createCapGuard }) =>
      Promise.resolve(createCapGuard()),
    );
    return guardPromise;
  };

  const handleAccounting = async (message: AccountingMessage): Promise<void> => {
    const totalKey = `${message.lang}\u0000${message.root}`;
    let total = totals.get(totalKey);
    if (!total || total.run !== message.run) {
      total = { run: message.run, bytes: 0, objects: 0 };
      totals.set(totalKey, total);
    }
    total.bytes += message.deltaBytes;
    total.objects += message.deltaObjects;

    const rowKey = `sentences:${message.lang}:${message.root}`;
    const { offlineDb } = await import('@/lib/offline/offlineDb');
    const db = await offlineDb();
    const existingRow = await db.get('ledger', rowKey) as { bytes?: number } | undefined;
    const existingBytes = typeof existingRow?.bytes === 'number' ? existingRow.bytes : 0;
    const { recordAggregate } = await import('@/lib/offline/ledger');
    await recordAggregate(message.lang, message.root, Math.max(existingBytes, total.bytes), now());

    let record: ComponentRecord | undefined;
    let refused = false;
    if (message.writtenBytes > 0) {
      const { getRecord } = await import('@/lib/offline/componentRecords');
      record = await getRecord(message.lang, `sentences:${message.root}`, 'sentences');
      const guard = await getGuard();
      try {
        const opts = record?.reservationId ? { reservationId: record.reservationId } : {};
        const result = await guard.admitWrite('sentence-mirror', message.writtenBytes, opts);
        refused = !result.ok;
      } catch (error) {
        if (isUnknownReservation(error)) {
          try {
            const result = await guard.admitWrite('sentence-mirror', message.writtenBytes, {});
            refused = !result.ok;
          } catch {
            refused = true;
          }
        } else {
          refused = true;
        }
      }
    }

    if (refused && !message.complete) {
      await send({
        type: 'polku-sentence-control',
        action: 'pause',
        language: message.lang,
        reason: 'cap',
      }).catch(() => undefined);
      const tx = db.transaction('components', 'readwrite');
      const done = tx.done;
      void done.catch(() => undefined);
      try {
        const store = tx.objectStore('components');
        const key = `sentences:${message.root}`;
        const current = await store.get([message.lang, key, 'sentences']) as ComponentRecord | undefined;
        if (current && current.state !== 'paused') {
          await store.put({ ...current, state: 'paused', updatedAt: now() });
        }
        await done;
      } catch (error) {
        try { tx.abort(); } catch { /* the transaction already finished */ }
        await done.catch(() => undefined);
        throw error;
      }
    }

    if (message.complete) {
      const tx = db.transaction('components', 'readwrite');
      const done = tx.done;
      void done.catch(() => undefined);
      let old: ComponentRecord | undefined;
      try {
        const store = tx.objectStore('components');
        const key = `sentences:${message.root}`;
        old = await store.get([message.lang, key, 'sentences']) as ComponentRecord | undefined;
        const next: ComponentRecord = {
          lang: message.lang,
          key,
          component: 'sentences',
          purpose: old?.purpose ?? 'download',
          state: 'done',
          filesDone: total.objects,
          filesTotal: total.objects,
          updatedAt: now(),
        };
        await store.put(next);

        if (enabled.has(message.lang)) {
          let cursor = await store.openCursor();
          while (cursor) {
            const value = cursor.value as ComponentRecord;
            if (
              value.lang === message.lang &&
              value.component === 'sentences' &&
              value.state === 'done' &&
              value.key.startsWith('sentences:') &&
              value.key !== key
            ) {
              await cursor.update({ ...value, state: 'superseded', updatedAt: now() });
            }
            cursor = await cursor.continue();
          }
        }
        await done;
      } catch (error) {
        try { tx.abort(); } catch { /* the transaction already finished */ }
        await done.catch(() => undefined);
        throw error;
      }

      if (old?.reservationId) {
        const { releaseReservation } = await import('@/lib/offline/ledger');
        await releaseReservation(old.reservationId).catch(() => undefined);
      }
    }

    for (const listener of [...listeners]) {
      try {
        listener({
          lang: message.lang,
          root: message.root,
          deltaBytes: message.deltaBytes,
          deltaObjects: message.deltaObjects,
          complete: message.complete,
        });
      } catch {
        // A listener never breaks accounting.
      }
    }
  };

  const handleForeground = async (message: ForegroundMessage): Promise<void> => {
    const key = `sentence-foreground:${message.lang}`;
    const { offlineDb } = await import('@/lib/offline/offlineDb');
    const db = await offlineDb();
    const existing = await db.get('ledger', key) as { bytes?: number } | undefined;
    const existingBytes = typeof existing?.bytes === 'number' ? existing.bytes : 0;
    const bytes = Math.min(existingBytes + message.bytes, SENTENCE_FOREGROUND_ROW_MAX);
    const guard = await getGuard();
    await guard.noteWritten('sentence-foreground', key, bytes, [], { lang: message.lang });
  };

  return {
    async start(lang: string): Promise<void> {
      enabled.add(lang);
      await send({ type: 'polku-sentence-control', action: 'resume', language: lang });
      await send({ type: 'mirror', language: lang, defer: false });
    },

    pause(lang: string, reason: 'user' | 'cap' | 'network' | 'system'): void {
      if (reason !== 'user') enabled.delete(lang);
      void send({
        type: 'polku-sentence-control',
        action: 'pause',
        language: lang,
        reason,
      }).catch(() => undefined);
    },

    async resume(lang: string): Promise<void> {
      enabled.add(lang);
      await send({ type: 'polku-sentence-control', action: 'resume', language: lang });
      await send({ type: 'mirror', language: lang, defer: false });
    },

    async warmCards(lang: string, cardIds: string[]): Promise<{ stored: number; bytes: number }> {
      if (cardIds.length === 0) return { stored: 0, bytes: 0 };
      let guard: Pick<CapGuard, 'admitWrite' | 'noteWritten'>;
      try {
        guard = await getGuard();
        const admitted = await guard.admitWrite('sentence-warm', cardIds.length * SENTENCE_WARM_ESTIMATE_BYTES_PER_CARD);
        if (!admitted.ok) return { stored: 0, bytes: 0 };
      } catch {
        return { stored: 0, bytes: 0 };
      }
      const result = await send<{ stored: number; bytes: number }>({
        type: 'polku-sentence-warm',
        language: lang,
        cardIds,
      });
      if (result.bytes > 0) {
        try {
          const { offlineDb } = await import('@/lib/offline/offlineDb');
          const db = await offlineDb();
          const key = `sentence-warm:${lang}`;
          const existing = await db.get('ledger', key) as { bytes?: number } | undefined;
          const existingBytes = typeof existing?.bytes === 'number' ? existing.bytes : 0;
          await guard.noteWritten('sentence-warm', key, existingBytes + result.bytes, [], { lang });
        } catch {
          // The bytes are stored already; the next enforcement corrects the row.
        }
      }
      return result;
    },

    async prune(lang: string, o: { keepRoots: string[]; dropActive: boolean }): Promise<{ freedBytes: number; objects: number }> {
      const activeRoot = o.dropActive ? undefined : (await withinRootsLimit(send<{ active?: string; complete: string[] }>({
        type: 'polku-sentence-roots',
        language: lang,
      }))).active;
      // Read last: a root protected during the wait above must refuse this prune.
      const { offlineDb } = await import('@/lib/offline/offlineDb');
      const db = await offlineDb();
      const records = await db.getAll('components');
      const reservations = await db.getAll('reservations');
      const { protectedRoots } = await import('@/lib/offline/componentRecords');
      for (const root of protectedRoots(lang, records, reservations)) {
        if (!o.keepRoots.includes(root)) throw new Error('prune-protected');
      }
      const result = await send<{ freedBytes: number; objects: number }>({
        type: 'polku-sentence-prune',
        language: lang,
        keepRoots: o.keepRoots,
        dropActive: o.dropActive,
      });
      try {
        const keep = new Set(o.keepRoots);
        const tx = db.transaction('ledger', 'readwrite');
        const done = tx.done;
        void done.catch(() => undefined);
        try {
          const prefix = `sentences:${lang}:`;
          const rows = await tx.store.getAll();
          for (const row of rows) {
            if (row.lang === lang && typeof row.key === 'string' && row.key.startsWith(prefix)) {
              const root = row.key.slice(prefix.length);
              if (!keep.has(root) && !(!o.dropActive && root === activeRoot)) await tx.store.delete(row.key);
            }
          }
          if (o.dropActive) await tx.store.delete(`sentence-warm:${lang}`);
          await done;
        } catch (error) {
          try { tx.abort(); } catch { /* the transaction already finished */ }
          await done.catch(() => undefined);
          throw error;
        }
      } catch {
        // The sentence data is already gone; the next enforcement corrects the sum.
      }
      return result;
    },

    async roots(lang: string): Promise<{ active?: string; complete: string[] }> {
      return send<{ active?: string; complete: string[] }>({
        type: 'polku-sentence-roots',
        language: lang,
      });
    },

    onAccounting(cb: (event: { lang: string; root: string; deltaBytes: number; deltaObjects: number; complete: boolean }) => void): () => void {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },

    settled(): Promise<void> {
      return chain.then(() => undefined, () => undefined);
    },

    async quiesce(): Promise<void> {
      try {
        await send({ type: 'polku-sentence-control', action: 'quiesce' });
      } catch {
        // A dead worker cannot be quiesced; shutdown must not hang.
      }
      await chain.then(() => undefined, () => undefined);
    },

    handle(message: unknown): Promise<void> {
      const parsed = parseMessage(message);
      if (!parsed) return Promise.resolve();
      chain = chain
        .then(() => parsed.type === 'polku-sentence-accounting' ? handleAccounting(parsed) : handleForeground(parsed))
        .catch(() => undefined);
      return chain;
    },
  };
}

export const sentenceBridge = createSentenceBridge();

export function handleSentenceAccounting(message: unknown): Promise<void> {
  return sentenceBridge.handle(message);
}
