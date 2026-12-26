import { accountFetched } from "./accountCourse";
import { setStoredLanguage, type LanguageCode } from "./content";
import { loadEventLog, refreshEventLog, type EventLogSnapshot } from "./events";
import { accountChanges } from "./localNamespace";
import { PROGRESS_EVENT_TYPES } from "./progressBoundary";
import { localStore } from "./safeStorage";
import { dismissStudyPreferencesIntake } from "./studyPreferences";
import { commitSyncedSetting, usesAccountSettings } from "./syncSettings";

function hasProgress(log: EventLogSnapshot): boolean {
  // Home can unlock a pathway or reach a checkpoint while the welcome is still open.
  return log.progressResets.length > 0 || log.all.some(({ type }) =>
    type !== "pathway_unlock" && type !== "checkpoint_reached" && PROGRESS_EVENT_TYPES[type] === true);
}

/** Only a caught-up account can tell us that a learner hasn't started. */
export async function accountHasStarted(): Promise<boolean | null> {
  const change = accountChanges();
  try {
    const local = await loadEventLog();
    if (change !== accountChanges()) return null;
    if (!hasProgress(local)) {
      if (!accountFetched()) {
        const { pull } = await import("./sync");
        if (change !== accountChanges()) return null;
        await pull();
        if (change !== accountChanges()) return null;
      }
      // A sibling tab may have stored progress since our cached read.
      const fresh = await refreshEventLog();
      if (change !== accountChanges()) return null;
      if (!hasProgress(fresh)) return accountFetched() ? false : null;
    }
    dismissStudyPreferencesIntake(localStore());
    return true;
  } catch {
    return null;
  }
}

export async function storeShownCourse(lang: LanguageCode): Promise<void> {
  if (!usesAccountSettings()) return;
  // A local copy inherited from a guest is not yet a choice on the account.
  await commitSyncedSetting({ key: "language", value: lang }, () => false, () => setStoredLanguage(lang, false));
}
