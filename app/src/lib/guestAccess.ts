import { localInstalled, localSnapshot } from "./installedIdentity";
import { accountsConfigured } from "./previewBuild";
import { isGuestProduct } from "./guestProduct";
import { ANONYMOUS_ACCOUNT_ID, getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import type { StartFreshMode } from "./startFreshCopy";

/** Sign-in is optional on both public products with accounts configured. */
export function guestAccessEnabled(): boolean {
  return isGuestProduct(PRODUCT.id) && accountsConfigured();
}

/** Established anonymous ownership in guest-enabled deployment mode. */
export function isAnonymousGuest(): boolean {
  return guestAccessEnabled() && getActiveAccountId() === ANONYMOUS_ACCOUNT_ID;
}

/** Which loss explanation "Start fresh" owes this device: only a
 *  signed-in account has a second copy of progress. */
export function startFreshMode(): StartFreshMode {
  if (localInstalled()) return localSnapshot()?.owner ? "account" : "device";
  if (!accountsConfigured()) return "device";
  if (isAnonymousGuest()) return "guest";
  return getActiveAccountId() === ANONYMOUS_ACCOUNT_ID ? "device" : "account";
}
