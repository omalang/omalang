export const ACCOUNTING_BATCH_OBJECTS = 250;
export const ACCOUNTING_BATCH_MS = 2000;

export interface AccountingMessage {
  type: 'polku-sentence-accounting';
  lang: string;
  root: string;
  run: number;
  deltaBytes: number;
  deltaObjects: number;
  writtenBytes: number;
  complete: boolean;
}

export interface ForegroundMessage {
  type: 'polku-sentence-foreground';
  lang: string;
  bytes: number;
}

export interface AccountingBatchDeps {
  post(message: AccountingMessage | ForegroundMessage): void;
  setTimer(cb: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export function createAccountingBatch(deps: AccountingBatchDeps): {
  beginRun(lang: string, root: string): void;
  object(sha: string, bytes: number, reused: boolean, context: { language: string; mirror: boolean }): void;
  completeRun(lang: string, root: string): void;
  endRun(): void;
} {
  interface Run {
    lang: string;
    root: string;
    run: number;
    deltaBytes: number;
    deltaObjects: number;
    writtenBytes: number;
    seen: Set<string>;
  }

  let active: Run | undefined;
  let runSeq = 0;
  let timer: unknown | undefined;
  const foreground = new Map<string, number>();

  const clearTimer = (): void => {
    if (timer !== undefined) {
      deps.clearTimer(timer);
      timer = undefined;
    }
  };

  const postAccounting = (complete: boolean, force: boolean): void => {
    if (!active) return;
    const hasDelta = active.deltaBytes > 0 || active.deltaObjects > 0 || active.writtenBytes > 0;
    if (!force && !hasDelta) return;
    deps.post({
      type: 'polku-sentence-accounting',
      lang: active.lang,
      root: active.root,
      run: active.run,
      deltaBytes: active.deltaBytes,
      deltaObjects: active.deltaObjects,
      writtenBytes: active.writtenBytes,
      complete,
    });
  };

  const postForeground = (): void => {
    for (const [lang, bytes] of foreground) {
      if (bytes > 0) deps.post({ type: 'polku-sentence-foreground', lang, bytes });
    }
    foreground.clear();
  };

  const flush = (complete: boolean, close: boolean, force = false): void => {
    clearTimer();
    postAccounting(complete, force);
    postForeground();
    if (active) {
      if (close) {
        active = undefined;
      } else {
        active.deltaBytes = 0;
        active.deltaObjects = 0;
        active.writtenBytes = 0;
      }
    }
  };

  const schedule = (): void => {
    if (timer === undefined) {
      timer = deps.setTimer(() => {
        timer = undefined;
        flush(false, false, false);
      }, ACCOUNTING_BATCH_MS);
    }
  };

  return {
    beginRun(lang: string, root: string): void {
      flush(false, true, false);
      runSeq++;
      active = {
        lang,
        root,
        run: runSeq,
        deltaBytes: 0,
        deltaObjects: 0,
        writtenBytes: 0,
        seen: new Set<string>(),
      };
    },

    object(sha: string, bytes: number, reused: boolean, context: { language: string; mirror: boolean }): void {
      if (context.mirror) {
        if (!active || active.lang !== context.language) return;
        if (active.seen.has(sha)) return;
        active.seen.add(sha);
        active.deltaBytes += bytes;
        active.deltaObjects += 1;
        if (!reused) active.writtenBytes += bytes;
        schedule();
        if (active.deltaObjects >= ACCOUNTING_BATCH_OBJECTS) flush(false, false, false);
        return;
      }

      if (reused) return;
      foreground.set(context.language, (foreground.get(context.language) ?? 0) + bytes);
      schedule();
    },

    completeRun(lang: string, root: string): void {
      if (!active || active.lang !== lang || active.root !== root) return;
      flush(true, true, true);
    },

    endRun(): void {
      flush(false, true, false);
    },
  };
}
