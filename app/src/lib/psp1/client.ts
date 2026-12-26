import { type Psp1Store, type StoredEntry } from "./store";
import { readerUpgradeSweep, type SweepReport } from "./readerUpgrade";
import { catchUp, type CatchUpReport } from "./catchup";
import { pushScope, type PushState } from "./pushResults";
import { capsFor, type SendReport } from "./outboxSend";
import type { OutboxScope } from "./outbox";
import { sortOrder } from "./order";
import { decryptBody, type Envelope } from "./envelope";
import { TEST_CIPHERS, type CipherRegistry } from "./ciphers";
import type { Backend } from "./backend";
import type { Reader } from "./incoming";
import { replayScheduler, type ReplayCache } from "../scheduler";
import type { ReviewEvent, MarkKnownEvent, MarkUnknownEvent } from "../events";
import type { AlreadyKnownScheduling } from "../settings";

export type ReplayOptions = {
  lang: string;
  epoch: string;
  alreadyKnownScheduling: AlreadyKnownScheduling;
  dropLegacyKeys?: boolean;
  ciphers?: CipherRegistry;
};

export type ReplayInputs = {
  ids: string[];
  reviews: ReviewEvent[];
  markKnown: MarkKnownEvent[];
  markUnknown: MarkUnknownEvent[];
};

export async function replayInputs(
  store: Psp1Store,
  ctx: string,
  ciphers: CipherRegistry = TEST_CIPHERS,
): Promise<ReplayInputs> {
  const records = (await store.records()).filter(
    (e: StoredEntry) =>
      e.ctx === ctx && e.ch === "events" && e.state === "validated_replay",
  );
  const list = records.map((e: StoredEntry) => JSON.parse(e.raw) as Envelope);
  const ordered = sortOrder(list.map((rec) => ({ rec, identity: "" })));
  const out: ReplayInputs = {
    ids: [],
    reviews: [],
    markKnown: [],
    markUnknown: [],
  };

  for (const { rec } of ordered) {
    out.ids.push(rec.id);
    const d = decryptBody(rec, ciphers);
    if (!d.ok) {
      throw new Error("validated record does not decrypt: " + rec.id);
    }
    const payload = JSON.parse(new TextDecoder().decode(d.payload));
    if (rec.kind === "review") {
      out.reviews.push(payload as ReviewEvent);
    } else if (rec.kind === "mark_known") {
      out.markKnown.push(payload as MarkKnownEvent);
    } else if (rec.kind === "mark_unknown") {
      out.markUnknown.push(payload as MarkUnknownEvent);
    }
  }

  return out;
}

export async function rebuild(
  store: Psp1Store,
  ctx: string,
  opts: ReplayOptions,
): Promise<ReplayCache> {
  const i = await replayInputs(store, ctx, opts.ciphers);
  return replayScheduler(
    i.reviews,
    i.markKnown,
    i.markUnknown,
    opts.lang,
    opts.epoch,
    opts.alreadyKnownScheduling,
    opts.dropLegacyKeys ?? false,
  );
}

function sortedEntries<V>(m: Map<string, V>): [string, V][] {
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export function serializeReplay(c: ReplayCache): string {
  return JSON.stringify({
    states: sortedEntries(c.states),
    learningSteps: sortedEntries(c.learningSteps),
    lastKeys: sortedEntries(c.lastKeys),
    lastInstants: sortedEntries(c.lastInstants),
    clozeStates: sortedEntries(c.clozeStates),
    clozeLastKeys: sortedEntries(c.clozeLastKeys),
    clozeLastInstants: sortedEntries(c.clozeLastInstants),
    epoch: c.epoch,
  }) as string;
}

export async function fingerprint(store: Psp1Store): Promise<string> {
  const records = (await store.records())
    .map((e: StoredEntry): [string, string, string] => [e.key, e.state, e.stamp])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const losts = (await store.losts()).length;
  const raws = (await store.raws()).length;
  return JSON.stringify([records, losts, raws]) as string;
}

export type ClientOptions = {
  nowMs: () => number;
  limit?: number;
  onInvalidate?: () => void;
};

export type SyncReport = {
  pull: CatchUpReport;
  push: (SendReport & PushState) | null;
  changed: boolean;
};

export class Psp1Client {
  private startPromise: Promise<SweepReport> | null = null;

  readonly store: Psp1Store;
  readonly backend: Backend;
  readonly reader: Reader;
  readonly opts: ClientOptions;
  constructor(
    store: Psp1Store,
    backend: Backend,
    reader: Reader,
    opts: ClientOptions,
  ) {
    this.store = store;
    this.backend = backend;
    this.reader = reader;
    this.opts = opts;
  }

  async sync(scope: OutboxScope): Promise<SyncReport> {
    const before = await fingerprint(this.store);
    const pull = await catchUp(
      this.store,
      this.backend,
      { ctx: scope.ctx, ch: scope.ch },
      this.reader,
      { limit: this.opts.limit ?? 1000 },
    );

    let push: (SendReport & PushState) | null;
    if (pull.status === "stopped") {
      push = null;
    } else {
      push = await pushScope(
        this.store,
        this.backend,
        scope,
        this.reader,
        { nowMs: this.opts.nowMs(), caps: capsFor(scope.ch) },
      );
    }

    const changed = (await fingerprint(this.store)) !== before;
    if (changed) {
      this.opts.onInvalidate?.();
    }

    return { pull, push, changed };
  }

  start(opts?: { crashAfter?: number }): Promise<SweepReport> {
    let promise = this.startPromise;
    if (promise === null) {
      promise = readerUpgradeSweep(this.store, this.reader, opts)
        .then((report) => {
          if (report.committed > 0) {
            this.opts.onInvalidate?.();
          }
          return report;
        })
        .catch((err) => {
          this.startPromise = null;
          throw err;
        });
      this.startPromise = promise;
    }
    return promise;
  }

  async rebuild(ctx: string, opts: ReplayOptions): Promise<ReplayCache> {
    await this.start();
    return rebuild(this.store, ctx, opts);
  }
}
