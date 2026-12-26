import { useSyncExternalStore } from "react";
import { OFFLINE_ENABLED_DEFAULT } from "@/lib/offline/defaults";
import { getStoredOfflineEnabled, subscribeOfflineEnabled } from "@/lib/settings";

/**
 * Whether offline use is on. The exported page is made with the default, so the
 * page and the browser agree on the first render.
 */
export function useOfflineOn(): boolean {
  return useSyncExternalStore(subscribeOfflineEnabled, getStoredOfflineEnabled, () => OFFLINE_ENABLED_DEFAULT);
}
