import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NETWORK_RESTORED_MESSAGE } from '@/offline-sw/networkRestored';

const h = vi.hoisted(() => ({
  effects: [] as (() => void | (() => void))[],
  cleanups: [] as (() => void)[],
  available: vi.fn(() => true),
  accountId: 'acct-1',
  pullWhileOpen: vi.fn(async () => undefined),
  getSyncState: vi.fn<() => Record<string, unknown>>(),
  fullSync: vi.fn(async () => undefined),
  releaseQuarantinedOnce: vi.fn(async () => undefined),
  heal: vi.fn(async () => ({ repaired: 0 })),
  invalidate: vi.fn(),
  subscribeNetwork: vi.fn(),
  unsubscribeNetwork: vi.fn(),
  clearSyncNotice: vi.fn(),
  syncListeners: [] as ((s: Record<string, unknown>) => void)[],
  networkListener: null as null | ((online: boolean) => void),
  workerListener: null as null | ((event: MessageEvent) => void),
  workerAdd: vi.fn(),
  workerRemove: vi.fn(),
  docListener: null as null | (() => void),
  docAdd: vi.fn(),
  docRemove: vi.fn(),
  visibilityState: 'visible' as string,
  holdFirstInteractive: false,
  firstInteractive: undefined as (() => void) | undefined,
  unsynced: [] as unknown[],
  loadFails: 0,
  pathname: '/',
  reload: vi.fn(),
  windowListeners: new Map<string, () => void>(),
  reloadThrows: false,
  states: [] as unknown[],
  stateIndex: 0,
}));

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.useFakeTimers();

  h.effects = [];
  h.cleanups = [];
  h.pathname = '/';
  h.reload.mockClear();
  h.reloadThrows = false;
  h.windowListeners.clear();
  h.states = [];
  h.stateIndex = 0;
  h.available.mockReset();
  h.available.mockReturnValue(true);
  h.accountId = 'acct-1';
  h.pullWhileOpen.mockClear();
  h.getSyncState.mockReturnValue({
    status: 'idle',
    backend: 'github',
    accountEmail: null,
    lastSyncAt: null,
    lastError: null,
    detail: null,
    notice: null,
  });
  h.fullSync.mockClear();
  h.releaseQuarantinedOnce.mockClear();
  h.heal.mockClear();
  h.invalidate.mockClear();
  h.subscribeNetwork.mockClear();
  h.unsubscribeNetwork.mockClear();
  h.clearSyncNotice.mockClear();
  h.syncListeners = [];
  h.networkListener = null;
  h.workerListener = null;
  h.workerAdd.mockClear();
  h.workerRemove.mockClear();
  h.docListener = null;
  h.docAdd.mockClear();
  h.docRemove.mockClear();
  h.visibilityState = 'visible';
  h.holdFirstInteractive = false;
  h.firstInteractive = undefined;
  h.unsynced = [];
  h.loadFails = 0;

  vi.doMock('@/lib/offline/firstInteractive', () => ({
    whenFirstInteractive: (fire: () => void) => {
      if (h.holdFirstInteractive) h.firstInteractive = fire;
      else fire();
      return vi.fn();
    },
    loadWithRetry: (load: () => Promise<unknown>, use: (loaded: unknown) => void) => {
      let cancelled = false;
      void load().then((loaded) => {
        if (!cancelled) use(loaded);
      });
      return () => {
        cancelled = true;
      };
    },
  }));

  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: () => void) => h.windowListeners.set(type, listener),
    removeEventListener: (type: string) => h.windowListeners.delete(type),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    location: {
      reload: () => {
        if (h.reloadThrows) throw new Error('reload blocked');
        h.reload();
      },
    },
  });

  vi.stubGlobal('document', {
    get visibilityState() {
      return h.visibilityState;
    },
    addEventListener: (type: string, listener: () => void) => {
      h.docAdd(type, listener);
      if (type === 'visibilitychange') h.docListener = listener;
    },
    removeEventListener: (type: string, listener: () => void) => {
      h.docRemove(type, listener);
      if (type === 'visibilitychange') h.docListener = null;
    },
  });

  vi.stubGlobal('navigator', {
    serviceWorker: {
      addEventListener: (type: string, listener: (event: MessageEvent) => void) => {
        h.workerAdd(type, listener);
        if (type === 'message') h.workerListener = listener;
      },
      removeEventListener: (type: string, listener: (event: MessageEvent) => void) => {
        h.workerRemove(type, listener);
        if (type === 'message') h.workerListener = null;
      },
    },
  });

  vi.doMock('react', () => ({
    createContext: () => ({}),
    useState: (initial: unknown) => {
      const index = h.stateIndex++;
      if (!(index in h.states)) h.states[index] = initial;
      const set = (value: unknown) => {
        h.states[index] =
          typeof value === 'function'
            ? (value as (current: unknown) => unknown)(h.states[index])
            : value;
      };
      return [h.states[index], set];
    },
    useRef: (value: unknown) => ({ current: value }),
    useEffect: (cb: () => void | (() => void)) => {
      h.effects.push(cb);
    },
  }));

  vi.doMock('next/navigation', () => ({
    usePathname: () => h.pathname,
  }));

  vi.doMock('@/lib/sync', () => ({
    clearSyncNotice: h.clearSyncNotice,
    fullSync: h.fullSync,
    pullWhileOpen: h.pullWhileOpen,
    getSyncState: h.getSyncState,
    releaseQuarantinedOnce: h.releaseQuarantinedOnce,
    syncBackendAvailable: h.available,
    subscribeSyncStatus: (listener: (s: Record<string, unknown>) => void) => {
      h.syncListeners.push(listener);
      listener(h.getSyncState());
      return vi.fn();
    },
  }));

  vi.doMock('@/lib/events', () => ({
    healOutOfRangeEventTimestamps: h.heal,
    loadUnsynced: async () => h.unsynced,
  }));

  vi.doMock('@/lib/scheduler', () => ({
    invalidate: h.invalidate,
  }));

  vi.doMock('@/lib/localNamespace', () => ({
    ANONYMOUS_ACCOUNT_ID: 'anonymous',
    getActiveAccountId: () => h.accountId,
  }));

  vi.doMock('@/lib/offline/webAdapters', () => ({
    createWebNetworkPort: () => ({
      subscribe: (listener: (online: boolean) => void) => {
        h.networkListener = listener;
        h.subscribeNetwork();
        return () => {
          h.unsubscribeNetwork();
          h.networkListener = null;
        };
      },
    }),
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

type AnyElement = {
  type: unknown;
  props: Record<string, any>;
};

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && 'props' in node) {
    return textOf((node as AnyElement).props.children);
  }
  return '';
}

function walk(node: unknown, visit: (element: AnyElement) => void) {
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit));
    return;
  }
  if ('type' in node && 'props' in node) {
    const element = node as AnyElement;
    visit(element);
    walk(element.props.children, visit);
  }
}

