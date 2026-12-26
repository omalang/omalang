import { useLayoutEffect, useState, useSyncExternalStore } from "react";

/**
 * One sprite per page. Every scene renders <LakelandSprite />, and the first
 * one mounted keeps the symbols; the rest render nothing. When the keeper
 * unmounts, the next one takes over in the same commit, before paint.
 *
 * - Server and hydration: every instance renders the sprite, so the HTML is
 *   complete before scripts run and hydration matches it. Extra copies drop
 *   out after mount; <use> finds the first of equal ids meanwhile.
 * - Client mounts: an instance that arrives while a keeper exists starts
 *   empty, so a new scene never parses a second copy.
 */

type Claim = (keeper: boolean) => void;

const claims: Claim[] = [];
const listeners = new Set<() => void>();

function publish(): void {
  claims.forEach((set, index) => set(index === 0));
  for (const listener of listeners) listener();
}

/**
 * Join the queue for the sprite; the first claim keeps it. Returns a release,
 * which also tells the leaver it no longer keeps it: an instance whose effects
 * end without unmounting (a hidden Activity) must not hold a second copy.
 */
export function claimSprite(set: Claim): () => void {
  claims.push(set);
  publish();
  return () => {
    const index = claims.indexOf(set);
    if (index >= 0) claims.splice(index, 1);
    set(false);
    publish();
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const keeperExists = () => claims.length > 0;
const noKeeperOnServer = () => false;

/** Whether this instance should render the sprite's symbols. */
export function useSpriteKeeper(): boolean {
  const exists = useSyncExternalStore(subscribe, keeperExists, noKeeperOnServer);
  const [keeper, setKeeper] = useState<boolean | null>(null);
  useLayoutEffect(() => claimSprite(setKeeper), []);
  return keeper ?? !exists;
}
