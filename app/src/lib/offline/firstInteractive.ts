/** Lets the page finish what it was doing when its content appeared. */
export const AFTER_READY_DELAY_MS = 1_000;
export const AFTER_READY_IDLE_TIMEOUT_MS = 5_000;
export const IMPORT_RETRY_MS = [5_000, 30_000, 120_000] as const;

// The readiness points the first-load gate measures: scripts/playwright/offline-perf-baseline.cjs ROUTES.
export const READY_CSS = {
  home: '[data-lk-next="ready"], [data-lk-next="caught-up"]',
  cloze: 'main [data-numbered-choices] button, main input#cloze-answer',
  library: 'main h1, main h2',
  grammar: '#grammar-next-title',
} as const;
export const SESSION_READY_BUTTONS = ['Show meaning', 'Show the word'] as const;
// A Review can start with a grammar card. The gate's own sessions have none, so its routes don't list this.
export const SESSION_GRAMMAR_BUTTON = 'Show the answer';
export const SESSION_READY_TEXT = 'No words due';
// A first visit never shows this: a saved session asks whether to resume.
export const SESSION_SAVED_BUTTON = 'Resume';

/**
 * Every screen a route can settle on instead of its ready element: errors, empty and finished
 * states. Each carries `data-settled` with one of these names, and counts as ready on any route.
 * There is no deadline: a route stuck on a screen missing from this list gets no offline boot
 * until the learner opens a page that loads.
 */
export const SETTLED_SCREENS = [
  'route-error', // RouteErrorView: app/error.tsx and app/not-found.tsx
  'home-error', // LakelandHome: progress couldn't load
  'cloze-choose', // cloze page: Review or Learn, before a tap
  'cloze-typing-off', // cloze page: typing is off
  'cloze-none', // cloze page: no sentences ready yet
  'cloze-all-done', // cloze page: everything open is scheduled
  'cloze-error', // cloze page: sentence practice unavailable
  'cloze-done', // ClozeSetSummary: a set or the pool finished
  'grammar-state', // GrammarRouteState: offline, couldn't load, not available
  'session-state', // LakelandSteps SessionStateView: error, empty, resume, round-up
  'session-pause', // LakelandSteps DailyPauseView
  'session-load-error', // SessionPageClient: this session couldn't load
  'session-checkpoint-error', // SessionPageClient: the place could not be set up
  'session-done', // SessionPageClient: reviews done, session complete
  'session-empty', // SessionPageClient: nothing due, no new words left
  'session-saved-place', // SavedPlaceOffline: your place is saved
  'account-course-error', // AccountCourseGate: the account's course couldn't be loaded
] as const;
export type SettledScreen = (typeof SETTLED_SCREENS)[number];
export const SETTLED_CSS = SETTLED_SCREENS.map((name) => `[data-settled="${name}"]`).join(', ');

export interface ReadyDocument {
  querySelector(selector: string): { textContent: string | null } | null;
  querySelectorAll(selector: string): Iterable<{ textContent: string | null }>;
}

/** Routes that load no data of their own are ready once the page has loaded. */
export function routeReady(pathname: string, doc: ReadyDocument): boolean {
  if (doc.querySelector(SETTLED_CSS) !== null) return true;
  if (pathname === '/') return doc.querySelector(READY_CSS.home) !== null;
  if (pathname === '/cloze') return doc.querySelector(READY_CSS.cloze) !== null;
  if (pathname === '/library') return doc.querySelector(READY_CSS.library) !== null;
  if (pathname === '/grammar') return doc.querySelector(READY_CSS.grammar) !== null ||
    doc.querySelector('[data-grammar-reference-ready]') !== null;
  if (pathname.startsWith('/session/')) {
    for (const button of doc.querySelectorAll('button')) {
      const label = button.textContent;
      if (SESSION_READY_BUTTONS.some((ready) => label?.includes(ready))) return true;
      if (label?.includes(SESSION_GRAMMAR_BUTTON) || label?.includes(SESSION_SAVED_BUTTON)) return true;
    }
    return doc.querySelector('main')?.textContent?.includes(SESSION_READY_TEXT) === true;
  }
  return true;
}