function findAll(node: unknown, type: string): AnyElement[] {
  const found: AnyElement[] = [];
  walk(node, (element) => {
    if (element.type === type) found.push(element);
  });
  return found;
}

function renderBoot(SyncBoot: () => unknown): unknown {
  h.stateIndex = 0;
  h.effects = [];
  return SyncBoot();
}

async function mountAndRender(status?: Record<string, unknown>): Promise<unknown> {
  const { default: SyncBoot } = await import('@/components/SyncBoot');
  await import('@/lib/syncReconnect');
  SyncBoot();
  for (const effect of h.effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') h.cleanups.push(cleanup);
  }
  await settle();
  if (status) {
    for (const listener of h.syncListeners) {
      listener({
        status: 'idle',
        backend: 'github',
        accountEmail: null,
        lastSyncAt: null,
        lastError: null,
        detail: null,
        notice: null,
        ...status,
      });
    }
  }
  return renderBoot(SyncBoot);
}

async function mount(): Promise<void> {
  const { default: SyncBoot } = await import('@/components/SyncBoot');
  await import('@/lib/syncReconnect');
  SyncBoot();
  for (const effect of h.effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') h.cleanups.push(cleanup);
  }
  await settle();
}

describe('SyncBoot first load', () => {
  it('sends what is waiting when the triggers start, since earlier triggers were not seen', async () => {
    h.holdFirstInteractive = true;
    await mount();
    expect(h.fullSync).toHaveBeenCalledTimes(1);

    h.unsynced = [{ id: 'waiting' }];
    h.firstInteractive!();
    await settle();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.fullSync).toHaveBeenCalledTimes(2);
  });

  it('adds no sync when nothing is waiting', async () => {
    h.holdFirstInteractive = true;
    await mount();
    h.firstInteractive!();
    await settle();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.fullSync).toHaveBeenCalledTimes(1);
  });

  it('syncs on mount and starts the reconnect triggers only after first interactive', async () => {
    h.holdFirstInteractive = true;
    await mount();
    expect(h.fullSync).toHaveBeenCalledTimes(1);
    expect(h.subscribeNetwork).not.toHaveBeenCalled();
    expect(h.workerAdd).not.toHaveBeenCalled();
    expect(h.docAdd).not.toHaveBeenCalled();

    h.firstInteractive!();
    await settle();
    expect(h.subscribeNetwork).toHaveBeenCalledTimes(1);
    expect(h.workerAdd).toHaveBeenCalledTimes(1);
    expect(h.docAdd).toHaveBeenCalledTimes(1);
  });

  it('starts no triggers when the load finishes after unmount', async () => {
    h.holdFirstInteractive = true;
    await mount();
    h.firstInteractive!();
    for (const cleanup of h.cleanups) cleanup();
    await settle();
    expect(h.subscribeNetwork).not.toHaveBeenCalled();
  });
});

