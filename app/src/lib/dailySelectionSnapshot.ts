import {
  loadEventLog,
  refreshEventLog,
  type AttemptEvent,
  type EventLogSnapshot,
} from "./events";
import {
  getDerivationRevision,
  invalidate,
  progressEpoch,
} from "./scheduler";
import type { DailySelectionSnapshot } from "./sessionDailyCheckpointRuntime";

export interface DailySelectionBinding {
  readonly language: string;
  /** Exact immutable-by-contract log used by every derivation in this launch. */
  readonly eventLog: EventLogSnapshot;
  readonly derivationRevision: number;
  readonly selectionSnapshot: DailySelectionSnapshot;
  readonly attempts: readonly AttemptEvent[];
}

export interface DailySelectionBoundaryDependencies {
  invalidate: () => void;
  getDerivationRevision: () => number;
  loadEventLog: () => Promise<EventLogSnapshot>;
  refreshEventLog: () => Promise<EventLogSnapshot>;
  progressEpoch: (language: string) => Promise<string>;
}

const defaultDependencies: DailySelectionBoundaryDependencies = {
  invalidate,
  getDerivationRevision,
  loadEventLog,
  refreshEventLog,
  progressEpoch,
};

export class DailySelectionChangedError extends Error {
  constructor() {
    super("Your progress kept changing while the session was prepared. Return Home and start again.");
    this.name = "DailySelectionChangedError";
  }
}

export function forkDailySelectionBinding(
  binding: DailySelectionBinding,
): DailySelectionBinding {
  return {
    ...binding,
    selectionSnapshot: {
      events: [...binding.selectionSnapshot.events],
      resetBaseline: binding.selectionSnapshot.resetBaseline,
    },
    attempts: [...binding.attempts],
  };
}

export function requireDailySelectionRevision(
  binding: DailySelectionBinding,
  revision: number,
): void {
  if (revision !== binding.derivationRevision) {
    throw new DailySelectionChangedError();
  }
}

export async function isDailySelectionCurrent(
  binding: DailySelectionBinding,
  dependencies: DailySelectionBoundaryDependencies = defaultDependencies,
): Promise<boolean> {
  if (dependencies.getDerivationRevision() !== binding.derivationRevision) return false;
  const currentLog = await dependencies.loadEventLog();
  if (currentLog !== binding.eventLog) return false;
  const resetBaseline = await dependencies.progressEpoch(binding.language);
  return resetBaseline === binding.selectionSnapshot.resetBaseline &&
    dependencies.getDerivationRevision() === binding.derivationRevision &&
    await dependencies.loadEventLog() === binding.eventLog;
}

/**
 * Prepare every launch alternative against one fresh scheduler/event snapshot.
 * A concurrent Known, review, report, reset, or cache invalidation discards the
 * whole derivation and retries it; no partially derived plan escapes.
 */
export async function deriveStableDailySelection<T>(
  language: string,
  derive: (binding: DailySelectionBinding) => Promise<T>,
  dependencies: DailySelectionBoundaryDependencies = defaultDependencies,
  maxAttempts = 3,
): Promise<{ value: T; binding: DailySelectionBinding }> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    dependencies.invalidate();
    const derivationRevision = dependencies.getDerivationRevision();
    const eventLog = await dependencies.refreshEventLog();
    const resetBaseline = await dependencies.progressEpoch(language);
    const binding: DailySelectionBinding = {
      language,
      eventLog,
      derivationRevision,
      selectionSnapshot: {
        events: [...eventLog.all],
        resetBaseline,
      },
      attempts: [...eventLog.attempts],
    };
    if (!(await isDailySelectionCurrent(binding, dependencies))) continue;

    let value: T;
    try {
      value = await derive(binding);
    } catch (error) {
      if (error instanceof DailySelectionChangedError) continue;
      throw error;
    }
    if (await isDailySelectionCurrent(binding, dependencies)) {
      return { value, binding };
    }
  }
  throw new DailySelectionChangedError();
}