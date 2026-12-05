import * as settings from "@/lib/settings";

export type OfflineShutdownState = "on" | "turning-off" | "off";

export const OFFLINE_WRITER_LOCK = "polku-offline-writer";

export interface LockManagerLike {
  request(
    name: string,
    options: { mode?: "exclusive" | "shared"; signal?: AbortSignal },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown>;
}

type Listener = (state: OfflineShutdownState) => void;

let state: OfflineShutdownState = "on";
const listeners = new Set<Listener>();
let waitingWithoutLocks = false;

function setState(next: OfflineShutdownState): void {
  if (state === next) return;
  state = next;
  for (const listener of listeners) listener(state);
}

export function getOfflineShutdownState(): OfflineShutdownState {
  return state;
}

export function subscribeOfflineShutdownState(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function markLocalShutdownDone(): void {
  if (waitingWithoutLocks && state === "turning-off") {
    waitingWithoutLocks = false;
    setState("off");
  }
}

export function trackOfflineShutdown(deps?: {
  locks?: LockManagerLike;
  readEnabled?: () => boolean;
}): () => void {
  const locks =
    deps && Object.prototype.hasOwnProperty.call(deps, "locks")
      ? deps.locks
      : getNavigatorLocks();
  const readEnabled = deps?.readEnabled ?? defaultReadEnabled();
  const subscribe = getSubscribeOfflineEnabled();

  let active = true;
  let abortController: AbortController | undefined;

  const beginTurningOff = (force: boolean) => {
    if (!active) return;
    if (!force && state === "turning-off") return;

    setState("turning-off");

    if (!locks) {
      waitingWithoutLocks = true;
      return;
    }

    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;

    void locks
      .request(
        OFFLINE_WRITER_LOCK,
        { mode: "exclusive", signal: controller.signal },
        () => {
          if (!active) return;
          if (controller.signal.aborted) return;
          if (abortController !== controller) return;
          abortController = undefined;
          waitingWithoutLocks = false;
          setState("off");
        },
      )
      .catch(() => {
        if (abortController === controller) {
          // Shutdown is never completed by a timer; a failed request leaves turning-off.
        }
      });
  };

  const onEnabled = (enabled: boolean) => {
    if (!active) return;

    if (enabled) {
      abortController?.abort();
      abortController = undefined;
      waitingWithoutLocks = false;
      setState("on");
      return;
    }

    beginTurningOff(false);
  };

  const initialEnabled = readEnabled();
  if (initialEnabled) {
    abortController?.abort();
    abortController = undefined;
    waitingWithoutLocks = false;
    setState("on");
  } else {
    beginTurningOff(true);
  }

  const unsubscribe =
    typeof subscribe === "function" ? subscribe(onEnabled) : () => undefined;

  return () => {
    active = false;
    unsubscribe();
    abortController?.abort();
    abortController = undefined;
    waitingWithoutLocks = false;
  };
}

function getNavigatorLocks(): LockManagerLike | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as unknown as { locks?: LockManagerLike }).locks;
}

function defaultReadEnabled(): () => boolean {
  return () => {
    const read = (
      settings as { getStoredOfflineEnabled?: () => boolean }
    ).getStoredOfflineEnabled;
    return typeof read === "function" ? read() : true;
  };
}

function getSubscribeOfflineEnabled():
  | ((listener: (value: boolean) => void) => () => void)
  | undefined {
  const subscribe = (
    settings as {
      subscribeOfflineEnabled?: (
        listener: (value: boolean) => void,
      ) => () => void;
    }
  ).subscribeOfflineEnabled;
  return typeof subscribe === "function" ? subscribe : undefined;
}