describe('SyncBoot with the language welcome open and Home still loading', () => {
  async function mountWelcome() {
    vi.doUnmock('@/lib/offline/firstInteractive');
    vi.setSystemTime(0);
    h.getSyncState.mockReturnValue({
      ...h.getSyncState(),
      backend: 'account',
      lastSyncAt: new Date(0).toISOString(),
    });
    Object.assign(document, {
      readyState: 'complete',
      querySelector: (selector: string) =>
        selector === 'dialog[aria-labelledby="trailhead-title"][open]' ? { textContent: '' } : null,
    });
    Object.assign(navigator, { onLine: true });
    Object.assign(window.location, { pathname: '/' });
    vi.stubGlobal('location', window.location);
    vi.stubGlobal('addEventListener', window.addEventListener);
    vi.stubGlobal('removeEventListener', window.removeEventListener);

    await mount();
    expect(h.fullSync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
  }

  afterEach(() => {
    for (const cleanup of h.cleanups) cleanup();
  });

  it('pulls quietly 20 seconds after the opening sync', async () => {
    await mountWelcome();
    await vi.advanceTimersByTimeAsync(18_999);
    expect(h.pullWhileOpen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.pullWhileOpen).toHaveBeenCalledTimes(1);
    expect(h.fullSync).toHaveBeenCalledTimes(1);
  });

  it('syncs once after two seconds each time the app returns to front or comes online', async () => {
    await mountWelcome();
    h.visibilityState = 'hidden';
    h.docListener?.();
    h.visibilityState = 'visible';
    h.docListener?.();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.fullSync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.fullSync).toHaveBeenCalledTimes(2);

    h.networkListener?.(true);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.fullSync).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.fullSync).toHaveBeenCalledTimes(3);
    expect(h.pullWhileOpen).not.toHaveBeenCalled();
  });

  it('starts no welcome triggers for an anonymous account', async () => {
    h.accountId = 'anonymous';
    await mountWelcome();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.subscribeNetwork).not.toHaveBeenCalled();
    expect(h.docAdd).not.toHaveBeenCalled();
    expect(h.workerAdd).not.toHaveBeenCalled();
    expect(h.pullWhileOpen).not.toHaveBeenCalled();
    expect(h.fullSync).toHaveBeenCalledTimes(1);
  });
});

