import { localInstalled } from "./installedIdentity";
import { ANONYMOUS_ACCOUNT_ID, accountChanges, getActiveAccountId } from "./localNamespace";
import { accountsConfigured } from "./previewBuild";

/** The accountChanges() number whose history has arrived in this tab; none at first. */
let arrived: number | null = null;
/** At most one recount per language, with the accountChanges() it was registered under. */
const waiting = new Map<string, { change: number; recount: () => void }>();

/** Whether this tab's history is whole: guests and builds without accounts always have it. */
export function historyArrived(): boolean {
  return getActiveAccountId() === ANONYMOUS_ACCOUNT_ID || (!localInstalled() && !accountsConfigured()) || arrived === accountChanges();
}

/** The pull caught up: keep its change, and run the recounts registered under it. */
export function markHistoryArrived(change: number): void {
  if (change !== accountChanges() || arrived === change) return;
  arrived = change;
  const registered = [...waiting.entries()];
  waiting.clear();
  for (const [, entry] of registered) if (entry.change === change) entry.recount();
}

/** Run the recount now if the history is whole; else wait for the next mark, one per language. */
export function recountOnArrival(lang: string, recount: () => void): void {
  if (historyArrived()) {
    recount();
    return;
  }
  waiting.set(lang, { change: accountChanges(), recount });
}
