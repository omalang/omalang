import { signOutThisDevice } from "./account";
import { startFreshOnThisDevice, type DeviceStores } from "./accountLocalState";
import { ANONYMOUS_ACCOUNT_ID, eventDatabaseName, getActiveAccountId } from "./localNamespace";
import { readerDbName } from "./reader/db";

/** How long a delete may wait for another tab to let go of a database. */
const DELETE_WAIT_MS = 4_000;

/** Databases named in code, for browsers without indexedDB.databases(). */
function knownDatabaseNames(): string[] {
  const active = getActiveAccountId();
  return [
    eventDatabaseName(ANONYMOUS_ACCOUNT_ID),
    ...(active === ANONYMOUS_ACCOUNT_ID ? [] : [eventDatabaseName(active)]),
    "polku-course-membership-v1",
    "polku-grammar-state-v1",
    "polku-offline-v1",
    "polku-sentence-content-v3",
    readerDbName(),
  ];
}

function deleteDatabase(name: string, waitMs = DELETE_WAIT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (deleted: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(deleted);
    };
    // Open connections in this tab close themselves on versionchange; a
    // connection in another tab may not, and then the delete waits.
    const timer = setTimeout(() => settle(false), waitMs);
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => settle(true);
      request.onerror = () => settle(false);
    } catch {
      settle(false);
    }
  });
}

/** Supabase keeps the session in cookies too; expire any left behind. */
function expireAuthCookies(): void {
  for (const part of document.cookie.split(";")) {
    const name = part.split("=")[0]?.trim();
    if (name && /^sb-.+-auth-token(\.\d+)?$/.test(name)) {
      document.cookie = `${name}=; Max-Age=0; path=/`;
    }
  }
}

/** The browser's stores for "Start fresh" (beta kit item 7). */
export function browserDeviceStores(): DeviceStores {
  return {
    async databaseNames() {
      const listed = typeof indexedDB.databases === "function"
        ? (await indexedDB.databases().catch(() => [])).flatMap(({ name }) => (name ? [name] : []))
        : [];
      return [...new Set([...listed, ...knownDatabaseNames()])];
    },
    deleteDatabase: (name) => deleteDatabase(name),
    async clearCaches() {
      if (typeof caches === "undefined") return;
      for (const key of await caches.keys()) await caches.delete(key);
    },
    async unregisterServiceWorkers() {
      if (!("serviceWorker" in navigator)) return;
      for (const registration of await navigator.serviceWorker.getRegistrations()) {
        await registration.unregister();
      }
    },
    signOutLocally: signOutThisDevice,
    clearStorage() {
      try { window.localStorage.clear(); } catch { /* storage unavailable */ }
      try { window.sessionStorage.clear(); } catch { /* storage unavailable */ }
      expireAuthCookies();
    },
  };
}

/** Clear everything this app keeps on the device, then open it afresh. */
export async function startFresh(): Promise<void> {
  await startFreshOnThisDevice(browserDeviceStores());
  window.location.replace("/");
}