describe('SyncBoot network triggers', () => {
  it('syncs once on a network online event and ignores offline', async () => {
    await mount();
    expect(h.fullSync).toHaveBeenCalledTimes(1);

    h.networkListener?.(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.fullSync).toHaveBeenCalledTimes(1);

    h.networkListener?.(true);
    await vi.advanceTimersByTimeAsync(1999);
    expect(h.fullSync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.fullSync).toHaveBeenCalledTimes(2);
  });

  it('syncs once for the worker network-restored message and ignores other messages', async () => {
    await mount();
    expect(h.fullSync).toHaveBeenCalledTimes(1);

    h.workerListener?.({ data: { type: 'other' } } as MessageEvent);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.fullSync).toHaveBeenCalledTimes(1);

    h.workerListener?.({ data: { type: NETWORK_RESTORED_MESSAGE } } as MessageEvent);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.fullSync).toHaveBeenCalledTimes(2);
  });

  it('syncs once when the tab becomes visible', async () => {
    await mount();
    expect(h.fullSync).toHaveBeenCalledTimes(1);

    h.visibilityState = 'visible';
    h.docListener?.();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.fullSync).toHaveBeenCalledTimes(2);
  });

  it('coalesces native resume and window focus', async () => {
    await mount();

    h.windowListeners.get('omalang:native-resume')?.();
    h.windowListeners.get('focus')?.();
    await vi.advanceTimersByTimeAsync(2000);

    expect(h.fullSync).toHaveBeenCalledTimes(2);
  });

  it('removes listeners on cleanup so later events do nothing', async () => {
    await mount();
    expect(h.fullSync).toHaveBeenCalledTimes(1);

    for (const cleanup of h.cleanups) cleanup();
    expect(h.unsubscribeNetwork).toHaveBeenCalledTimes(1);
    expect(h.workerRemove).toHaveBeenCalledWith('message', expect.any(Function));
    expect(h.docRemove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(h.windowListeners.size).toBe(0);

    h.networkListener?.(true);
    h.workerListener?.({ data: { type: NETWORK_RESTORED_MESSAGE } } as MessageEvent);
    h.docListener?.();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.fullSync).toHaveBeenCalledTimes(1);
  });

  it('retries a failed sync after the first backoff delay', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);

    await mount();
    expect(h.fullSync).toHaveBeenCalledTimes(1);

    for (const listener of h.syncListeners) {
      listener({ status: 'syncing' } as never);
      listener({ status: 'error' } as never);
    }

    await vi.advanceTimersByTimeAsync(4999);
    expect(h.fullSync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.fullSync).toHaveBeenCalledTimes(2);

    random.mockRestore();
  });
});

