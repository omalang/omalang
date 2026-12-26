import { denyLocal, localInstalled } from "./installedIdentity";
import { withInstalledMoveLock } from "./installedMoveLock";
import { signOutThisDevice, underAlphaLock } from "./account";
import { alphaEntry, alphaLogoutOwed, leaveForAlphaLogout, oweAlphaLogout } from "./alphaEntry";
import {
  resumeStartFreshOnThisDevice, startFreshOnThisDevice, StartFreshRefusal, StartFreshUnsyncedError,
  type DeviceStores, type StartFreshOptions,
} from "./accountLocalState";
import { COURSE_RECORDS_DATABASE } from "./alphaContinuity";
import { countUnbackedEvents } from "./events";
import { startFreshMode } from "./guestAccess";
import {
  ANONYMOUS_ACCOUNT_ID, eventDatabaseName, getActiveAccountId, isCurrentEventDatabaseName,
  knownEventDatabaseNames, oldCourseDatabaseName, readLastAccount,
} from "./localNamespace";
import { markerStorage, START_FRESH_MARKER_KEY, startFreshPending } from "./startFreshMarker";
import { push } from "./sync";
import { accountReaderDbName, closeReaderDatabase, knownReaderDatabases, readerDbName } from "./reader/db";

/** How long a delete may wait for another tab to let go of a database. */
const DELETE_WAIT_MS = 4_000;

/** The old course's stores of the guest, the active and the last account; none where this build still uses them. */
function oldCourseDatabases(): string[] {
  const accounts = [ANONYMOUS_ACCOUNT_ID, getActiveAccountId(), readLastAccount()];
  return accounts.flatMap((id) => (id && oldCourseDatabaseName(id)) || []);
}

function lastAccountDatabase(): string[] {
  const last = readLastAccount();
  return last ? [eventDatabaseName(last)] : [];
}

/** Databases named in code, for browsers without indexedDB.databases(). */
function knownDatabaseNames(): string[] {
  const active = getActiveAccountId();
  return [
    eventDatabaseName(ANONYMOUS_ACCOUNT_ID),
    ...(active === ANONYMOUS_ACCOUNT_ID ? [] : [eventDatabaseName(active)]),
    ...knownEventDatabaseNames(),
    ...lastAccountDatabase(),
    ...oldCourseDatabases(),
    COURSE_RECORDS_DATABASE,
    "polku-course-membership-v1",
    "polku-grammar-state-v1",
    "polku-offline-v1",
    "polku-sentence-content-v3",
    readerDbName(),
    ...knownReaderDatabases(),
    ...[active,readLastAccount()].flatMap(id=>id && id!==ANONYMOUS_ACCOUNT_ID ? [accountReaderDbName(id)] : []),
  ];
}

function deleteDatabase(name: string, waitMs = DELETE_WAIT_MS): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let settled = false;
    // false = not finished within waitMs (another tab holds it). The request cannot be
    // cancelled: it stays queued and completes when that tab lets go. Safe only because
    // runStartFresh writes the Start fresh marker before the first delete.
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve(false); } }, waitMs);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(`could not delete ${name}`));
    };
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(true); } };
      request.onerror = () => fail(request.error);
    } catch (error) {
      fail(error);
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

/** The browser's stores for "Start fresh". */
export function browserDeviceStores(): DeviceStores {
  return {
    mode: startFreshMode,
    async unbackedEvents(names) {
      const own = eventDatabaseName(getActiveAccountId());
      // Not the old course's stores: their progress no longer counts, so nobody is warned about it.
      const counts = await Promise.all(
        names.filter(isCurrentEventDatabaseName).map((name) => countUnbackedEvents(name, !localInstalled() && name === own)),
      );
      return counts.reduce(
        (sum, c) => ({ pending: sum.pending + c.pending, deviceOnly: sum.deviceOnly + c.deviceOnly }),
        { pending: 0, deviceOnly: 0 },
      );
    },
    async databaseNames() {
      if (localInstalled()) {
        // The registry is best effort. It cannot prove another owner has no work.
        const listed = await indexedDB.databases();
        const names = listed.map(({ name }) => {
          if (typeof name !== "string" || !name) throw Error();
          return name;
        });
        return [...new Set([...names, ...knownDatabaseNames()])];
      }
      const listed = typeof indexedDB.databases === "function"
        ? (await indexedDB.databases().catch(() => [])).flatMap(({ name }) => (name ? [name] : []))
        : [];
      return [...new Set([...listed, ...knownDatabaseNames()])];
    },
    async deleteDatabase(name) {
      await closeReaderDatabase(name);
      return deleteDatabase(name);
    },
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
    signOutLocally: localInstalled() ? denyLocal : signOutThisDevice,
    clearStorage() {
      try { window.sessionStorage.clear(); } catch { /* storage unavailable */ }
      expireAuthCookies();
      try {
        if (alphaEntry()) {
          // The private alpha: Cloudflare's login here goes too. The marker stays until that is owed, so a break in between
          // loses nothing and no other tab signs in.
          const { localStorage } = window;
          const keys = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at));
          for (const key of keys) if (key !== null && key !== START_FRESH_MARKER_KEY) localStorage.removeItem(key);
          oweAlphaLogout("/");
        } else window.localStorage.clear();
        return true;
      } catch {
        return false; // A5: finishStartFresh then keeps the marker
      }
    },
  };
}

/** What the Start fresh dialog shows in account mode: counts only. */
export async function checkStartFresh(): Promise<{ pending: number; deviceOnly: number }> {
  const stores = browserDeviceStores();
  const inspect = async () => stores.unbackedEvents(await stores.databaseNames());
  return localInstalled() ? withInstalledMoveLock(inspect) : inspect();
}

/** Everything here is cleared: open the app afresh. In the private alpha by way of Cloudflare's logout, or,
 *  while that can't be reached, with the logout owed until the next visit to /login. */
async function openAfresh(): Promise<void> {
  if (alphaLogoutOwed() && !startFreshPending(markerStorage()) && (await leaveForAlphaLogout())) return;
  window.location.replace("/");
}

/** In the private alpha no other tab stores a sign-in while a Start fresh runs. */
const alone = (run: () => Promise<void>): Promise<void> => (alphaEntry() ? underAlphaLock(run) : run());

/** Clear everything this app keeps on the device, then open it afresh. Throws
 *  only while nothing was cleared; once the marker is written it always
 *  reloads, and the boot gate finishes or explains the rest. */
export function startFresh(options: StartFreshOptions): Promise<void> {
  return alone(() => runStartFresh(options));
}

async function runStartFresh(options: StartFreshOptions): Promise<void> {
  try {
    await startFreshOnThisDevice(browserDeviceStores(), options);
  } catch (error) {
    if (error instanceof StartFreshRefusal && !startFreshPending(markerStorage())) {
      // quiesce may have dropped the queued push; re-arm it so the block's "let the app sync" holds.
      if (error instanceof StartFreshUnsyncedError) void push();
      throw error;
    }
  }
  await openAfresh();
}

/** The boot gate's step: finish an interrupted Start fresh, then open afresh. */
export function resumeStartFresh(): Promise<void> {
  return alone(async () => {
    if (alphaEntry() && !startFreshPending(markerStorage())) {
      window.location.replace("/");
      return;
    }
    await resumeStartFreshOnThisDevice(browserDeviceStores());
    await openAfresh();
  });
}
