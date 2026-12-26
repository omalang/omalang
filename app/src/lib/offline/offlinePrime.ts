import type { IdlePort } from './ports';

export const PRIME_DEBOUNCE_MS = 2000;
export const ROOT_WAIT_MS = 120000;
export const ROOT_POLL_MS = 1000;
export const PRIME_MAX_RESOURCES = 200;

interface PostTarget {
  postMessage(message: unknown): void;
}

interface RegistrationLike {
  scope: string;
  active?: PostTarget | null;
}

interface ServiceWorkerLike {
  getRegistrations(): Promise<readonly RegistrationLike[]>;
}

interface PrimerDeps {
  sw: ServiceWorkerLike;
  origin: string;
  idle: Pick<IdlePort, 'request' | 'cancel'>;
  location(): { pathname: string; search: string };
  resources(): readonly { name: string }[];
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  now(): number;
  delay(ms: number): Promise<void>;
}

export function collectResources(
  entries: readonly { name: string }[],
  origin: string,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const entry of entries) {
    if (result.length >= PRIME_MAX_RESOURCES) break;

    let url: URL;
    try {
      url = new URL(entry.name);
    } catch {
      continue;
    }

    if (url.origin !== origin) continue;

    const isStatic = url.pathname.startsWith('/_next/static/');
    let isContent = false;

    if (!isStatic) {
      const match = /^\/content\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (match && !match[2].startsWith('sentences/')) {
        isContent = true;
      }
    }

    if (!isStatic && !isContent) continue;

    if (seen.has(url.href)) continue;
    seen.add(url.href);
    result.push(url.href);
  }

  return result;
}

export function primeTarget(loc: { pathname: string; search: string }): string {
  return loc.pathname + loc.search;
}

export async function findRootActive(
  sw: ServiceWorkerLike,
  origin: string,
): Promise<PostTarget | undefined> {
  try {
    const registrations = await sw.getRegistrations();
    const root = registrations.find(
      (registration) => registration.scope === origin + '/',
    );
    return root?.active ?? undefined;
  } catch {
    return undefined;
  }
}

export async function waitForRootActive(
  sw: ServiceWorkerLike,
  origin: string,
  deps: { now(): number; delay(ms: number): Promise<void> },
): Promise<PostTarget | undefined> {
  const started = deps.now();

  for (;;) {
    const active = await findRootActive(sw, origin);
    if (active) return active;

    if (deps.now() - started >= ROOT_WAIT_MS) return undefined;

    await deps.delay(ROOT_POLL_MS);
  }
}

export function createPrimer(deps: PrimerDeps): {
  start(): Promise<void>;
  routeChanged(): void;
  stop(): void;
} {
  let hasRoot = false;
  let stopped = false;
  let timerSet = false;
  let timer: unknown;
  let idleHandle: number | undefined;

  const clearPendingTimer = (): void => {
    if (!timerSet) return;

    deps.clearTimer(timer);
    timerSet = false;
    timer = undefined;
  };

  const clearPendingIdle = (): void => {
    if (idleHandle === undefined) return;

    deps.idle.cancel(idleHandle);
    idleHandle = undefined;
  };

  const post = async (): Promise<void> => {
    if (stopped) return;

    try {
      const active = await findRootActive(deps.sw, deps.origin);
      if (!active || stopped) return;

      active.postMessage({
        type: 'polku-prime',
        url: primeTarget(deps.location()),
        resources: collectResources(deps.resources(), deps.origin),
      });
    } catch {
      // Posting is best-effort.
    }
  };

  return {
    async start() {
      if (stopped) return;

      const active = await waitForRootActive(deps.sw, deps.origin, deps);
      if (!active || stopped) return;

      hasRoot = true;
      await post();
    },

    routeChanged() {
      if (!hasRoot || stopped) return;

      clearPendingTimer();
      clearPendingIdle();

      timer = deps.setTimer(() => {
        timerSet = false;
        timer = undefined;

        if (stopped) return;

        idleHandle = deps.idle.request(() => {
          idleHandle = undefined;
          if (stopped) return;
          void post();
        });
      }, PRIME_DEBOUNCE_MS);

      timerSet = true;
    },

    stop() {
      stopped = true;
      clearPendingTimer();
      clearPendingIdle();
    },
  };
}
