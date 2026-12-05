export function clozeLockName(lang: string): string {
  return `polku-cloze:${lang}`;
}

interface LockInfo {
  name?: string;
}

interface LockManagerLike {
  request(
    name: string,
    options: { mode: 'shared' },
    callback: () => Promise<void>,
  ): Promise<void>;
  query(): Promise<{ held?: LockInfo[]; pending?: LockInfo[] }>;
}

function getLockManager(): LockManagerLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const locks = (navigator as Navigator & { locks?: LockManagerLike }).locks;
  return locks && typeof locks.request === 'function' ? locks : undefined;
}

export function holdClozeLock(lang: string): () => void {
  const locks = getLockManager();
  if (!locks) return () => {};

  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  let released = false;

  try {
    void locks
      .request(clozeLockName(lang), { mode: 'shared' }, () => held)
      .catch(() => {});
  } catch {
    // Without a working lock manager there is nothing to hold.
  }

  return () => {
    if (released) return;
    released = true;
    release();
  };
}

export async function clozeOpen(lang: string): Promise<boolean> {
  const locks = getLockManager();
  if (!locks) return true;

  const name = clozeLockName(lang);
  try {
    const snapshot = await locks.query();
    const held =
      Array.isArray(snapshot?.held) &&
      snapshot.held.some(lock => lock.name === name);
    const pending =
      Array.isArray(snapshot?.pending) &&
      snapshot.pending.some(lock => lock.name === name);
    return held || pending;
  } catch {
    return true;
  }
}