export interface FirstInteractiveDeps {
  document: ReadyDocument & { readyState: string; documentElement: unknown };
  location: { pathname: string };
  addEventListener(type: 'load' | 'online', listener: () => void): void;
  removeEventListener(type: 'load' | 'online', listener: () => void): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: never): void;
  requestIdleCallback?(fn: () => void, opts: { timeout: number }): unknown;
  cancelIdleCallback?(handle: never): void;
  MutationObserver?: new (fn: () => void) => {
    observe(target: never, options: {
      childList: boolean;
      subtree: boolean;
      characterData: boolean;
      attributes?: boolean;
      attributeFilter?: string[];
    }): void;
    disconnect(): void;
  };
}

/**
 * Calls `fire` once, after the route shows its ready element or a settled screen, the page has
 * loaded, and then the delay and idle have passed. Being offline changes nothing. Returns a cancel.
 * Account sync can also start on the interactive welcome while Home is still loading.
 */
export function whenFirstInteractive(
  fire: () => void,
  g: FirstInteractiveDeps = globalThis as unknown as FirstInteractiveDeps,
  allowWelcome = false,
): () => void {
  let waiting = true;
  let cancelled = false;
  let settle: unknown;
  let idle: unknown;
  let observer: { disconnect(): void } | undefined;

  const stopWaiting = () => {
    waiting = false;
    g.removeEventListener('load', check);
    observer?.disconnect();
  };

  const reached = () => {
    if (!waiting) return;
    stopWaiting();
    settle = g.setTimeout(() => {
      if (cancelled) return;
      if (g.requestIdleCallback) {
        idle = g.requestIdleCallback(() => {
          if (!cancelled) fire();
        }, { timeout: AFTER_READY_IDLE_TIMEOUT_MS });
      } else {
        fire();
      }
    }, AFTER_READY_DELAY_MS);
  };

  function check() {
    if (g.document.readyState !== 'complete') return;
    const { pathname } = g.location;
    if (
      routeReady(pathname, g.document) ||
      (allowWelcome && pathname === '/' &&
        g.document.querySelector('dialog[aria-labelledby="trailhead-title"][open]') !== null)
    ) {
      reached();
    }
  }

  g.addEventListener('load', check);
  if (g.MutationObserver) {
    const created = new g.MutationObserver(check);
    created.observe(g.document.documentElement as never, {
      childList: true, subtree: true, characterData: true,
      // showModal() can set open after the dialog was inserted.
      ...(allowWelcome && { attributes: true, attributeFilter: ['open'] }),
    });
    observer = created;
  }
  check();

  return () => {
    cancelled = true;
    if (waiting) stopWaiting();
    if (settle !== undefined) g.clearTimeout(settle as never);
    if (idle !== undefined) g.cancelIdleCallback?.(idle as never);
  };
}

/**
 * Runs a dynamic import, trying again after each wait and whenever the network returns. The
 * waits are bounded; the network-return retry stays until a load works or the cancel.
 */
export function loadWithRetry<T>(
  load: () => Promise<T>,
  use: (loaded: T) => void,
  g: Pick<FirstInteractiveDeps, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'> =
    globalThis as unknown as FirstInteractiveDeps,
): () => void {
  let cancelled = false;
  let attempt = 0;
  let timer: unknown;

  const clearWait = () => {
    g.removeEventListener('online', tryLoad);
    if (timer !== undefined) g.clearTimeout(timer as never);
    timer = undefined;
  };

  function tryLoad() {
    clearWait();
    load().then(
      (loaded) => {
        if (!cancelled) use(loaded);
      },
      () => {
        if (cancelled) return;
        g.addEventListener('online', tryLoad);
        const wait = IMPORT_RETRY_MS[attempt];
        attempt += 1;
        if (wait !== undefined) timer = g.setTimeout(tryLoad, wait);
      },
    );
  }

  tryLoad();
  return () => {
    cancelled = true;
    clearWait();
  };
}
