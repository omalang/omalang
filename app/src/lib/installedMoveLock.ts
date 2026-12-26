import { message } from "./installedConnection";
import { requireExclusive } from "./installedIdentity";
import { anonymousClaimedStorageKey } from "./localNamespace";

export class InstalledMoveError extends Error {
  readonly code: "changed" | "busy" | "unfinished" | "storage" | "move-failed";
  constructor(code: InstalledMoveError["code"]) {
    super(message(code));
    this.code = code;
  }
}

let verified: Promise<LockManager | null> | undefined;
let queue: Promise<void> = Promise.resolve();

async function probe(): Promise<LockManager | null> {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => { expired = true; resolve(null); }, 2000);
  });
  async function check() {
    const locks = navigator.locks;
    if (!locks?.request) return null;
    const name = "omalang-probe-" + crypto.randomUUID();
    const options = { mode: "exclusive", ifAvailable: true } as const;
    let blocked = false;
    let acquired = false;
    await locks.request(name, options, async first => {
      if (expired || !first) return;
      await locks.request(name, options, second => { blocked = second === null; });
    });
    if (expired || !blocked) return null;
    await locks.request(name, options, last => { acquired = !!last; });
    return acquired && !expired ? locks : null;
  }
  try {
    return await Promise.race([check(), timeout]);
  } catch {
    return null;
  } finally {
    expired = true;
    clearTimeout(timer);
  }
}

async function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const locks = await (verified ??= probe());
  if (!locks) {
    try {
      // Boot recovery may run before the first connection status read.
      await requireExclusive();
    } catch {
      throw new InstalledMoveError("busy");
    }
    return task();
  }
  // Real contention or failure never changes the chosen lock protocol.
  let entered = false;
  try {
    const result = await locks.request(anonymousClaimedStorageKey(), { mode: "exclusive", ifAvailable: true }, lock => {
      if (!lock || entered) throw new InstalledMoveError("busy");
      entered = true;
      return task();
    });
    if (!entered) throw new InstalledMoveError("busy");
    return result;
  } catch (error) {
    if (entered) throw error;
    throw new InstalledMoveError("busy");
  }
}

export function withInstalledMoveLock<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(() => exclusive(task));
  queue = next.then(() => {}, () => {});
  return next;
}