describe('SyncBoot status indicator', () => {
  function statusPill(tree: unknown) {
    return findAll(tree, 'div').find((element) => element.props.role === 'status')!;
  }

  it.each(['paused', 'error', 'syncing'])('lets taps pass through the %s status', async (status) => {
    const tree = await mountAndRender({ status, detail: 'Sync pending' });
    const pill = statusPill(tree);

    expect(pill.props['aria-live']).toBe('polite');
    expect(pill.props.className.split(' ')).toContain('pointer-events-none');
  });

  it('keeps the notice dismiss button clickable', async () => {
    const tree = await mountAndRender({ status: 'idle', notice: 'Queued' });
    const [dismiss] = findAll(tree, 'button');

    expect(statusPill(tree).props.className).toContain('pointer-events-none');
    expect(dismiss!.props.className).toContain('pointer-events-auto');
    expect(dismiss!.props['aria-label']).toBe('Dismiss sync notice');
    dismiss!.props.onClick();
    expect(h.clearSyncNotice).toHaveBeenCalledTimes(1);
  });

  it.each(['lab', 'ykipolku', 'omalang'])("shows the server's own text about a refused record only in Lab (%s)", async (product) => {
    vi.stubEnv('NEXT_PUBLIC_POLKU_PRODUCT', product);
    vi.stubEnv('NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES', 'sv');
    try {
      const told = '1 or more events could not be synced and were set aside';
      const raw = `${told} (event 0: zorvex constraint 4711).`;
      const pill = JSON.stringify(statusPill(await mountAndRender({ status: 'idle', notice: raw })));
      expect(pill).toContain(product === 'lab' ? raw : `${told}.`);
      expect(pill.includes('zorvex')).toBe(product === 'lab');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('renders a sign-in link when sync needs sign-in', async () => {
    const tree = await mountAndRender({ status: 'needs-sign-in' });
    const links = findAll(tree, 'a');

    expect(links).toHaveLength(1);
    expect(statusPill(tree).props.className).toContain('pointer-events-none');
    expect(links[0]!.props.className).toContain('pointer-events-auto');
    expect(links[0]!.props.href).toBe('/login');
    expect(textOf(links[0])).toBe('Sign in to sync progress');
  });

  it.each(['/login', '/login/reset', '/signup'])('is hidden on %s', async (pathname) => {
    await mountAndRender({ status: 'needs-sign-in' });
    const { default: SyncBoot } = await import('@/components/SyncBoot');

    h.pathname = pathname;

    expect(renderBoot(SyncBoot)).toBeNull();
  });

  it('lets an error win over needs-sign-in', async () => {
    const tree = await mountAndRender({ status: 'error' });

    expect(textOf(tree)).toContain('Sync error');
    expect(findAll(tree, 'a')).toHaveLength(0);
  });

  it('renders nothing and starts no sync without a backend', async () => {
    h.available.mockReturnValue(false);
    const tree = await mountAndRender({ status: 'error' });

    expect(tree).toBeNull();
    expect(h.fullSync).toHaveBeenCalledTimes(0);
    expect(h.subscribeNetwork).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.fullSync).toHaveBeenCalledTimes(0);
    expect(h.heal).toHaveBeenCalledTimes(1);
    expect(h.releaseQuarantinedOnce).toHaveBeenCalledTimes(1);
  });

  it('lets needs-sign-in win over a notice and hides the dismiss button', async () => {
    const tree = await mountAndRender({ status: 'needs-sign-in', notice: 'Queued' });

    expect(findAll(tree, 'a')).toHaveLength(1);
    expect(textOf(tree)).not.toContain('Queued');
    expect(findAll(tree, 'button')).toHaveLength(0);
  });

  it('renders nothing when idle with no notice', async () => {
    const tree = await mountAndRender({ status: 'idle', notice: null });

    expect(tree).toBeNull();
  });
});

describe('SyncBoot update-required panel', () => {
  it('renders an accessible protocol panel with fixed text and no raw provider detail', async () => {
    const tree = await mountAndRender({
      status: 'error',
      lastError: 'SECRET-PROVIDER',
      updateRequired: 'protocol',
    });
    const panels = findAll(tree, 'section');
    const headings = findAll(tree, 'h2');
    const buttons = findAll(tree, 'button');

    expect(panels).toHaveLength(1);
    expect(panels[0]!.props.role).toBe('alert');
    expect(panels[0]!.props['aria-labelledby']).toBe('sync-update-required-heading');
    expect(textOf(headings[0])).toBe('Update required');
    expect(textOf(tree)).toContain('Report sync is paused');
    expect(textOf(tree)).not.toContain('SECRET-PROVIDER');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.props.type).toBe('button');
    expect(textOf(buttons[0])).toBe('Reload app');
  });

  it('adds the operator-action explanation for a server reason only', async () => {
    const serverTree = await mountAndRender({
      status: 'error',
      updateRequired: 'server',
    });
    expect(textOf(serverTree)).toContain('operator may need to update it');

    const protocolTree = await mountAndRender({
      status: 'error',
      updateRequired: 'protocol',
    });
    expect(textOf(protocolTree)).not.toContain('operator may need to update it');
  });

  it('falls back to the ordinary Sync error badge for a generic error without updateRequired', async () => {
    const tree = await mountAndRender({
      status: 'error',
      lastError: 'ReportUpdateRequiredError protocol lookalike',
      updateRequired: null,
    });

    expect(textOf(tree)).toContain('Sync error');
    expect(textOf(tree)).not.toContain('Update required');
    expect(findAll(tree, 'section')).toHaveLength(0);
  });

  it.each(['/login', '/login/reset', '/signup'])(
    'keeps hiding the update panel on %s',
    async (pathname) => {
      await mountAndRender({ status: 'error', updateRequired: 'protocol' });
      const { default: SyncBoot } = await import('@/components/SyncBoot');

      h.pathname = pathname;

      expect(renderBoot(SyncBoot)).toBeNull();
    }
  );

  it('reloads exactly once on an explicit click and never on mount', async () => {
    const tree = await mountAndRender({ status: 'error', updateRequired: 'protocol' });
    const button = findAll(tree, 'button').find((candidate) => textOf(candidate) === 'Reload app');

    expect(h.reload).not.toHaveBeenCalled();
    expect(button).toBeTruthy();

    button!.props.onClick();

    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it('shows fixed retry text when reload throws without clearing the latch or resetting sync', async () => {
    h.reloadThrows = true;
    const { default: SyncBoot } = await import('@/components/SyncBoot');
    const tree = await mountAndRender({ status: 'error', updateRequired: 'server' });
    const button = findAll(tree, 'button').find((candidate) => textOf(candidate) === 'Reload app');
    const fullSyncCalls = h.fullSync.mock.calls.length;

    expect(() => button!.props.onClick()).not.toThrow();

    const afterFailure = renderBoot(SyncBoot);
    expect(textOf(afterFailure)).toContain('Could not reload the app');
    expect(textOf(afterFailure)).toContain('Update required');
    expect(h.reload).not.toHaveBeenCalled();
    expect(h.clearSyncNotice).not.toHaveBeenCalled();
    expect(h.fullSync.mock.calls.length).toBe(fullSyncCalls);
  });
});

describe('SyncBoot pause resume', () => {
  const base = { backend: 'account', accountEmail: null, lastSyncAt: null, lastError: null, detail: null, notice: null };
  const publish = (s: Record<string, unknown>) => {
    for (const listener of h.syncListeners) listener({ ...base, ...s });
  };
  const tick = async (ms: number) => {
    vi.advanceTimersByTime(ms);
    await settle();
  };
  const observe50ms = async () => {
    for (let i = 0; i < 50; i++) await tick(1);
  };

  afterEach(() => {
    h.fullSync.mockImplementation(async () => undefined);
  });

  it('resumes an expired pause once even if the same deadline is republished', async () => {
    await mount();
    h.fullSync.mockClear();
    const pausedUntil = Date.now() + 1_000;
    h.fullSync.mockImplementation(async () => {
      await Promise.resolve();
      publish({ status: 'offline', pausedUntil });
    });

    publish({ status: 'paused', pausedUntil, detail: 'paused' });
    await tick(1_000);
    await observe50ms();
    expect(h.fullSync).toHaveBeenCalledTimes(1);
  });

  it('re-arms the same deadline when the clock moved back before it fired again', async () => {
    await mount();
    h.fullSync.mockClear();
    const pausedUntil = Date.now() + 1_000;
    h.fullSync.mockImplementationOnce(async () => {
      await Promise.resolve();
      vi.setSystemTime(Date.now() - 500);
      publish({ status: 'paused', pausedUntil });
    }).mockImplementation(async () => {
      await Promise.resolve();
      publish({ status: 'offline', pausedUntil });
    });

    publish({ status: 'paused', pausedUntil });
    await tick(1_000);
    expect(h.fullSync).toHaveBeenCalledTimes(1);
    await tick(500);
    expect(h.fullSync).toHaveBeenCalledTimes(2);
    await observe50ms();
    expect(h.fullSync).toHaveBeenCalledTimes(2);
  });

  it('re-arms after a suppressed expired republish once the clock moves back', async () => {
    await mount();
    h.fullSync.mockClear();
    const pausedUntil = Date.now() + 1_000;
    h.fullSync.mockImplementation(async () => {
      await Promise.resolve();
      publish({ status: 'offline', pausedUntil });
    });

    publish({ status: 'paused', pausedUntil });
    await tick(1_000);
    expect(h.fullSync).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() - 500);
    publish({ status: 'paused', pausedUntil });
    await tick(500);
    expect(h.fullSync).toHaveBeenCalledTimes(2);
    await observe50ms();
    expect(h.fullSync).toHaveBeenCalledTimes(2);
  });

  it('clamps a far-future deadline to the 32-bit timer maximum', async () => {
    await mount();
    h.fullSync.mockClear();
    const arm = vi.spyOn(window, 'setTimeout');
    try {
      publish({ status: 'paused', pausedUntil: Date.now() + 30 * 86_400_000 });
      expect(arm).toHaveBeenCalledWith(expect.any(Function), 2_147_483_647);
      await observe50ms();
      expect(h.fullSync).not.toHaveBeenCalled();
    } finally {
      arm.mockRestore();
    }
  });
});
