import { accountsConfigured } from "./account";
import { ANONYMOUS_ACCOUNT_ID, getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";

/** YKIPolku with accounts configured: login is optional. Lab is unchanged. */
export function guestAccessEnabled(): boolean {
  return PRODUCT.id === "ykipolku" && accountsConfigured();
}

/** Established anonymous ownership in guest-enabled deployment mode. */
export function isAnonymousGuest(): boolean {
  return guestAccessEnabled() && getActiveAccountId() === ANONYMOUS_ACCOUNT_ID;
}
