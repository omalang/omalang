export interface OfflineShutdownDeps {
  stopProducers: () => void;
  course: () => Promise<{ pauseAllForSystem(): Promise<void> } | undefined>;
  updater: () => { disable(): Promise<void>; unregister(): Promise<void> } | null;
  pending: () => Promise<unknown>[];
  releaseWriterLock: () => void;
  onDone: () => void;
  log?: (msg: string) => void;
}

export function createOfflineShutdown(deps: OfflineShutdownDeps): {
  run(): Promise<void>;
} {
  let running: Promise<void> | null = null;
  const log = deps.log ?? (() => undefined);

  const run = (): Promise<void> => {
    if (running) return running;

    running = (async () => {
      deps.stopProducers();

      try {
        const course = await deps.course();
        if (course) await course.pauseAllForSystem();
      } catch (error) {
        log(`offline shutdown: course pause failed: ${String(error)}`);
      }

      let updater: { disable(): Promise<void>; unregister(): Promise<void> } | null = null;
      try {
        updater = deps.updater();
      } catch (error) {
        log(`offline shutdown: updater lookup failed: ${String(error)}`);
      }

      if (updater) {
        try {
          await updater.disable();
        } catch (error) {
          log(`offline shutdown: updater disable failed: ${String(error)}`);
        }

        try {
          await updater.unregister();
        } catch (error) {
          log(`offline shutdown: updater unregister failed: ${String(error)}`);
        }
      }

      try {
        const pending = deps.pending();
        if (pending.length > 0) await Promise.allSettled(pending);
      } catch (error) {
        log(`offline shutdown: pending wait failed: ${String(error)}`);
      }

      deps.releaseWriterLock();
      deps.onDone();
    })();

    return running;
  };

  return { run };
}
